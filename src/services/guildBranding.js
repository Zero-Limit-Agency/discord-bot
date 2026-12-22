const { EmbedBuilder } = require('discord.js');
const config = require('../config');
const { readGuildProfile } = require('./guildProfileStore');
const { guildImageAttachment } = require('./guildImageStore');

/*
 * The look of every message the bot posts INSIDE a server (panels, tickets,
 * welcome, announcements). Builder/admin screens keep the bot's own identity.
 */

const resolveGuildBranding = (guild) => {
  const profile = guild?.id ? readGuildProfile(guild.id) : null;
  const branding = profile?.branding || {};
  const name = branding.name || guild?.name || config.branding.name;
  const guildIcon = typeof guild?.iconURL === 'function' ? guild.iconURL({ extension: 'png', size: 256 }) : null;

  return {
    name,
    color: Number.isInteger(branding.color) ? branding.color : config.branding.color,
    footer: branding.footer || name,
    logoUrl: branding.logoUrl || guildIcon || null,
    customized: Boolean(profile),
  };
};

/**
 * The logo to show in a message: { url, files }. An uploaded logo is sent
 * with the message; where the bot may not attach files, the server icon is
 * used instead.
 */
const resolveGuildLogo = (guild, { canAttach = true } = {}) => {
  const file = canAttach && guild?.id
    ? guildImageAttachment('logos', guild.id, readGuildProfile(guild.id)?.branding?.logoFile)
    : null;
  return file
    ? { url: `attachment://${file.name}`, files: [file] }
    : { url: resolveGuildBranding(guild).logoUrl, files: [] };
};

/**
 * An embed already colored for this server.
 */
const createGuildEmbed = (guild) => new EmbedBuilder().setColor(resolveGuildBranding(guild).color);

/**
 * Replaces {membre}, {serveur}, {nombre} (and English aliases) in a text.
 */
const fillTemplateText = (text, values = {}) => String(text || '').replace(/\{(\w+)\}/g, (match, key) => {
  const aliases = {
    membre: 'member', member: 'member', user: 'member',
    serveur: 'server', server: 'server',
    nombre: 'count', count: 'count',
    pseudo: 'username', username: 'username',
  };
  const value = values[aliases[key.toLowerCase()]];
  return value === undefined || value === null ? match : String(value);
});

module.exports = {
  createGuildEmbed,
  fillTemplateText,
  resolveGuildBranding,
  resolveGuildLogo,
};
