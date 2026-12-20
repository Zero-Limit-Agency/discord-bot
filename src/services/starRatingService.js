const logger = require('../utils/logger');
const { getGuildBinding } = require('./guildSetupStore');

/*
 * Adds a star under every post that shares a link or a file in the channels of
 * bindings.starChannelIds (portfolios): members click it to vote for the post.
 */

const STAR = '⭐';
const LINK = /https?:\/\/\S+/i;

const addStarRating = async (message) => {
  const channelIds = message.guildId ? getGuildBinding(message.guildId, 'starChannelIds') || [] : [];

  if (!channelIds.includes(message.channelId) || message.author?.bot || message.system) {
    return false;
  }

  if (!LINK.test(message.content || '') && !message.attachments?.size) {
    return false;
  }

  try {
    await message.react(STAR);
    return true;
  } catch (error) {
    logger.warn('Star could not be added', { guildId: message.guildId, channelId: message.channelId, error: error.message });
    return false;
  }
};

module.exports = { STAR, addStarRating };
