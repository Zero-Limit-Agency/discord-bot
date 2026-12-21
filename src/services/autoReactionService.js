const logger = require('../utils/logger');
const { getGuildBinding } = require('./guildSetupStore');

/*
 * Automatic reactions: every new message in a chosen channel (announcements,
 * planning...) gets the server's reactions, the bot's own posts included.
 * Set with /fonctions reactions, stored as bindings.autoReactions.
 */

const MAX_EMOJIS = 10;
const CUSTOM = /^<a?:\w{2,32}:\d{17,20}>$/;
const segmenter = new Intl.Segmenter('fr', { granularity: 'grapheme' });

/**
 * Emojis from a text such as "❤️ 👍✅ <:ExempleLogo:123> :ExempleLogo: ExempleLogo".
 * Custom emojis are resolved by name among the server's emojis.
 * Returns { emojis, unknown }.
 */
const parseEmojis = (text, guild) => {
  const emojis = [];
  const unknown = [];
  const tokens = String(text || '').match(/<a?:\w{2,32}:\d{17,20}>|:?[\w-]{2,32}:?|\S/gu) || [];
  let pending = '';

  const flush = () => {
    if (!pending) return;
    for (const { segment } of segmenter.segment(pending)) {
      if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}]|^\d\uFE0F?\u20E3$/u.test(segment)) emojis.push(segment);
      else if (segment.trim()) unknown.push(segment);
    }
    pending = '';
  };

  tokens.forEach((token) => {
    if (CUSTOM.test(token)) {
      flush();
      emojis.push(token);
      return;
    }

    if (/^:?[\w-]{2,32}:?$/.test(token)) {
      flush();
      const name = token.replace(/:/g, '');
      const found = guild?.emojis?.cache?.find?.((emoji) => emoji.name === name || emoji.name?.toLowerCase() === name.toLowerCase());
      if (found) emojis.push(`<${found.animated ? 'a' : ''}:${found.name}:${found.id}>`);
      else unknown.push(token);
      return;
    }

    pending += token;
  });
  flush();

  return { emojis: Array.from(new Set(emojis)).slice(0, MAX_EMOJIS), unknown };
};

const reactionsFor = (guildId, channelId) => (getGuildBinding(guildId, 'autoReactions') || [])
  .find((entry) => entry.channelId === channelId)?.emojis || [];

/** Adds the channel's reactions to a new message, in order. */
const addAutoReactions = async (message) => {
  if (!message?.guild || message.system) return 0;

  const emojis = reactionsFor(message.guild.id, message.channelId);
  let added = 0;

  for (const emoji of emojis) {
    try {
      await message.react(emoji);
      added += 1;
    } catch (error) {
      logger.warn('Automatic reaction failed', { guildId: message.guild.id, channelId: message.channelId, emoji, error: error.message });
    }
  }

  return added;
};

/**
 * Automatic publishing: a new message in an announcement channel chosen with
 * /fonctions publier is published to the servers that follow the channel,
 * as if someone clicked "Publish". Discord allows 10 per hour per channel.
 */
const publications = new Map();
const autoPublish = async (message) => {
  if (!message?.guild || message.system) return false;

  const channels = getGuildBinding(message.guild.id, 'autoPublish') || [];
  if (!channels.includes(message.channelId)) return false;

  if (!message.crosspostable || message.poll || message.flags?.has?.(1) || message.flags?.has?.(2)) {
    logger.warn('Message could not be published automatically', { guildId: message.guild.id, channelId: message.channelId, messageId: message.id });
    return false;
  }

  try {
    const key = message.guild.id + ':' + message.channelId;
    const now = Date.now();
    const recent = (publications.get(key) || []).filter(time => time > now - 3600000);
    if (recent.length >= 10) return false;
    publications.set(key, [...recent, now]);
    await message.crosspost();
    logger.info('Message published automatically', { guildId: message.guild.id, channelId: message.channelId, messageId: message.id });
    return true;
  } catch (error) {
    logger.warn('Message could not be published automatically', { guildId: message.guild.id, channelId: message.channelId, error: error.message });
    return false;
  }
};

module.exports = {
  MAX_EMOJIS,
  addAutoReactions,
  autoPublish,
  parseEmojis,
  reactionsFor,
};
