const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const { readGuildProfile } = require('../services/guildProfileStore');
const { fillTemplateText, resolveGuildBranding, resolveGuildLogo } = require('../services/guildBranding');
const { resolveGuildLanguage, t } = require('../i18n');
const { guildImageAttachment } = require('../services/guildImageStore');

/*
 * Welcome embed sent when a member joins. Its content belongs to the server:
 * - every server gets a welcome in its own language, name, color and logo,
 *   with the texts set by /config bienvenue (or the defaults), pointing to
 *   its rules, role menu and ticket channels when the bot built them;
 * - only the home server (GUILD_ID), if it was neither built nor customized,
 *   keeps the historical Zero Limit welcome.
 */

const createZeroLimitWelcomeEmbed = (member) => {
  const botAvatarUrl = member.client.user
    ? member.client.user.displayAvatarURL({ extension: 'png', size: 512 })
    : null;
  const thumbnailUrl = config.welcomeLogoUrl || botAvatarUrl;

  const embed = new EmbedBuilder()
    .setColor(config.branding.color)
    .setTitle('Welcome to Zero Limit')
    .setDescription('Welcome to the official Zero Limit Discord server. Start by checking the key links below and make sure to read the rules before interacting.')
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

// A new member may not see every channel yet (see memberRoleService).
const visibleChannelId = (member, channelId) => {
  const id = existingChannelId(member.guild, channelId);
  const permissions = id ? member.guild.channels.cache.get(id).permissionsFor?.(member) : null;
  return permissions && !permissions.has(PermissionFlagsBits.ViewChannel) ? null : id;
};

const createServerWelcomeEmbed = (member, setup, profile, logoUrl) => {
  const guild = member.guild;
  const branding = resolveGuildBranding(guild);
  const welcome = profile?.welcome || {};
  const features = setup?.features || {};
  const rulesChannelId = existingChannelId(guild, guild.rulesChannelId || setup?.bindings?.rulesChannelId);
  const rolesChannelId = existingChannelId(guild, features.rolePanels?.[0]?.channelId);
  const ticketsChannelId = visibleChannelId(member, features.ticketPanels?.[0]?.channelId);
  // The welcome speaks the server's language (/config langue).
  const language = resolveGuildLanguage(guild);
  const field = (key, channelId) => ({
    name: t(language, `welcome.${key}Name`),
    value: t(language, `welcome.${key}Value`, { channel: `<#${channelId}>` }),
    inline: true,
  });
  const fields = [
    rulesChannelId ? field('rules', rulesChannelId) : null,
    rolesChannelId ? field('roles', rolesChannelId) : null,
    ticketsChannelId ? field('help', ticketsChannelId) : null,
  ].filter(Boolean);
  const values = {
    member: `${member}`,
    username: member.user.username,
    server: branding.name,
    count: guild.memberCount || '?',
  };
  const message = welcome.message || t(language, guild.memberCount ? 'welcome.message' : 'welcome.messageNoCount');

  const embed = new EmbedBuilder()
    .setColor(branding.color)
    .setAuthor({ name: member.user.username, iconURL: member.user.displayAvatarURL({ extension: 'png', size: 128 }) })
    .setTitle(fillTemplateText(welcome.title || t(language, 'welcome.title'), values).slice(0, 256))
    .setDescription(fillTemplateText(message, values).slice(0, 4000))
    .setFooter({ text: branding.footer })
    .setTimestamp();

  if (fields.length) {
    embed.addFields(fields);
  }

  const thumbnailUrl = logoUrl || member.client.user?.displayAvatarURL({ extension: 'png', size: 256 });

  if (thumbnailUrl) {
    embed.setThumbnail(thumbnailUrl);
  }

  if (welcome.bannerUrl) {
    embed.setImage(welcome.bannerUrl);
  }

  return embed;
};

/*
 * "carte" style (/config bienvenue style:carte): the server's name and logo on
 * top, the title, the message if any, the member's avatar and the banner.
 * No links, no member count: the member is already mentioned above the embed.
 */
const createCardWelcomeEmbed = (member, profile, bannerName, logoUrl) => {
  const branding = resolveGuildBranding(member.guild);
  const welcome = profile?.welcome || {};
  const language = resolveGuildLanguage(member.guild);
  const values = {
    member: `${member}`,
    username: member.user.username,
    server: branding.name,
    count: member.guild.memberCount || '?',
  };
  const embed = new EmbedBuilder()
    .setColor(branding.color)
    .setAuthor({ name: branding.name.slice(0, 256), ...(logoUrl ? { iconURL: logoUrl } : {}) })
    .setTitle(fillTemplateText(welcome.title || t(language, 'welcome.title'), values).slice(0, 256))
    .setThumbnail(member.user.displayAvatarURL({ extension: 'png', size: 256 }));

  if (welcome.message) embed.setDescription(fillTemplateText(welcome.message, values).slice(0, 4000));
  if (bannerName) embed.setImage(`attachment://${bannerName}`);
  else if (welcome.bannerUrl) embed.setImage(welcome.bannerUrl);
  return embed;
};

const createWelcomeEmbed = (member, setup = null, logoUrl = resolveGuildBranding(member.guild).logoUrl) => {
  const profile = readGuildProfile(member.guild?.id);
  const isUntouchedHomeServer = !setup && !profile && config.guildId && member.guild?.id === config.guildId;

  return isUntouchedHomeServer
    ? createZeroLimitWelcomeEmbed(member)
    : createServerWelcomeEmbed(member, setup, profile, logoUrl);
};

/** Everything to send: the embed and the uploaded images it shows. */
const createWelcomeMessage = (member, setup = null, { canAttach = true } = {}) => {
  const profile = readGuildProfile(member.guild?.id);
  const banner = canAttach ? guildImageAttachment('welcome-banners', member.guild.id, profile?.welcome?.bannerFile) : null;
  const logo = resolveGuildLogo(member.guild, { canAttach });
  const files = [...(banner ? [banner] : []), ...logo.files];

  if (profile?.welcome?.style === 'carte') {
    return { embeds: [createCardWelcomeEmbed(member, profile, banner?.name, logo.url)], files };
  }

  const embed = createWelcomeEmbed(member, setup, logo.url);
  if (banner) embed.setImage(`attachment://${banner.name}`);
  return { embeds: [embed], files };
};

module.exports = createWelcomeEmbed;
module.exports.createWelcomeMessage = createWelcomeMessage;
