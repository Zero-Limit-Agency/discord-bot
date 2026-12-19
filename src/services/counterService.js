const logger = require('../utils/logger');
const { getGuildFeatures, listGuildSetupIds } = require('./guildSetupStore');
const { LANGUAGES, resolveGuildLanguage } = require('../i18n');

/*
 * Keeps counter channels up to date ("👥 Membres : 571").
 *
 * Discord allows about two renames per channel every ten minutes, so a guild
 * is refreshed at most once every REFRESH_INTERVAL_MS: events in between
 * only schedule one delayed refresh.
 */

const REFRESH_INTERVAL_MS = 6 * 60 * 1000;
const PERIODIC_REFRESH_MS = 15 * 60 * 1000;

const lastRefreshAt = new Map();
const pendingTimers = new Map();

// Thousands separators follow the server's language (1 250 / 1,250 / 1.250).
const formatCount = (value, language = 'fr') => new Intl.NumberFormat(LANGUAGES[language]?.number || 'fr-FR')
  .format(value)
  .replace(/\u202f|\u00a0/g, ' ');

const readCounterValues = async (guild) => {
  const values = {
    members: guild.memberCount || 0,
    boosts: guild.premiumSubscriptionCount || 0,
    voice: guild.voiceStates?.cache?.filter((state) => state.channelId).size || 0,
    online: 0,
  };

  // Guild#fetch returns approximate counts, which need no privileged intent.
  const withCounts = typeof guild.fetch === 'function' ? await guild.fetch().catch(() => null) : null;

  if (withCounts) {
    values.members = withCounts.approximateMemberCount || values.members;
    values.online = withCounts.approximatePresenceCount || 0;
  }

  return values;
};

const refreshGuildCounters = async (guild) => {
  const counters = getGuildFeatures(guild?.id).counters || [];

  if (!counters.length) {
    return { updated: 0 };
  }

  lastRefreshAt.set(guild.id, Date.now());
  const values = await readCounterValues(guild);
  const language = resolveGuildLanguage(guild);
  let updated = 0;

  for (const counter of counters) {
    const channel = guild.channels.cache.get(counter.channelId)
      || await guild.channels.fetch(counter.channelId).catch(() => null);

    if (!channel || !channel.manageable) {
      continue;
    }

    const nextName = String(counter.format || '{count}')
      .replace(/\{count\}/g, formatCount(values[counter.kind] ?? 0, language))
      .slice(0, 100);

    if (channel.name === nextName) {
      continue;
    }

    try {
      await channel.setName(nextName, 'Server counter update');
      updated += 1;
    } catch (error) {
      logger.warn('Counter channel rename failed', { guildId: guild.id, channelId: channel.id, error: error.message });
    }
  }

  if (updated) {
    logger.info('Counter channels updated', { guildId: guild.id, updated });
  }

  return { updated };
};

/**
 * Asks for a refresh after a member or voice change, respecting the rename
 * rate limit.
 */
const requestCounterRefresh = (guild) => {
  if (!guild?.id || pendingTimers.has(guild.id)) {
    return;
  }

  if (!(getGuildFeatures(guild.id).counters || []).length) {
    return;
  }

  const elapsed = Date.now() - (lastRefreshAt.get(guild.id) || 0);
  const delay = Math.max(0, REFRESH_INTERVAL_MS - elapsed);
  const timer = setTimeout(() => {
    pendingTimers.delete(guild.id);
    refreshGuildCounters(guild).catch((error) => {
      logger.error('Counter refresh failed', { guildId: guild.id, error: error.message });
    });
  }, delay);

  timer.unref?.();
  pendingTimers.set(guild.id, timer);
};

const startCounterService = (client) => {
  const refreshAll = () => {
    listGuildSetupIds().forEach((guildId) => {
      const guild = client.guilds.cache.get(guildId);

      if (guild) {
        requestCounterRefresh(guild);
      }
    });
  };

  refreshAll();
  const interval = setInterval(refreshAll, PERIODIC_REFRESH_MS);
  interval.unref?.();
  logger.info('Counter service started', { guilds: listGuildSetupIds().length });
};

module.exports = {
  formatCount,
  refreshGuildCounters,
  requestCounterRefresh,
  startCounterService,
};
