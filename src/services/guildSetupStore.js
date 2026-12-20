const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const logger = require('../utils/logger');
const { collectSetupFeatures, emptyFeatures } = require('./serverFeatures');

/*
 * Remembers what the server builder created on each guild (template refs ->
 * Discord IDs) and which created objects power the bot's own features
 * (welcome channel, status channel, socials channel, staff roles).
 *
 * Environment variables always win over stored bindings, so an existing
 * .env setup keeps working unchanged.
 */

const getSetupsDirectoryPath = () => path.join(config.dataDir, 'guild-setups');
const cache = new Map();

const isSafeGuildId = (guildId) => /^[0-9]{5,25}$/.test(String(guildId || ''));
const getSetupPath = (guildId) => path.join(getSetupsDirectoryPath(), `${guildId}.json`);

const readGuildSetup = (guildId) => {
  if (!isSafeGuildId(guildId)) {
    return null;
  }

  if (cache.has(guildId)) {
    return cache.get(guildId);
  }

  const filePath = getSetupPath(guildId);

  if (!fs.existsSync(filePath)) {
    cache.set(guildId, null);
    return null;
  }

  try {
    const record = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    cache.set(guildId, record);
    return record;
  } catch (error) {
    logger.error('Guild setup record is unreadable', { guildId, error: error.message });
    cache.set(guildId, null);
    return null;
  }
};

/**
 * Splits runner runtime refs (FUTURE_ROLE_x -> id) into readable maps.
 */
const splitRuntimeRefs = (runtimeRefs = {}) => {
  const created = { roles: {}, categories: {}, channels: {} };

  Object.entries(runtimeRefs).forEach(([placeholder, runtimeId]) => {
    const match = /^FUTURE_(ROLE|CATEGORY|CHANNEL)_(.+)$/.exec(placeholder);

    if (!match) {
      return;
    }

    const bucket = { ROLE: 'roles', CATEGORY: 'categories', CHANNEL: 'channels' }[match[1]];
    created[bucket][match[2]] = runtimeId;
  });

  return created;
};

/**
 * Resolves template bindings (template refs) into Discord IDs.
 */
const resolveBindings = (bindings, created) => {
  if (!bindings) {
    return {};
  }

  const resolved = {};

  Object.entries(bindings).forEach(([key, value]) => {
    if (key === 'staffRoleIds') {
      const roleIds = (value || []).map((roleRef) => created.roles[roleRef]).filter(Boolean);

      if (roleIds.length) {
        resolved.staffRoleIds = roleIds;
      }

      return;
    }

    if (created.channels[value]) {
      resolved[key] = created.channels[value];
    }
  });

  return resolved;
};

/**
 * Bindings of a template (plus its rules channel, which feeds the welcome
 * embed even without a Community server) resolved into Discord IDs.
 */
const resolveTemplateBindings = (template, created) => {
  const rulesChannelRef = template?.settings?.rulesChannelId;
  const bindings = template?.bindings || {};
  return resolveBindings(rulesChannelRef ? { rulesChannelId: rulesChannelRef, ...bindings } : bindings, created);
};

const writeRecord = (guildId, record) => {
  fs.mkdirSync(getSetupsDirectoryPath(), { recursive: true });
  const filePath = getSetupPath(guildId);
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryPath, filePath);
  cache.set(guildId, record);
  return filePath;
};

const saveGuildSetup = ({
  guildId,
  templateSlug,
  templateName,
  runtimeRefs,
  bindings,
  createdBy,
  template = null,
}) => {
  if (!isSafeGuildId(guildId)) {
    return { ok: false, error: 'A valid guild ID is required.' };
  }

  const created = splitRuntimeRefs(runtimeRefs);
  const record = {
    guildId,
    templateSlug: templateSlug || null,
    templateName: templateName || null,
    style: template?.style || null,
    theme: template?.theme || null,
    language: template?.language || null,
    // false: structure only, the server works without the bot after delivery.
    liveFeatures: template?.liveFeatures !== false,
    createdBy: createdBy || null,
    createdAt: new Date().toISOString(),
    created,
    bindings: resolveTemplateBindings({ ...(template || {}), bindings: bindings || template?.bindings }, created),
    features: collectSetupFeatures(template, created),
    ticketCounter: 0,
  };

  try {
    const filePath = writeRecord(guildId, record);
    logger.info('Guild setup saved', {
      guildId,
      template: templateSlug,
      bindings: Object.keys(record.bindings).join(',') || 'none',
    });
    return { ok: true, record, filePath };
  } catch (error) {
    logger.error('Guild setup could not be saved', { guildId, error: error.message });
    return { ok: false, error: error.message };
  }
};

const getGuildBinding = (guildId, key) => readGuildSetup(guildId)?.bindings?.[key] || null;

/**
 * Finds the home server's channel binding for features driven by the .env
 * (site status, socials). With GUILD_ID, only that server is used, so a
 * client server never shows the owner's site or posts. Without GUILD_ID
 * (single-server install), the only stored setup that defines it.
 */
const findChannelBinding = (key) => {
  if (config.guildId) {
    return getGuildBinding(config.guildId, key);
  }

  const directoryPath = getSetupsDirectoryPath();

  if (!fs.existsSync(directoryPath)) {
    return null;
  }

  const matches = fs.readdirSync(directoryPath)
    .filter((fileName) => fileName.endsWith('.json'))
    .map((fileName) => getGuildBinding(fileName.replace(/\.json$/, ''), key))
    .filter(Boolean);

  return matches.length === 1 ? matches[0] : null;
};

const clearGuildSetupCache = () => cache.clear();

/**
 * Applies a change to a stored setup (for example the ticket counter).
 * Returns the updated record, or null when there is no setup.
 */
const updateGuildSetup = (guildId, mutate) => {
  const current = readGuildSetup(guildId);

  if (!current) {
    return null;
  }

  const next = mutate({ ...current }) || current;

  try {
    writeRecord(guildId, next);
    return next;
  } catch (error) {
    logger.error('Guild setup could not be updated', { guildId, error: error.message });
    return null;
  }
};

/** Forgets what the bot built on a server (used after a full wipe). */
const deleteGuildSetup = (guildId) => {
  if (!isSafeGuildId(guildId)) {
    return false;
  }

  const filePath = getSetupPath(guildId);
  cache.delete(guildId);

  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    return true;
  } catch (error) {
    logger.error('Guild setup could not be deleted', { guildId, error: error.message });
    return false;
  }
};

const listGuildSetupIds = () => {
  const directoryPath = getSetupsDirectoryPath();

  if (!fs.existsSync(directoryPath)) {
    return [];
  }

  return fs.readdirSync(directoryPath)
    .filter((fileName) => fileName.endsWith('.json'))
    .map((fileName) => fileName.replace(/\.json$/, ''))
    .filter(isSafeGuildId);
};

const getGuildFeatures = (guildId) => readGuildSetup(guildId)?.features || emptyFeatures();

module.exports = {
  clearGuildSetupCache,
  deleteGuildSetup,
  getGuildFeatures,
  listGuildSetupIds,
  updateGuildSetup,
  findChannelBinding,
  getGuildBinding,
  readGuildSetup,
  resolveBindings,
  resolveTemplateBindings,
  saveGuildSetup,
  splitRuntimeRefs,
};
