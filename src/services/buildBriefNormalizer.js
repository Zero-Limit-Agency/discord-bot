const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { mentions } = require('../i18n/lexicon');
const { detectLanguage } = require('../i18n/languages');

const debugDirectoryPath = path.join(process.cwd(), 'debug', 'build-briefs');

const isProduction = () => process.env.NODE_ENV === 'production';
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const normalizeForDetection = (value) => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase();

const uniqueStrings = (values = []) => {
  const seen = new Set();

  return values
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter(Boolean)
    .filter((value) => {
      const normalized = value.toLowerCase();

      if (seen.has(normalized)) {
        return false;
      }

      seen.add(normalized);
      return true;
    });
};

const createSummary = (text) => {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();

  if (!normalized) {
    return '';
  }

  if (normalized.length <= 280) {
    return normalized;
  }

  const start = normalized.slice(0, 185).trimEnd();
  const end = normalized.slice(-85).trimStart();
  return `${start} ... ${end}`;
};

const normalizeChunkKey = (value) => String(value || '')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

const splitSourceChunks = (text) => String(text || '')
  .split(/\n+/)
  .flatMap((line) => line.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [])
  .map((chunk) => chunk.replace(/\s+/g, ' ').trim())
  .filter(Boolean);

const trimAtWordBoundary = (value, maxLength, fromEnd = false) => {
  if (value.length <= maxLength) {
    return value;
  }

  const slice = fromEnd ? value.slice(-maxLength) : value.slice(0, maxLength);
  const boundary = fromEnd ? slice.indexOf(' ') : slice.lastIndexOf(' ');

  if (boundary < Math.floor(maxLength * 0.5)) {
    return slice;
  }

  return fromEnd ? slice.slice(boundary + 1) : slice.slice(0, boundary);
};

const prepareBuildBriefSource = ({ prompt, attachmentText, maxCharacters = config.buildBriefMaxChars }) => {
  const sourceSections = [prompt, attachmentText]
    .map((value) => (isNonEmptyString(value) ? value.trim() : ''))
    .filter(Boolean);
  const originalText = sourceSections.join('\n\n');
  const seen = new Set();
  let duplicateChunksRemoved = 0;
  const uniqueChunks = [];

  splitSourceChunks(originalText).forEach((chunk) => {
    const key = normalizeChunkKey(chunk);

    if (seen.has(key)) {
      duplicateChunksRemoved += 1;
      return;
    }

    seen.add(key);
    uniqueChunks.push(chunk);
  });

  const deduplicatedText = uniqueChunks.join('\n');
  const safeMaxCharacters = Number.isFinite(maxCharacters) && maxCharacters >= 2000
    ? Math.trunc(maxCharacters)
    : 60000;
  let agentSourceText = deduplicatedText;
  let truncated = false;

  if (agentSourceText.length > safeMaxCharacters) {
    const marker = '\n\n[... middle of brief omitted for context limit ...]\n\n';
    const available = safeMaxCharacters - marker.length;
    const headLength = Math.floor(available * 0.6);
    const tailLength = available - headLength;
    agentSourceText = [
      trimAtWordBoundary(deduplicatedText, headLength),
      marker,
      trimAtWordBoundary(deduplicatedText, tailLength, true),
    ].join('').slice(0, safeMaxCharacters);
    truncated = true;
  }

  const warnings = [];

  if (duplicateChunksRemoved) {
    warnings.push(`${duplicateChunksRemoved} repeated brief section(s) were removed before generation.`);
  }

  if (truncated) {
    warnings.push(`The agent brief was limited to ${safeMaxCharacters} characters while preserving its beginning and end.`);
  }

  return {
    originalText,
    agentSourceText,
    warnings,
    metadata: {
      originalCharacters: originalText.length,
      preparedCharacters: agentSourceText.length,
      duplicateChunksRemoved,
      truncated,
      maxCharacters: safeMaxCharacters,
    },
  };
};

const splitSentences = (text) => String(text || '')
  .split(/[\n.!?]+/)
  .map((chunk) => chunk.trim())
  .filter(Boolean);

/*
 * Keyword detection works in the 9 languages the bot understands (French,
 * English, Italian, Spanish, Swedish, Polish, German, Dutch, Russian)
 * through the shared lexicon. The original French/English patterns are
 * kept for the few words that are not concepts there.
 */
const any = (text, concepts) => concepts.some((concept) => mentions(concept, text));

const detectServerType = (text) => {
  const normalized = normalizeForDetection(text);

  if (any(text, ['esports', 'training', 'tournament'])) {
    return 'esports';
  }

  if (any(text, ['creator']) || /(contenu|content creator)/.test(normalized)) {
    return 'content-creator';
  }

  if (any(text, ['premium', 'private'])) {
    return 'premium-community';
  }

  if (any(text, ['member']) || /(public)/.test(normalized)) {
    return 'community';
  }

  if (any(text, ['agency', 'shop']) || /(client|service)/.test(normalized)) {
    return 'agency';
  }

  return 'general';
};

