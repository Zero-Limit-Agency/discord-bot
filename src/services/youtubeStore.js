const storage = require('./store');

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

const readStore = () => ({ guilds: storage.grouped('youtube-subscriptions') });
const writeStore = (store, id) => storage.saveGrouped('youtube-subscriptions', id, store.guilds);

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
  writeStore(store, guildId);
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

  writeStore(store, guildId);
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
  writeStore(store, guildId);
};

module.exports = {
  MAX_PER_GUILD,
  listAllSubscriptions,
  listGuildSubscriptions,
  markVideosSeen,
  removeSubscription,
  saveSubscription,
};
