const { EmbedBuilder } = require('discord.js');
const config = require('../config');

/*
 * Welcome embed sent when a member joins.
 * - Guilds built by the server builder get a French embed about that server,
 *   pointing to its rules, role menu and ticket channels.
 * - Other guilds keep the Zero Limit Agency welcome.
 */

const createAgencyWelcomeEmbed = (member) => {
  const botAvatarUrl = member.client.user
    ? member.client.user.displayAvatarURL({ extension: 'png', size: 512 })
    : null;
  const thumbnailUrl = config.welcomeLogoUrl || botAvatarUrl;

  const embed = new EmbedBuilder()
    .setColor(config.branding.color)
    .setTitle('Welcome to Zero Limit Agency')
    .setDescription('Welcome to the official Zero Limit Agency Discord server. Start by checking the key links below and make sure to read the rules before interacting.')
    .addFields(
      { name: '\u{1F310} Website', value: '[Visit our website](https://zerolimit.agency)' },
      { name: '\u{1D54F} Follow on X', value: '[Follow @Z0Agency](https://x.com/Z0Agency)' },
      { name: '\u{1F3B5} TikTok', value: '[Follow @z0agency](https://www.tiktok.com/@z0agency)' },
      { name: '\u{1F4DC} Start here', value: 'Read the rules, check how to use the server, and explore the official links.' },
      { name: '\u{1F3AB} Need help?', value: 'Open a ticket or contact the staff if you need support.' },
    )
    .setFooter({ text: config.branding.name })
    .setTimestamp();

  if (thumbnailUrl) {
    embed.setThumbnail(thumbnailUrl);
  }

  if (config.welcomeBannerUrl) {
    embed.setImage(config.welcomeBannerUrl);
  }

  return embed;
};

const existingChannelId = (guild, channelId) => (channelId && guild.channels.cache.has(channelId) ? channelId : null);

const createBuiltServerWelcomeEmbed = (member, setup) => {
  const guild = member.guild;
  const features = setup.features || {};
  const rulesChannelId = existingChannelId(guild, guild.rulesChannelId || setup.bindings?.rulesChannelId);
  const rolesChannelId = existingChannelId(guild, features.rolePanels?.[0]?.channelId);
  const ticketsChannelId = existingChannelId(guild, features.ticketPanels?.[0]?.channelId);
  const fields = [
    rulesChannelId ? { name: '📜 Les règles', value: `Commence par lire <#${rulesChannelId}>.`, inline: true } : null,
    rolesChannelId ? { name: '🎭 Tes rôles', value: `Choisis tes jeux et tes notifications dans <#${rolesChannelId}>.`, inline: true } : null,
    ticketsChannelId ? { name: '🎫 Besoin d\'aide ?', value: `Ouvre un ticket dans <#${ticketsChannelId}>.`, inline: true } : null,
  ].filter(Boolean);
  const count = guild.memberCount ? `Tu es notre **${guild.memberCount}ᵉ** membre.` : '';

  const embed = new EmbedBuilder()
    .setColor(config.branding.color)
    .setAuthor({ name: member.user.username, iconURL: member.user.displayAvatarURL({ extension: 'png', size: 128 }) })
    .setTitle(`Bienvenue sur ${guild.name} !`)
    .setDescription([`Salut ${member}, ravi de te voir ici !`, count].filter(Boolean).join(' '))
    .setFooter({ text: guild.name })
    .setTimestamp();

  if (fields.length) {
    embed.addFields(fields);
  }

  const thumbnailUrl = guild.iconURL({ extension: 'png', size: 256 })
    || member.client.user?.displayAvatarURL({ extension: 'png', size: 256 });

  if (thumbnailUrl) {
    embed.setThumbnail(thumbnailUrl);
  }

  return embed;
};

module.exports = (member, setup = null) => (setup
  ? createBuiltServerWelcomeEmbed(member, setup)
  : createAgencyWelcomeEmbed(member));
