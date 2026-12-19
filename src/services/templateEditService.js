const config = require('../config');
const logger = require('../utils/logger');
const discordTemplateSystemPrompt = require('../prompts/discordTemplateSystemPrompt');
const { generateText, getProviderLabel, isAiConfigured } = require('./ai/aiClient');
const { extractStrictJsonObject } = require('../utils/buildJsonExtraction');
const { planServerFeatures } = require('./featurePlanner');
const { mentions } = require('../i18n/lexicon');
const { detectLanguage, languageName, normalizeLanguage } = require('../i18n');

/*
 * "Ajoute un pôle Valorant", "renomme le salon clips", "ajoute un salon
 * tournois dans Compétition": the AI edits the server's current template.
 * Ids are the link between the template and what exists on the server, so
 * the prompt insists on keeping them; a check below refuses an answer that
 * drops most of the server, which is almost always a model mistake.
 */

const EDIT_RULES = [
  'You are editing the existing template of a Discord server that is already built.',
  'Apply only the requested change and return the complete modified template.',
  'Keep every existing id and key exactly as they are: the bot uses them to find what already exists on the server.',
  'Do not rename, re-id, reorder or remove roles, categories or channels unless the request asks for it.',
  'New items get new stable kebab-case ids. Keep fields you do not need to change (emoji, style, bindings, panels, permissions).',
].join('\n');

const countItems = (template) => ['roles', 'categories', 'channels']
  .reduce((total, key) => total + (Array.isArray(template?.[key]) ? template[key].length : 0), 0);

const listIds = (template) => new Set(['roles', 'categories', 'channels']
  .flatMap((key) => (Array.isArray(template?.[key]) ? template[key] : []))
  .map((item) => item?.id || item?.key)
  .filter(Boolean));

const editTemplateWithAi = async ({ sourceTemplate, request, language = null, generate = generateText }) => {
  if (!isAiConfigured()) {
    return {
      ok: false,
      errors: ['Aucune IA n\'est configurée : mets AI_PROVIDER=claude (avec ANTHROPIC_API_KEY) ou active LM Studio dans le .env.'],
    };
  }

  // The request may be written in another language than the server
  // (an owner writing in French for an English server): new names follow
  // the server, not the request.
  const serverLanguage = normalizeLanguage(sourceTemplate?.language)
    || normalizeLanguage(language)
    || detectLanguage(request).language;
  const languageRule = `The server is in ${languageName(serverLanguage)}: write every new or renamed name, topic and text in ${languageName(serverLanguage)}, whatever the language of the request, unless the request asks to change the language.`;

  const payload = {
    model: config.lmStudioModel || 'MODEL_NOT_CONFIGURED',
    temperature: 0.1,
    messages: [
      { role: 'system', content: `${discordTemplateSystemPrompt}\n\n${EDIT_RULES}\n${languageRule}` },
      { role: 'user', content: `Requested change:\n${request}\n\nCurrent template JSON:\n${JSON.stringify(sourceTemplate)}` },
    ],
  };

  const result = await generate(payload);

  if (!result.ok) {
    return { ok: false, errors: [`${getProviderLabel(result.provider)} : ${result.message || result.code || 'pas de réponse.'}`] };
  }

  const extraction = extractStrictJsonObject(result.content);

  if (!extraction.ok) {
    return { ok: false, errors: ['La réponse de l\'IA n\'est pas un modèle JSON lisible. Reformule la demande.'] };
  }

  const edited = extraction.json;
  const before = listIds(sourceTemplate);
  const kept = [...listIds(edited)].filter((id) => before.has(id)).length;

  // Losing most existing ids means the model rewrote the server instead of
  // editing it; applying that would recreate or orphan everything.
  if (before.size >= 4 && kept < before.size / 2 && !mentions('remove', request) && !/\bvide\b/i.test(request)) {
    logger.warn('AI edit dropped most existing ids', { before: before.size, kept });
    return {
      ok: false,
      errors: [`L'IA a réécrit le serveur au lieu de le modifier (${kept}/${before.size} éléments gardés). Rien n'a été changé : précise la demande.`],
    };
  }

  // Keep the server's look unless the request changes it.
  if (!normalizeLanguage(edited.language)) {
    edited.language = serverLanguage;
  }

  ['style', 'theme', 'branding'].forEach((key) => {
    if (sourceTemplate?.[key] !== undefined && edited[key] === undefined) {
      edited[key] = sourceTemplate[key];
    }
  });

  const planned = planServerFeatures(edited, { summary: request });
  logger.info('Template edited by AI', {
    provider: result.provider,
    items: countItems(planned.template),
    kept,
    before: before.size,
  });

  return { ok: true, template: planned.template, notes: planned.notes, provider: result.provider };
};

module.exports = {
  editTemplateWithAi,
};
