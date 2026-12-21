const storage = require('./store');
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

const cache = new Map();
const isSafeGuildId = id => /^[0-9]{5,25}$/.test(id);
const readGuildSetup = id => {
  if (!isSafeGuildId(id)) return null;
  if (!cache.has(id)) cache.set(id, storage.get(id, 'guild-setups'));
  return cache.get(id);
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
  storage.put(guildId, 'guild-setups', record);
  cache.set(guildId, record);
  return path.join(config.dataDir, 'guild-setups', guildId + '.json');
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

const findChannelBinding = key => config.guildId ? getGuildBinding(config.guildId, key) : null;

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

  storage.put(guildId, 'guild-setups', null);
  cache.delete(guildId);
  return true;
};
const listGuildSetupIds = () => storage.ids('guild-setups');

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
