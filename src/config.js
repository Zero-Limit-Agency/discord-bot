const path = require('node:path');
const dotenv = require('dotenv');

dotenv.config({ quiet: true });

const parsePositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(String(value || '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const normalizePipelineMode = (value) => {
  const normalized = String(value || 'single').trim().toLowerCase();
  return ['single', 'multi'].includes(normalized) ? normalized : 'single';
};

const normalizeAiSkillsMode = (value) => {
  const normalized = String(value || 'compact').trim().toLowerCase();
  return ['off', 'minimal', 'compact', 'full'].includes(normalized) ? normalized : 'compact';
};

const getRuntimeTimeoutConfig = () => {
  const buildAgentTimeoutMs = parsePositiveInt(process.env.BUILD_AGENT_TIMEOUT_MS, 900000);
  const lmStudioTimeoutMs = parsePositiveInt(process.env.LMSTUDIO_TIMEOUT_MS, 180000);

  return {
    buildPipelineMode: normalizePipelineMode(process.env.BUILD_PIPELINE_MODE),
    buildAgentTimeoutMs,
    buildArchitectTimeoutMs: parsePositiveInt(process.env.BUILD_ARCHITECT_TIMEOUT_MS, buildAgentTimeoutMs),
    buildPermissionsTimeoutMs: parsePositiveInt(process.env.BUILD_PERMISSIONS_TIMEOUT_MS, buildAgentTimeoutMs),
    buildContentTimeoutMs: parsePositiveInt(process.env.BUILD_CONTENT_TIMEOUT_MS, buildAgentTimeoutMs),
    buildAssemblerTimeoutMs: parsePositiveInt(process.env.BUILD_ASSEMBLER_TIMEOUT_MS, buildAgentTimeoutMs),
    buildAgentMaxRetries: Math.max(0, Number.parseInt(process.env.BUILD_AGENT_MAX_RETRIES || '1', 10) || 1),
    lmStudioTimeoutMs,
  };
};

const getEffectiveLmStudioTimeoutMs = (agentTimeoutMs = null) => {
  const runtimeTimeouts = getRuntimeTimeoutConfig();
  const minimumTimeoutMs = Number.isFinite(agentTimeoutMs) && agentTimeoutMs > 0 ? agentTimeoutMs : 0;
  return Math.max(runtimeTimeouts.lmStudioTimeoutMs, minimumTimeoutMs);
};

const getBuildRuntimeDiagnostics = () => {
  const runtimeTimeouts = getRuntimeTimeoutConfig();

  return {
    pipelineMode: runtimeTimeouts.buildPipelineMode,
    agentDefaultTimeoutMs: runtimeTimeouts.buildAgentTimeoutMs,
    architectTimeoutMs: runtimeTimeouts.buildArchitectTimeoutMs,
    permissionsTimeoutMs: runtimeTimeouts.buildPermissionsTimeoutMs,
    contentTimeoutMs: runtimeTimeouts.buildContentTimeoutMs,
    assemblerTimeoutMs: runtimeTimeouts.buildAssemblerTimeoutMs,
    lmStudioTimeoutMs: runtimeTimeouts.lmStudioTimeoutMs,
    maxRetries: runtimeTimeouts.buildAgentMaxRetries,
    timeoutMismatch: runtimeTimeouts.lmStudioTimeoutMs < Math.max(
      runtimeTimeouts.buildArchitectTimeoutMs,
      runtimeTimeouts.buildPermissionsTimeoutMs,
      runtimeTimeouts.buildContentTimeoutMs,
      runtimeTimeouts.buildAssemblerTimeoutMs,
    ),
  };
};

const parseSocialFeeds = () => {
  if (!process.env.SOCIAL_FEEDS_JSON) {
    return [];
  }

  try {
    const parsed = JSON.parse(process.env.SOCIAL_FEEDS_JSON);

    if (!Array.isArray(parsed)) {
      console.error('[CONFIG] SOCIAL_FEEDS_JSON must be a JSON array. Falling back to [].');
      return [];
    }

    return parsed
      .filter((feed) => feed && typeof feed === 'object')
      .map((feed) => ({
        platform: String(feed.platform || '').trim(),
        name: String(feed.name || '').trim(),
        username: String(feed.username || '').trim(),
        url: String(feed.url || '').trim(),
      }))
      .filter((feed) => feed.platform && feed.name && feed.username && feed.url);
  } catch (error) {
    console.error(`[CONFIG] Failed to parse SOCIAL_FEEDS_JSON: ${error.message}. Falling back to [].`);
    return [];
  }
};

const config = {
  discordToken: process.env.DISCORD_TOKEN || '',
  clientId: process.env.CLIENT_ID || '',
  guildId: process.env.GUILD_ID || '',
  welcomeChannelId: process.env.WELCOME_CHANNEL_ID || '',
  welcomeBannerUrl: process.env.WELCOME_BANNER_URL || '',
  welcomeLogoUrl: process.env.WELCOME_LOGO_URL || '',
  statusChannelId: process.env.STATUS_CHANNEL_ID || '',
  socialsChannelId: process.env.SOCIALS_CHANNEL_ID || '',
  siteStatusUrl: process.env.SITE_STATUS_URL || '',
  rulesBannerUrl: process.env.RULES_BANNER_URL || '',
  lmStudioBaseUrl: process.env.LMSTUDIO_BASE_URL || 'http://127.0.0.1:1234',
  lmStudioModel: process.env.LMSTUDIO_MODEL || '',
  lmStudioEnabled: String(process.env.LMSTUDIO_ENABLED || 'false').toLowerCase() === 'true',
  lmStudioTimeoutMs: getRuntimeTimeoutConfig().lmStudioTimeoutMs,
  // AI provider for /build: "lmstudio" (local) or "claude" (Anthropic API).
  aiProvider: String(process.env.AI_PROVIDER || 'lmstudio').trim().toLowerCase(),
  aiFallbackProvider: String(process.env.AI_FALLBACK_PROVIDER || '').trim().toLowerCase(),
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
  claudeModel: String(process.env.CLAUDE_MODEL || '').trim() || 'claude-opus-5-5',
  claudeEffort: ['low', 'medium', 'high', 'xhigh', 'max'].includes(String(process.env.CLAUDE_EFFORT || '').trim().toLowerCase())
    ? String(process.env.CLAUDE_EFFORT).trim().toLowerCase()
    : 'high',
  claudeMaxTokens: parsePositiveInt(process.env.CLAUDE_MAX_TOKENS, 64000),
  claudeTimeoutMs: parsePositiveInt(process.env.CLAUDE_TIMEOUT_MS, 600000),
  buildPipelineMode: getRuntimeTimeoutConfig().buildPipelineMode,
  buildAgentTimeoutMs: getRuntimeTimeoutConfig().buildAgentTimeoutMs,
  buildArchitectTimeoutMs: getRuntimeTimeoutConfig().buildArchitectTimeoutMs,
  buildPermissionsTimeoutMs: getRuntimeTimeoutConfig().buildPermissionsTimeoutMs,
  buildContentTimeoutMs: getRuntimeTimeoutConfig().buildContentTimeoutMs,
  buildAssemblerTimeoutMs: getRuntimeTimeoutConfig().buildAssemblerTimeoutMs,
  buildAgentMaxRetries: getRuntimeTimeoutConfig().buildAgentMaxRetries,
  aiSkillsEnabled: String(process.env.AI_SKILLS_ENABLED || 'true').toLowerCase() === 'true',
  aiSkillsMaxChars: Number.parseInt(process.env.AI_SKILLS_MAX_CHARS || '12000', 10),
  aiSkillsMode: normalizeAiSkillsMode(process.env.AI_SKILLS_MODE),
  discordTemplateExecutionEnabled: String(process.env.DISCORD_TEMPLATE_EXECUTION_ENABLED || 'false').toLowerCase() === 'true',
  attachmentTextMaxBytes: Number.parseInt(process.env.ATTACHMENT_TEXT_MAX_BYTES || '1048576', 10),
  attachmentFetchTimeoutMs: Number.parseInt(process.env.ATTACHMENT_FETCH_TIMEOUT_MS || '10000', 10),
  buildBriefMaxChars: Number.parseInt(process.env.BUILD_BRIEF_MAX_CHARS || '60000', 10),
  staffRoleIds: (process.env.STAFF_ROLE_IDS || '')
    .split(',')
    .map((roleId) => roleId.trim())
    .filter(Boolean),
  botOwnerIds: (process.env.BOT_OWNER_IDS || '')
    .split(',')
    .map((userId) => userId.trim())
    .filter((userId) => /^[0-9]{5,25}$/.test(userId)),
  // Servers where /server effacer is always refused (comma-separated IDs).
  // Private message to the first owner when a feature breaks on a server.
  ownerAlerts: String(process.env.OWNER_ALERTS || 'true').trim().toLowerCase() !== 'false',
  protectedGuildIds: (process.env.PROTECTED_GUILD_IDS || '')
    .split(',')
    .map((guildId) => guildId.trim())
    .filter((guildId) => /^[0-9]{5,25}$/.test(guildId)),
  // Register slash commands on each server at startup and when the bot joins one.
  autoRegisterCommands: String(process.env.AUTO_REGISTER_COMMANDS || 'true').trim().toLowerCase() !== 'false',
  // /server setup default: structure only (false) or with the bot's live
  // features (tickets, role menus, temporary voice, counters, status).
  liveFeaturesByDefault: String(process.env.LIVE_FEATURES || 'false').trim().toLowerCase() === 'true',
  statusCheckIntervalMs: Number.parseInt(process.env.STATUS_CHECK_INTERVAL_MS || '60000', 10),
  // Heartbeat to status.zerolimit.agency (the secret must match STATUS_HEARTBEAT_SECRET on the site).
  statusHeartbeatUrl: (process.env.STATUS_HEARTBEAT_URL || 'https://zerolimit.agency/api/status/heartbeat').trim(),
  statusHeartbeatSecret: (process.env.STATUS_HEARTBEAT_SECRET || '').trim(),
  statusHeartbeatIntervalMs: Math.max(60000, parsePositiveInt(process.env.STATUS_HEARTBEAT_INTERVAL_MS, 120000)),
  socialCheckIntervalMs: Number.parseInt(process.env.SOCIAL_CHECK_INTERVAL_MS || '300000', 10),
  youtubeCheckIntervalMs: Number.parseInt(process.env.YOUTUBE_CHECK_INTERVAL_MS || '300000', 10) || 300000,
  socialFeeds: parseSocialFeeds(),
  dataDir: process.env.DATA_DIR && process.env.DATA_DIR.trim()
    ? path.resolve(process.env.DATA_DIR.trim())
    : path.join(process.cwd(), '.data'),
  branding: {
    name: 'Zero Limit',
    color: 0x0461ea,
  },
};

if (!Number.isFinite(config.statusCheckIntervalMs) || config.statusCheckIntervalMs <= 0) {
  config.statusCheckIntervalMs = 60000;
}

if (!Number.isFinite(config.socialCheckIntervalMs) || config.socialCheckIntervalMs <= 0) {
  config.socialCheckIntervalMs = 300000;
}

if (!Number.isFinite(config.attachmentTextMaxBytes) || config.attachmentTextMaxBytes <= 0) {
  config.attachmentTextMaxBytes = 1048576;
}

if (!Number.isFinite(config.lmStudioTimeoutMs) || config.lmStudioTimeoutMs <= 0) {
  config.lmStudioTimeoutMs = 180000;
}

if (!Number.isFinite(config.aiSkillsMaxChars) || config.aiSkillsMaxChars <= 0) {
  config.aiSkillsMaxChars = 12000;
}

if (!Number.isFinite(config.attachmentFetchTimeoutMs) || config.attachmentFetchTimeoutMs <= 0) {
  config.attachmentFetchTimeoutMs = 10000;
}

if (!Number.isFinite(config.buildBriefMaxChars) || config.buildBriefMaxChars < 2000) {
  config.buildBriefMaxChars = 60000;
}

config.getRuntimeTimeoutConfig = getRuntimeTimeoutConfig;
config.getEffectiveLmStudioTimeoutMs = getEffectiveLmStudioTimeoutMs;
config.getBuildRuntimeDiagnostics = getBuildRuntimeDiagnostics;

module.exports = config;
