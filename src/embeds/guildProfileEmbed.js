const { EmbedBuilder } = require('discord.js');
const { DEFAULT_WELCOME, formatColor, readGuildProfile } = require('../services/guildProfileStore');
const { resolveGuildBranding } = require('../services/guildBranding');

/*
 * Shows what the bot uses for a server's own content, and where each value
 * comes from (set with /config or default).
 */

const origin = (value) => (value ? '' : ' *(par défaut)*');

const createGuildProfileEmbed = (guild, { title = 'Personnalisation du serveur', notes = [] } = {}) => {
  const profile = readGuildProfile(guild.id) || { branding: {}, welcome: {} };
  const branding = resolveGuildBranding(guild);
  const welcome = profile.welcome || {};

  const embed = new EmbedBuilder()
    .setColor(branding.color)
    .setTitle(title)
    .setDescription('Ce que les membres voient dans les messages du bot sur **ce** serveur : panneaux, tickets, bienvenue, annonces.')
    .addFields(
      { name: 'Nom affiché', value: `${branding.name}${origin(profile.branding.name)}`, inline: true },
      { name: 'Couleur', value: `${formatColor(branding.color)}${origin(profile.branding.color !== undefined)}`, inline: true },
      { name: 'Pied de message', value: `${branding.footer}${origin(profile.branding.footer)}`, inline: true },
      { name: 'Logo', value: profile.branding.logoUrl ? `[lien](${profile.branding.logoUrl})` : 'Icône du serveur *(par défaut)*', inline: true },
      { name: 'Bienvenue', value: welcome.enabled === false ? '❌ Désactivé' : '✅ Activé', inline: true },
      { name: 'Bannière de bienvenue', value: welcome.bannerUrl ? `[lien](${welcome.bannerUrl})` : 'Aucune', inline: true },
      { name: 'Site surveillé', value: profile.site?.url || 'Aucun', inline: true },
      { name: 'Titre de bienvenue', value: `${welcome.title || DEFAULT_WELCOME.title}${origin(welcome.title)}`.slice(0, 1024) },
      { name: 'Message de bienvenue', value: `${welcome.message || DEFAULT_WELCOME.message}${origin(welcome.message)}`.slice(0, 1024) },
    )
    .setFooter({ text: 'Variables : {membre} {pseudo} {serveur} {nombre}' });

  if (branding.logoUrl) {
    embed.setThumbnail(branding.logoUrl);
  }

  if (notes.length) {
    embed.addFields({ name: 'Résultat', value: notes.join('\n').slice(0, 1024) });
  }

  return embed;
};

module.exports = { createGuildProfileEmbed };
