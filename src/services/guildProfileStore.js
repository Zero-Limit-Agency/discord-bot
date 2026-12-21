const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const logger = require('../utils/logger');
const { normalizeLanguage } = require('../i18n/languages');

/*
 * Per-server content profile: what members of THIS server see in the bot's
 * messages (name, color, footer, logo, welcome texts). The bot itself can be
 * Zero Limit; the content it posts belongs to each server.
 *
 * Stored in .data/guild-profiles/<guildId>.json, separate from the setup
 * record (what was built), so a server can be customized without being
 * built by the bot, and rebuilt without losing its customization.
 *
 * Resolution order for every value: profile -> server builder template ->
 * the Discord server itself (name, icon) -> bot defaults.
 */

const DEFAULT_WELCOME = Object.freeze({
  title: 'Bienvenue sur {serveur} !',
  message: 'Salut {membre}, ravi de te voir ici ! Tu es notre **{nombre}ᵉ** membre.',
});

const MAX = { name: 80, footer: 120, title: 256, message: 1500, url: 500 };

const cache = new Map();
const isSafeGuildId = (guildId) => /^[0-9]{5,25}$/.test(String(guildId || ''));
const getProfilesDirectoryPath = () => path.join(config.dataDir, 'guild-profiles');
const getProfilePath = (guildId) => path.join(getProfilesDirectoryPath(), `${guildId}.json`);
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanString = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/**
 * Accepts 0x0461EA, '#0461EA', '0461ea' or 'rgb'-less hex strings.
 * Returns an integer color or null.
 */
const parseColor = (value) => {
  if (Number.isInteger(value) && value >= 0 && value <= 0xffffff) {
    return value;
  }

  const match = /^#?([0-9a-f]{6})$/i.exec(String(value || '').trim());
  return match ? Number.parseInt(match[1], 16) : null;
};

const formatColor = (value) => (Number.isInteger(value) ? `#${value.toString(16).padStart(6, '0').toUpperCase()}` : null);

const isHttpUrl = (value) => {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch (error) {
    return false;
  }
};

/**
 * Keeps only known, valid fields so a hand-edited or old file never breaks
 * an embed.
 */
const sanitizeProfile = (raw = {}) => {
  const branding = isPlainObject(raw.branding) ? raw.branding : {};
  const welcome = isPlainObject(raw.welcome) ? raw.welcome : {};
  const profile = {
    branding: {},
    welcome: {},
  };

  const name = cleanString(branding.name, MAX.name);
  const footer = cleanString(branding.footer, MAX.footer);
  const color = parseColor(branding.color);
  const logoUrl = cleanString(branding.logoUrl, MAX.url);

  if (name) profile.branding.name = name;
  if (footer) profile.branding.footer = footer;
  if (color !== null) profile.branding.color = color;
  if (logoUrl && isHttpUrl(logoUrl)) profile.branding.logoUrl = logoUrl;

  const title = cleanString(welcome.title, MAX.title);
  const message = cleanString(welcome.message, MAX.message);
  const bannerUrl = cleanString(welcome.bannerUrl, MAX.url);

  if (title) profile.welcome.title = title;
  if (message) profile.welcome.message = message;
  if (bannerUrl && isHttpUrl(bannerUrl)) profile.welcome.bannerUrl = bannerUrl;
  // Banner uploaded with /config bienvenue image:, stored in DATA_DIR/welcome-banners.
  if (typeof welcome.bannerFile === 'string' && /^\d{5,25}\.(png|jpe?g|gif|webp)$/i.test(welcome.bannerFile)) profile.welcome.bannerFile = welcome.bannerFile;
  // "carte": server name and logo on top, member avatar, banner, no links nor count.
  if (welcome.style === 'carte') profile.welcome.style = 'carte';
  if (welcome.enabled === false) profile.welcome.enabled = false;

  // Website watched by the site status channel of this server.
  const siteUrl = cleanString(raw.site?.url, MAX.url);

  if (siteUrl && isHttpUrl(siteUrl)) {
    profile.site = { url: siteUrl };
  }

  // Language of what members see (welcome, tickets, role menus, counters).
  const language = normalizeLanguage(raw.language);

  if (language) {
    profile.language = language;
  }

  return profile;
};

