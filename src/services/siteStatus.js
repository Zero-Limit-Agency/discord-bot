const config = require('../config');
const logger = require('../utils/logger');
const { getGuildBinding, findChannelBinding } = require('./guildSetupStore');
const { listGuildProfileIds, readGuildProfile } = require('./guildProfileStore');

/*
 * Site status channels: a locked channel renamed to online / maintenance /
 * offline according to a website.
 * - the home server watches SITE_STATUS_URL (STATUS_CHANNEL_ID or its
 *   builder status channel);
 * - every other server can watch its own site with /config site, shown in
 *   the status channel its builder created.
 * Each channel is renamed only when its status changes (Discord allows
 * about two renames per 10 minutes).
 */

const STATUS_CHANNEL_NAMES = {
  online: '\u{1F7E2}\u30FBsite-online',
  maintenance: '\u{1F7E0}\u30FBsite-maintenance',
  offline: '\u{1F534}\u30FBsite-offline',
};

const REQUEST_TIMEOUT_MS = 10000;

const getHomeStatusChannelId = () => config.statusChannelId || findChannelBinding('statusChannelId');

const normalizeStatus = (value) => {
  if (!value) {
    return 'offline';
  }

  const normalized = String(value).trim().toLowerCase();

  if (normalized === 'online') {
    return 'online';
  }

  if (normalized === 'maintenance') {
    return 'maintenance';
  }

  return 'offline';
};

const getStatusFromResponse = async (response) => {
  const contentType = response.headers.get('content-type') || '';

  if (contentType.includes('application/json')) {
    const data = await response.json().catch(() => ({}));
    if (data && typeof data.status === 'string') {
      return normalizeStatus(data.status);
    }
  }

  if (response.status === 503) {
    return 'maintenance';
  }

  return response.ok ? 'online' : 'offline';
};

const fetchSiteStatus = async (url = config.siteStatusUrl) => {
  if (!url) {
    return null;
  }

  try {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.username || target.password || target.port
      || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(target.hostname) || /\.(localhost|internal|local)$/i.test(target.hostname)) return null;
    const response = await fetch(url, {
      redirect: 'error',
      headers: {
        'user-agent': 'zero-limit-discord-bot',
        accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    return getStatusFromResponse(response);
  } catch (error) {
    // Unreachable site (DNS, timeout, TLS): shown as offline.
    logger.warn('Site could not be reached', { url, error: error.message });
    return 'offline';
  }
};

/**
 * Every (site, channel) pair to watch. A channel is never watched twice.
 */
const listStatusTargets = () => {
  const targets = [];
  const usedChannels = new Set();
  const homeChannelId = getHomeStatusChannelId();

  if (config.guildId && config.siteStatusUrl && homeChannelId) {
    targets.push({ guildId: config.guildId || null, url: config.siteStatusUrl, channelId: homeChannelId });
    usedChannels.add(homeChannelId);
  }

  listGuildProfileIds().forEach((guildId) => {
    const url = readGuildProfile(guildId)?.site?.url;
    const channelId = url ? getGuildBinding(guildId, 'statusChannelId') : null;

    if (url && channelId && !usedChannels.has(channelId)) {
      targets.push({ guildId, url, channelId });
      usedChannels.add(channelId);
    }
  });

  return targets;
};

const renameStatusChannel = async (client, target, status) => {
  const channel = await client.channels.fetch(target.channelId).catch(() => null);

  if (!channel || !channel.manageable) {
    logger.warn('Status channel not found or not manageable', { guildId: target.guildId, channelId: target.channelId });
    return;
  }

  if (target.guildId && channel.guildId && channel.guildId !== target.guildId) {
    logger.warn('Status channel belongs to another server, skipped', { guildId: target.guildId, channelId: channel.id });
    return;
  }

  const nextName = STATUS_CHANNEL_NAMES[status] || STATUS_CHANNEL_NAMES.offline;

  if (channel.name === nextName) {
    return;
  }

  await channel.setName(nextName, 'Site status update');
  logger.info('Status channel renamed', { guildId: channel.guildId, channelId: channel.id, status, nextName });
};

const runSiteStatusCheck = async (client) => {
  const targets = listStatusTargets();

  if (!targets.length) {
    return;
  }

  for (const target of targets) {
    try {
      const status = await fetchSiteStatus(target.url);
      await renameStatusChannel(client, target, status);
      logger.info('Site status check completed', { guildId: target.guildId, status });
    } catch (error) {
      logger.error('Site status check failed', { guildId: target.guildId, error: error.message });
    }
  }
};

const startSiteStatusMonitor = async (client) => {
  const targets = listStatusTargets();

  if (!targets.length) {
    logger.warn('Site status monitor started in safe mode (no site to watch yet)', {
      hasHomeUrl: Boolean(config.siteStatusUrl),
      hasHomeChannel: Boolean(getHomeStatusChannelId()),
    });
  } else {
    logger.info('Site status monitor started', { sites: targets.length });
  }

  await runSiteStatusCheck(client);

  setInterval(() => {
    runSiteStatusCheck(client).catch((error) => {
      logger.error('Unexpected site status interval error', { error: error.message });
    });
  }, config.statusCheckIntervalMs);
};

module.exports = {
  STATUS_CHANNEL_NAMES,
  fetchSiteStatus,
  listStatusTargets,
  normalizeStatus,
  runSiteStatusCheck,
  startSiteStatusMonitor,
};
