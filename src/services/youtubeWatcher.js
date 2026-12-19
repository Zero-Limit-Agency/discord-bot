const { PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const logger = require('../utils/logger');
const { fetchYoutubeVideos } = require('./youtubeFeed');
const { listAllSubscriptions, markVideosSeen } = require('./youtubeStore');
const { createYoutubeVideoMessage } = require('../embeds/youtubeVideoEmbed');

/*
 * Posts every new video or Short of the followed YouTube channels in the
 * channel chosen on each server (/youtube ajouter). Each YouTube channel is
 * read once per check, whatever the number of servers following it.
 * Needs the bot online: nothing is posted while it is off, and videos
 * published meanwhile are announced at the next start (up to 3 per channel).
 */

const MAX_POSTS_PER_CHECK = 3;
const failures = new Map();

const logOnce = (key, message, meta) => {
  if (failures.get(key) === message) {
    return;
  }

  failures.set(key, message);
  logger.warn(message, meta);
};

const canPost = (channel) => {
  const permissions = channel?.permissionsFor?.(channel.guild?.members?.me);
  return Boolean(channel?.isTextBased?.()
    && permissions?.has(PermissionFlagsBits.ViewChannel)
    && permissions.has(PermissionFlagsBits.SendMessages)
    && permissions.has(PermissionFlagsBits.EmbedLinks));
};

/**
 * Videos to announce for one subscription, oldest first: never seen, and
 * not older than the moment the channel was followed.
 */
const pickNewVideos = (subscription, videos) => {
  const seen = new Set(subscription.seenVideoIds || []);
  const since = Date.parse(subscription.addedAt || '') || 0;

  return videos
    .filter((video) => !seen.has(video.id))
    .filter((video) => !video.publishedAt || Date.parse(video.publishedAt) >= since)
    .slice(0, MAX_POSTS_PER_CHECK)
    .reverse();
};

const runYoutubeCheck = async (client, { fetchVideos = fetchYoutubeVideos } = {}) => {
  const subscriptions = listAllSubscriptions();
  let posted = 0;

  if (!subscriptions.length) {
    return { posted };
  }

  const feeds = new Map();

  for (const youtubeChannelId of new Set(subscriptions.map((entry) => entry.youtubeChannelId))) {
    try {
      feeds.set(youtubeChannelId, await fetchVideos(youtubeChannelId));
      failures.delete(`feed:${youtubeChannelId}`);
    } catch (error) {
      logOnce(`feed:${youtubeChannelId}`, 'YouTube feed could not be read (next identical failures are not logged)', {
        youtubeChannelId,
        error: error.message,
      });
    }
  }

  for (const subscription of subscriptions) {
    const feed = feeds.get(subscription.youtubeChannelId);
    const videos = feed ? pickNewVideos(subscription, feed.videos) : [];

    if (!videos.length) {
      continue;
    }

    const guild = client.guilds.cache.get(subscription.guildId);
    const channel = guild
      ? guild.channels.cache.get(subscription.discordChannelId) || await guild.channels.fetch(subscription.discordChannelId).catch(() => null)
      : null;

    if (!canPost(channel)) {
      logOnce(`channel:${subscription.guildId}:${subscription.youtubeChannelId}`, 'YouTube notification channel is missing or not writable', {
        guildId: subscription.guildId,
        channelId: subscription.discordChannelId,
      });
      continue;
    }

    for (const video of videos) {
      try {
        await channel.send(createYoutubeVideoMessage(guild, subscription, video));
        markVideosSeen(subscription.guildId, subscription.youtubeChannelId, [video.id]);
        posted += 1;
        logger.info('YouTube video announced', { guildId: guild.id, youtubeChannelId: subscription.youtubeChannelId, videoId: video.id });
      } catch (error) {
        logger.warn('YouTube announcement failed', { guildId: guild.id, videoId: video.id, error: error.message });
        break;
      }
    }
  }

  return { posted };
};

const startYoutubeWatcher = (client) => {
  const intervalMs = Math.max(60000, config.youtubeCheckIntervalMs);
  const tick = () => runYoutubeCheck(client).catch((error) => {
    logger.error('YouTube check failed', { error: error.message });
  });

  tick();
  setInterval(tick, intervalMs);
  logger.info('YouTube watcher started', { subscriptions: listAllSubscriptions().length, intervalMs });
};

module.exports = {
  pickNewVideos,
  runYoutubeCheck,
  startYoutubeWatcher,
};