// Each entry: concepts from the lexicon and/or extra French/English regex.
const extractMatches = (text, entries) => uniqueStrings(
  entries
    .filter(({ concepts = [], regex }) => any(text, concepts)
      || (regex && (regex.test(text) || regex.test(normalizeForDetection(text)))))
    .map(({ value }) => value),
);

const detectRequiredAreas = (text) => extractMatches(text, [
  { concepts: ['member'], regex: /(public|membres)/i, value: 'public-community' },
  { concepts: ['staff'], value: 'staff-operations' },
  { concepts: ['esports', 'training'], value: 'team-operations' },
  { concepts: ['support'], value: 'support' },
  { concepts: ['welcome', 'rules'], regex: /(accueillir|nouveaux)/i, value: 'onboarding' },
  { concepts: ['voice'], regex: /(calls?)/i, value: 'voice' },
  { concepts: ['premium', 'private'], value: 'premium-private' },
  { concepts: ['media', 'announcements'], value: 'media-announcements' },
]);

const detectRolesMentioned = (text) => extractMatches(text, [
  { concepts: ['owner'], regex: /(direction)/i, value: 'owner' },
  { regex: /(admin|администратор|amministrat|administrat)/i, value: 'admin' },
  { concepts: ['staff'], regex: /(\bmod\b)/i, value: 'staff' },
  { regex: /(manager|coach|allenator|entrenador|tranare|trener|тренер)/i, value: 'manager' },
  { regex: /(joueur|player|giocator|jugador|spelare|gracz|spieler|speler|игрок)/i, value: 'player' },
  { concepts: ['creator'], regex: /(streamer)/i, value: 'creator' },
  { concepts: ['premium'], value: 'premium' },
  { concepts: ['partner'], value: 'partner' },
  { concepts: ['member'], value: 'member' },
]);

const detectChannelsMentioned = (text) => extractMatches(text, [
  { concepts: ['welcome'], value: 'welcome' },
  { concepts: ['rules'], value: 'rules' },
  { concepts: ['announcements'], value: 'announcements' },
  { concepts: ['support'], value: 'support' },
  { concepts: ['media'], value: 'media' },
  { concepts: ['training'], value: 'scrims' },
  { concepts: ['voice'], value: 'voice' },
  { concepts: ['premium'], value: 'premium' },
]);

const detectAudience = (text) => extractMatches(text, [
  { concepts: ['member'], regex: /(public)/i, value: 'public-members' },
  { concepts: ['staff'], value: 'staff-team' },
  { concepts: ['esports'], value: 'players' },
  { concepts: ['creator'], regex: /(streamer)/i, value: 'creators' },
  { concepts: ['premium'], value: 'premium-members' },
]);

const detectGoals = (text) => extractMatches(text, [
  { concepts: ['member'], regex: /(grow|croissance)/i, value: 'community-growth' },
  { concepts: ['support'], value: 'member-support' },
  { concepts: ['serious', 'premiumTone'], regex: /(propre)/i, value: 'premium-presentation' },
  { concepts: ['staff'], regex: /(coordination|operations)/i, value: 'internal-coordination' },
  { concepts: ['welcome', 'rules'], regex: /(accueillir|nouveaux|new members)/i, value: 'clear-onboarding' },
  { concepts: ['media'], regex: /(stream)/i, value: 'content-publishing' },
]);

const detectTone = (text) => {
  if (any(text, ['premiumTone'])) {
    return 'premium';
  }

  if (any(text, ['friendly'])) {
    return 'friendly';
  }

  return 'professional';
};

const detectPermissionHints = (text) => extractMatches(text, [
  { regex: /@everyone|everyone|public tres limite|public très limité|public limite|public limité/i, value: '@everyone-limited' },
  { concepts: ['private'], regex: /(staff only|reserve staff|zone staff)/i, value: 'private-staff-areas' },
  { concepts: ['readOnly'], regex: /(announcements only)/i, value: 'read-only-info' },
  { concepts: ['premium'], value: 'premium-separation' },
]);

const detectOnboardingHints = (text) => extractMatches(text, [
  { concepts: ['welcome'], value: 'welcome-message' },
  { concepts: ['rules'], value: 'rules-channel' },
  { regex: /(onboarding|start here|commencer)/i, value: 'guided-onboarding' },
  { concepts: ['verification'], value: 'verification-step' },
]);

