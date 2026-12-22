const { EmbedBuilder } = require('discord.js');
const { formatColor, readGuildProfile } = require('../services/guildProfileStore');
const { resolveGuildBranding, resolveGuildLogo } = require('../services/guildBranding');
const { LANGUAGES, resolveGuildLanguage, t } = require('../i18n');

/*
 * Shows what the bot uses for a server's own content, and where each value
 * comes from (set with /config or default).
 */

const origin = (value) => (value ? '' : ' *(par défaut)*');

const createGuildProfileMessage = (guild, { title = 'Personnalisation du serveur', notes = [] } = {}) => {
  const profile = readGuildProfile(guild.id) || { branding: {}, welcome: {} };
  const branding = resolveGuildBranding(guild);
  const welcome = profile.welcome || {};
  const language = resolveGuildLanguage(guild);

  const embed = new EmbedBuilder()
    .setColor(branding.color)
    .setTitle(title)
    .setDescription('Ce que les membres voient dans les messages du bot sur **ce** serveur : panneaux, tickets, bienvenue, annonces.')
    .addFields(
      { name: 'Nom affiché', value: `${branding.name}${origin(profile.branding.name)}`, inline: true },
      { name: 'Couleur', value: `${formatColor(branding.color)}${origin(profile.branding.color !== undefined)}`, inline: true },
      { name: 'Pied de message', value: `${branding.footer}${origin(profile.branding.footer)}`, inline: true },
      { name: 'Logo', value: profile.branding.logoFile ? 'Image importée' : profile.branding.logoUrl ? `[lien](${profile.branding.logoUrl})` : 'Icône du serveur *(par défaut)*', inline: true },
      { name: 'Nom du bot ici', value: `${guild.members?.me?.displayName || 'Inconnu'}${origin(guild.members?.me?.nickname)}`, inline: true },
      { name: 'Bienvenue', value: `${welcome.enabled === false ? '❌ Désactivé' : '✅ Activé'} · ${welcome.style === 'carte' ? 'carte' : 'classique'}`, inline: true },
      { name: 'Bannière de bienvenue', value: welcome.bannerFile ? 'Image importée' : welcome.bannerUrl ? `[lien](${welcome.bannerUrl})` : 'Aucune', inline: true },
      { name: 'Site surveillé', value: profile.site?.url || 'Aucun', inline: true },
      { name: 'Langue', value: `${LANGUAGES[language].label}${origin(profile.language)}`, inline: true },
      { name: 'Titre de bienvenue', value: `${welcome.title || t(language, 'welcome.title')}${origin(welcome.title)}`.slice(0, 1024) },
      { name: 'Message de bienvenue', value: `${welcome.message || t(language, 'welcome.message')}${origin(welcome.message)}`.slice(0, 1024) },
    )
    .setFooter({ text: 'Variables : {membre} {pseudo} {serveur} {nombre}' });

  const logo = resolveGuildLogo(guild);

  if (logo.url) {
    embed.setThumbnail(logo.url);
  }

  if (notes.length) {
    embed.addFields({ name: 'Résultat', value: notes.join('\n').slice(0, 1024) });
  }

  return { embeds: [embed], files: logo.files };
};

module.exports = { createGuildProfileMessage };
