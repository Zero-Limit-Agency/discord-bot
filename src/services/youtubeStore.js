const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const logger = require('../utils/logger');

/*
 * YouTube channels followed by each server, in
 * DATA_DIR/youtube-subscriptions.json:
 *   { guilds: { <guildId>: [{ youtubeChannelId, name, discordChannelId,
 *     mentionRoleId, addedAt, addedBy, seenVideoIds }] } }
 * seenVideoIds keeps the latest videos already announced (or present when
 * the channel was added) so nothing is posted twice.
 */

const MAX_PER_GUILD = 25;
const MAX_SEEN = 60;

const getStorePath = () => path.join(config.dataDir, 'youtube-subscriptions.json');
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const readStore = () => {
  const filePath = getStorePath();

  if (!fs.existsSync(filePath)) {
    return { guilds: {} };
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return { guilds: isPlainObject(parsed?.guilds) ? parsed.guilds : {} };
  } catch (error) {
    logger.error('YouTube subscriptions are unreadable', { error: error.message });
    return { guilds: {} };
  }
};

const writeStore = (store) => {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const filePath = getStorePath();
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryPath, filePath);
};

const listGuildSubscriptions = (guildId) => {
  const entries = readStore().guilds[guildId];
  return Array.isArray(entries) ? entries : [];
};

const listAllSubscriptions = () => Object.entries(readStore().guilds)
  .flatMap(([guildId, entries]) => (Array.isArray(entries) ? entries.map((entry) => ({ ...entry, guildId })) : []));

/**
 * Adds or replaces the subscription of a server to a YouTube channel.
 */
const saveSubscription = (guildId, subscription) => {
  const store = readStore();
  const entries = Array.isArray(store.guilds[guildId]) ? store.guilds[guildId] : [];
  const others = entries.filter((entry) => entry.youtubeChannelId !== subscription.youtubeChannelId);

  if (others.length >= MAX_PER_GUILD) {
    return { ok: false, error: `Maximum ${MAX_PER_GUILD} chaînes YouTube par serveur.` };
  }

  const record = { ...subscription, seenVideoIds: (subscription.seenVideoIds || []).slice(0, MAX_SEEN) };
  store.guilds[guildId] = [...others, record];
  writeStore(store);
  return { ok: true, subscription: record, replaced: others.length !== entries.length };
};

const removeSubscription = (guildId, youtubeChannelId) => {
  const store = readStore();
  const entries = Array.isArray(store.guilds[guildId]) ? store.guilds[guildId] : [];
  const kept = entries.filter((entry) => entry.youtubeChannelId !== youtubeChannelId);

  if (kept.length === entries.length) {
    return null;
  }

  if (kept.length) {
    store.guilds[guildId] = kept;
  } else {
    delete store.guilds[guildId];
  }

  writeStore(store);
  return entries.find((entry) => entry.youtubeChannelId === youtubeChannelId);
};

/**
 * Remembers announced videos (newest first, capped).
 */
const markVideosSeen = (guildId, youtubeChannelId, videoIds) => {
  const store = readStore();
  const entry = (store.guilds[guildId] || []).find((item) => item.youtubeChannelId === youtubeChannelId);

  if (!entry) {
    return;
  }

  entry.seenVideoIds = [...new Set([...videoIds, ...(entry.seenVideoIds || [])])].slice(0, MAX_SEEN);
  writeStore(store);
};

module.exports = {
  MAX_PER_GUILD,
  listAllSubscriptions,
  listGuildSubscriptions,
  markVideosSeen,
  removeSubscription,
  saveSubscription,
};