const detectSupportHints = (text) => extractMatches(text, [
  { regex: /(support|help|aide|aiuto|ayuda|hjälp|hjalp|pomoc|hilfe|hulp|помощ|поддержк|assistenza|soporte|wsparcie|ondersteuning)/i, value: 'support-channel' },
  { regex: /(ticket|tickets|zgłosze|zglosze|тикет)/i, value: 'ticket-flow' },
  { concepts: ['faq'], regex: /(knowledge base|resource)/i, value: 'support-resources' },
]);

const detectConstraints = (text) => {
  const constraints = [];
  const normalized = normalizeForDetection(text);
  const sentences = splitSentences(text);

  if (/(no local|zero local|0 local)/.test(normalized)) {
    constraints.push('No local dependency should remain.');
  }

  if (any(text, ['serious', 'premiumTone']) || /(propre)/.test(normalized)) {
    constraints.push('The server should feel professional and premium.');
  }

  if (any(text, ['private']) || /(staff only)/.test(normalized)) {
    constraints.push('Private areas should be isolated from public members.');
  }

  sentences.forEach((sentence) => {
    if (mentions('must', sentence) && sentence.length <= 160) {
      constraints.push(sentence);
    }
  });

  return uniqueStrings(constraints).slice(0, 8);
};

const detectContradictions = (text) => {
  const normalized = normalizeForDetection(text);
  const contradictions = [];
  const hasBoth = (negativePattern, positivePattern, message) => {
    if (negativePattern.test(normalized) && positivePattern.test(normalized)) {
      contradictions.push(message);
    }
  };

  hasBoth(
    /(pas de|sans|no)\s+(systeme de\s+)?tickets?/,
    /(tickets?\s+(obligatoire|necessaire|required)|il faut[^.!?]*tickets?)/,
    'The brief both rejects and requires a ticket system.',
  );
  hasBoth(
    /(pas de|sans|no)\s+(salons?\s+)?(voice|vocal|vocaux)/,
    /(il faut[^.!?]*(voice|vocal|vocaux)|salons?\s+vocaux\s+(obligatoires?|necessaires?))/,
    'The brief both rejects and requires voice channels.',
  );
  hasBoth(
    /(serveur|espace)\s+(entierement\s+)?(public|ouvert a tous)/,
    /(serveur|espace)\s+(entierement\s+)?(prive|ferme)|acces\s+uniquement\s+sur\s+invitation/,
    'The brief describes the whole server as both public and private.',
  );

  return uniqueStrings(contradictions);
};

const createAgentBrief = (normalizedBrief) => {
  if (!normalizedBrief || typeof normalizedBrief !== 'object') {
    return null;
  }

  return {
    summary: normalizedBrief.summary || '',
    language: normalizedBrief.language || 'fr',
    serverType: normalizedBrief.serverType || 'general',
    audience: uniqueStrings(normalizedBrief.audience || []),
    goals: uniqueStrings(normalizedBrief.goals || []),
    tone: normalizedBrief.tone || 'professional',
    requiredAreas: uniqueStrings(normalizedBrief.requiredAreas || []),
    rolesMentioned: uniqueStrings(normalizedBrief.rolesMentioned || []),
    channelsMentioned: uniqueStrings(normalizedBrief.channelsMentioned || []),
    permissionHints: uniqueStrings(normalizedBrief.permissionHints || []),
    onboardingHints: uniqueStrings(normalizedBrief.onboardingHints || []),
    supportHints: uniqueStrings(normalizedBrief.supportHints || []),
    constraints: uniqueStrings(normalizedBrief.constraints || []),
    assumptions: uniqueStrings(normalizedBrief.assumptions || []),
    contradictions: uniqueStrings(normalizedBrief.contradictions || []),
  };
};

const detectMissingButUseful = ({
  requiredAreas,
  rolesMentioned,
  channelsMentioned,
  supportHints,
  onboardingHints,
}) => {
  const suggestions = [];

  if (!requiredAreas.includes('onboarding')) {
    suggestions.push('Clarify whether a dedicated onboarding area is expected.');
  }

  if (!rolesMentioned.includes('staff')) {
    suggestions.push('Clarify who manages moderation and operations.');
  }

  if (!channelsMentioned.includes('announcements')) {
    suggestions.push('Clarify whether announcements should be separated from chat.');
  }

  if (!supportHints.length) {
    suggestions.push('Clarify whether support or ticket handling is needed.');
  }

  if (!onboardingHints.length) {
    suggestions.push('Clarify the desired onboarding depth.');
  }

  return uniqueStrings(suggestions).slice(0, 5);
};