const readGuildProfile = (guildId) => {
  if (!isSafeGuildId(guildId)) {
    return null;
  }

  if (cache.has(guildId)) {
    return cache.get(guildId);
  }

  const filePath = getProfilePath(guildId);
  let profile = null;

  if (fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      profile = { ...sanitizeProfile(raw), updatedAt: raw.updatedAt || null, updatedBy: raw.updatedBy || null };
    } catch (error) {
      logger.error('Guild profile is unreadable', { guildId, error: error.message });
    }
  }

  cache.set(guildId, profile);
  return profile;
};

const writeGuildProfile = (guildId, profile, updatedBy = null) => {
  fs.mkdirSync(getProfilesDirectoryPath(), { recursive: true });
  const record = {
    guildId,
    ...sanitizeProfile(profile),
    updatedAt: new Date().toISOString(),
    updatedBy: updatedBy || profile?.updatedBy || null,
  };
  const filePath = getProfilePath(guildId);
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryPath, filePath);
  cache.set(guildId, { ...sanitizeProfile(record), updatedAt: record.updatedAt, updatedBy: record.updatedBy });
  return cache.get(guildId);
};

/**
 * Applies a change to a guild profile (created on first use).
 * mutate receives a copy { branding, welcome } and returns the next profile.
 */
const updateGuildProfile = (guildId, mutate, updatedBy = null) => {
  if (!isSafeGuildId(guildId)) {
    return { ok: false, error: 'A valid guild ID is required.' };
  }

  const current = readGuildProfile(guildId) || { branding: {}, welcome: {} };
  const draft = {
    branding: { ...current.branding },
    welcome: { ...current.welcome },
    ...(current.site ? { site: { ...current.site } } : {}),
    ...(current.language ? { language: current.language } : {}),
  };

  try {
    const profile = writeGuildProfile(guildId, mutate(draft) || draft, updatedBy);
    logger.info('Guild profile updated', { guildId, userId: updatedBy || 'system' });
    return { ok: true, profile };
  } catch (error) {
    logger.error('Guild profile could not be saved', { guildId, error: error.message });
    return { ok: false, error: error.message };
  }
};

const deleteGuildProfile = (guildId) => {
  if (!isSafeGuildId(guildId)) {
    return false;
  }

  const filePath = getProfilePath(guildId);
  cache.delete(guildId);

  if (!fs.existsSync(filePath)) {
    return false;
  }

  fs.unlinkSync(filePath);
  logger.info('Guild profile reset', { guildId });
  return true;
};

/**
 * Seeds a profile from a template's "branding" block after a setup. Values
 * already set by hand are kept.
 */
const seedGuildProfileFromTemplate = (guildId, template, updatedBy = null, { overwriteColor = false } = {}) => {
  const templateBranding = isPlainObject(template?.branding) ? template.branding : {};
  const templateWelcome = isPlainObject(template?.branding?.welcome) ? template.branding.welcome : {};
  const seed = sanitizeProfile({
    branding: {
      name: templateBranding.name,
      footer: templateBranding.footer,
      color: templateBranding.color,
      logoUrl: templateBranding.logoUrl,
    },
    welcome: templateWelcome,
    language: template?.language,
  });
  const current = readGuildProfile(guildId);
  const needsLanguage = seed.language && !current?.language;

  if (!Object.keys(seed.branding).length && !Object.keys(seed.welcome).length && !needsLanguage) {
    return { ok: true, profile: current, seeded: false };
  }

  const result = updateGuildProfile(guildId, (draft) => {
    const branding = { ...seed.branding, ...draft.branding };

    if (overwriteColor && seed.branding.color !== undefined) {
      branding.color = seed.branding.color;
    }

    return {
      ...draft,
      branding,
      welcome: { ...seed.welcome, ...draft.welcome },
      ...(draft.language || seed.language ? { language: draft.language || seed.language } : {}),
    };
  }, updatedBy);

  return { ...result, seeded: result.ok };
};

const clearGuildProfileCache = () => cache.clear();

const listGuildProfileIds = () => {
  const directoryPath = getProfilesDirectoryPath();

  if (!fs.existsSync(directoryPath)) {
    return [];
  }

  return fs.readdirSync(directoryPath)
    .filter((fileName) => fileName.endsWith('.json'))
    .map((fileName) => fileName.replace(/\.json$/, ''))
    .filter(isSafeGuildId);
};

module.exports = {
  DEFAULT_WELCOME,
  clearGuildProfileCache,
  deleteGuildProfile,
  formatColor,
  isHttpUrl,
  listGuildProfileIds,
  parseColor,
  readGuildProfile,
  sanitizeProfile,
  seedGuildProfileFromTemplate,
  updateGuildProfile,
};
