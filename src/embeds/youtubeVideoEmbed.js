const { createGuildEmbed } = require('../services/guildBranding');
const { resolveGuildLanguage, t } = require('../i18n');

/*
 * Announcement of a new YouTube video or Short, in the server's colors and
 * language, with an optional role ping.
 */

const createYoutubeVideoMessage = (guild, subscription, video) => {
  const language = resolveGuildLanguage(guild);
  const headline = t(language, video.isShort ? 'youtube.newShort' : 'youtube.newVideo', { channel: subscription.name });
  const embed = createGuildEmbed(guild)
    .setAuthor({ name: subscription.name.slice(0, 256), url: `https://www.youtube.com/channel/${subscription.youtubeChannelId}` })
    .setTitle(video.title.slice(0, 256))
    .setURL(video.url)
    .setImage(video.thumbnail)
    .setFooter({ text: 'YouTube' });

  if (video.publishedAt) {
    embed.setTimestamp(new Date(video.publishedAt));
  }

  const mention = subscription.mentionRoleId
    ? (subscription.mentionRoleId === guild.id ? '@everyone ' : `<@&${subscription.mentionRoleId}> `)
    : '';

  return {
    content: `${mention}${headline}\n${video.url}`,
    embeds: [embed],
    allowedMentions: subscription.mentionRoleId === guild.id
      ? { parse: ['everyone'] }
      : { roles: subscription.mentionRoleId ? [subscription.mentionRoleId] : [] },
  };
};

module.exports = { createYoutubeVideoMessage };