const detectAssumptions = ({
  serverType,
  tone,
  requiredAreas,
  rolesMentioned,
  channelsMentioned,
}) => {
  const assumptions = [];

  if (!rolesMentioned.length) {
    assumptions.push('A minimal member/staff role structure will likely be needed.');
  }

  if (!channelsMentioned.includes('welcome') && requiredAreas.includes('onboarding')) {
    assumptions.push('A welcome or start-here channel will likely be needed.');
  }

  if (serverType === 'esports' && !requiredAreas.includes('team-operations')) {
    assumptions.push('Team operations spaces may still be useful for an esports server.');
  }

  if (tone === 'premium') {
    assumptions.push('Clean naming and controlled public access are likely expected.');
  }

  if (!requiredAreas.includes('support')) {
    assumptions.push('A lightweight support flow may still be useful if members need help.');
  }

  return uniqueStrings(assumptions).slice(0, 6);
};

const createFallbackBrief = (originalPrompt, warning) => ({
  ok: false,
  mode: 'fallback',
  warning,
  normalizedBrief: {
    originalPrompt,
    summary: createSummary(originalPrompt),
    language: detectLanguage(originalPrompt).language,
    serverType: 'general',
    audience: [],
    goals: [],
    tone: 'professional',
    requiredAreas: [],
    rolesMentioned: [],
    channelsMentioned: [],
    permissionHints: [],
    onboardingHints: [],
    supportHints: [],
    constraints: [],
    missingButUseful: [],
    assumptions: [],
    contradictions: [],
  },
  agentSourceText: originalPrompt,
  sourceWarnings: warning ? [warning] : [],
  sourceMetadata: {
    originalCharacters: String(originalPrompt || '').length,
    preparedCharacters: String(originalPrompt || '').length,
    duplicateChunksRemoved: 0,
    truncated: false,
    maxCharacters: config.buildBriefMaxChars,
  },
});

const normalizeBuildBrief = ({ prompt, attachment }) => {
  try {
    const promptText = isNonEmptyString(prompt) ? prompt.trim() : '';
    const attachmentText = isNonEmptyString(attachment?.text) ? attachment.text.trim() : '';
    const preparedSource = prepareBuildBriefSource({
      prompt: promptText,
      attachmentText,
    });
    const originalPrompt = preparedSource.originalText;

    if (!originalPrompt) {
      return createFallbackBrief('', 'No usable brief content was available.');
    }

    const summary = createSummary(originalPrompt);
    // The language of the request (not of an attached document) decides the
    // language of the server's names and texts.
    const { language } = detectLanguage(promptText || originalPrompt);
    const serverType = detectServerType(originalPrompt);
    const audience = detectAudience(originalPrompt);
    const goals = detectGoals(originalPrompt);
    const tone = detectTone(originalPrompt);
    const requiredAreas = detectRequiredAreas(originalPrompt);
    const rolesMentioned = detectRolesMentioned(originalPrompt);
    const channelsMentioned = detectChannelsMentioned(originalPrompt);
    const permissionHints = detectPermissionHints(originalPrompt);
    const onboardingHints = detectOnboardingHints(originalPrompt);
    const supportHints = detectSupportHints(originalPrompt);
    const constraints = detectConstraints(originalPrompt);
    const contradictions = detectContradictions(originalPrompt);
    const missingButUseful = detectMissingButUseful({
      requiredAreas,
      rolesMentioned,
      channelsMentioned,
      supportHints,
      onboardingHints,
    });
    const assumptions = detectAssumptions({
      serverType,
      tone,
      requiredAreas,
      rolesMentioned,
      channelsMentioned,
    });

    return {
      ok: true,
      mode: 'normalized',
      warning: null,
      normalizedBrief: {
        originalPrompt,
        summary,
        language,
        serverType,
        audience,
        goals,
        tone,
        requiredAreas,
        rolesMentioned,
        channelsMentioned,
        permissionHints,
        onboardingHints,
        supportHints,
        constraints,
        missingButUseful,
        assumptions,
        contradictions,
      },
      agentSourceText: preparedSource.agentSourceText,
      sourceWarnings: preparedSource.warnings,
      sourceMetadata: preparedSource.metadata,
    };
  } catch (error) {
    return createFallbackBrief(prompt, 'Brief normalization failed unexpectedly. The original prompt will be used.');
  }
};

const writeNormalizedBriefDebugFile = ({ runId, normalizedBrief, metadata = {} }) => {
  if (isProduction()) {
    return null;
  }

  const effectiveRunId = isNonEmptyString(runId)
    ? runId.trim()
    : new Date().toISOString().replace(/[:.]/g, '-');
  const runDirectoryPath = path.join(debugDirectoryPath, effectiveRunId);
  fs.mkdirSync(runDirectoryPath, { recursive: true });
  const filePath = path.join(runDirectoryPath, 'normalized-brief.json');
  fs.writeFileSync(filePath, `${JSON.stringify({
    ...metadata,
    normalizedBrief,
  }, null, 2)}\n`, 'utf8');
  return filePath;
};

module.exports = {
  createAgentBrief,
  normalizeBuildBrief,
  prepareBuildBriefSource,
  writeNormalizedBriefDebugFile,
};
