const {
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const logger = require('../utils/logger');
const {
  deleteGuildProfile,
  formatColor,
  isHttpUrl,
  parseColor,
  readGuildProfile,
  updateGuildProfile,
} = require('../services/guildProfileStore');
const { resolveGuildBranding } = require('../services/guildBranding');
const { MAX_NAME_LENGTH, updateBotIdentity, validateImageAttachment } = require('../services/botIdentityService');
const { getThemeColor, listColorThemes, normalizeThemeName } = require('../services/colorThemes');
const { readGuildSetup } = require('../services/guildSetupStore');
const { refreshFeaturePanels } = require('../services/featurePanels');
const { recolorBotEmbeds, recolorBuiltRoles, themeColorMapper } = require('../services/roleRecolorService');
const { createGuildProfileMessage } = require('../embeds/guildProfileEmbed');
const { runSiteStatusCheck } = require('../services/siteStatus');
const { refreshGuildCounters } = require('../services/counterService');
const { LANGUAGES, listLanguages, normalizeLanguage } = require('../i18n');
const { EXPIRING_LINK_ERROR, isExpiringLink, removeGuildImage, saveGuildImage } = require('../services/guildImageStore');

/*
 * /config: what members of THIS server see in the bot's messages.
 * Every change re-renders the panels already posted so the server stays
 * coherent. Requires "Manage server".
 */

const ephemeral = { flags: MessageFlags.Ephemeral };

const canConfigure = (member) => Boolean(member?.permissions?.has(PermissionFlagsBits.ManageGuild));

/**
 * Re-renders panels (and, after a color change, the bot's older embeds).
 */
const refreshServerContent = async (guild, notes, colorMapper = null) => {
  const setup = readGuildSetup(guild.id);

  if (!setup) {
    return;
  }

  const panels = await refreshFeaturePanels(guild, setup.features).catch((error) => ({
    updated: 0,
    warnings: [error.message],
  }));

  if (panels.updated) {
    notes.push(`🔄 ${panels.updated} panneau(x) mis à jour.`);
  }

  panels.warnings.slice(0, 3).forEach((warning) => notes.push(`⚠️ ${warning}`));

  if (colorMapper) {
    const embeds = await recolorBotEmbeds(guild, setup, colorMapper).catch(() => ({ messages: 0, failed: 1 }));

    if (embeds.messages) {
      notes.push(`🎨 ${embeds.messages} message(s) du bot recoloré(s).`);
    }
  }
};

const handleColor = async (interaction, notes) => {
  const value = interaction.options.getString('valeur', true);
  const themeName = normalizeThemeName(value);
  const color = themeName ? getThemeColor(themeName) : parseColor(value);

  if (color === null) {
    return 'Couleur invalide. Choisis un thème proposé ou écris un code comme `#0461EA`.';
  }

  const guild = interaction.guild;
  const previousColor = resolveGuildBranding(guild).color;
  const setup = readGuildSetup(guild.id);
  const recolorRoles = interaction.options.getBoolean('roles') !== false;

  updateGuildProfile(guild.id, (draft) => ({ ...draft, branding: { ...draft.branding, color } }), interaction.user.id);
  notes.push(`🎨 Couleur des messages : ${formatColor(color)}.`);

  let colorMapper = (current) => (current === previousColor ? color : null);

  // A theme switch moves every shade (roles and embeds) together; a plain
  // color only replaces the previous main color.
  if (themeName && setup && recolorRoles) {
    colorMapper = themeColorMapper(setup.theme, themeName);
    const roles = await recolorBuiltRoles(guild, setup, themeName, {
      reason: `Color theme changed by ${interaction.user.tag}`,
    });
    notes.push(`🎭 ${roles.recolored} rôle(s) recoloré(s)${roles.failed ? `, ${roles.failed} en échec` : ''}.`);
  }

  await refreshServerContent(guild, notes, colorMapper);
  return null;
};

const handleText = async (interaction, notes, field) => {
  const value = interaction.options.getString('texte', true).trim();
  const labels = { name: 'Nom affiché', footer: 'Pied de message' };

  updateGuildProfile(interaction.guild.id, (draft) => ({
    ...draft,
    branding: { ...draft.branding, [field]: value },
  }), interaction.user.id);
  notes.push(`✏️ ${labels[field]} : ${value}.`);
  await refreshServerContent(interaction.guild, notes);
  return null;
};

const handleLogo = async (interaction, notes) => {
  const url = interaction.options.getString('lien');

  if (url && !isHttpUrl(url)) {
    return 'Le lien du logo doit commencer par `https://`.';
  }

  if (isExpiringLink(url)) return EXPIRING_LINK_ERROR;

  removeGuildImage('logos', interaction.guild.id);

  updateGuildProfile(interaction.guild.id, (draft) => {
    const branding = { ...draft.branding };
    delete branding.logoFile;

    if (url) {
      branding.logoUrl = url;
    } else {
      delete branding.logoUrl;
    }

    return { ...draft, branding };
  }, interaction.user.id);
  notes.push(url ? '🖼️ Logo mis à jour.' : '🖼️ Logo retiré : l\'icône du serveur est utilisée.');
  return null;
};

/**
 * Name, avatar and banner of the bot itself (member list, messages, profile).
 */
const handleBotProfile = async (interaction, notes) => {
  const guild = interaction.guild;
  const name = interaction.options.getString('nom')?.trim();
  const image = interaction.options.getAttachment('icone');
  const banner = interaction.options.getAttachment('banniere');
  const useServerIcon = interaction.options.getBoolean('icone_du_serveur') === true;
  const reset = interaction.options.getBoolean('par_defaut') === true;

  if (reset && (name || image || banner || useServerIcon)) {
    return 'Utilise `par_defaut` seul : il remet le nom, l\'icône et la bannière d\'origine du bot.';
  }

  if (image && useServerIcon) {
    return 'Choisis soit une image, soit l\'icône du serveur.';
  }

  if (!reset && !name && !image && !banner && !useServerIcon) {
    return 'Indique au moins un changement : nom, icone, icone_du_serveur, banniere ou par_defaut.';
  }

  const imageError = (image && validateImageAttachment(image, 'Icône'))
    || (banner && validateImageAttachment(banner, 'Bannière'));

  if (imageError) {
    return imageError;
  }

  const changes = reset ? { name: null, avatar: null, banner: null } : {};

  if (name) changes.name = name;
  if (image) changes.avatar = await require('../utils/download').download(image);
  if (banner) changes.banner = await require('../utils/download').download(banner);

  if (useServerIcon) {
    changes.avatar = guild.iconURL({ extension: 'png', size: 1024 });

    if (!changes.avatar) {
      return 'Ce serveur n\'a pas d\'icône.';
    }
  }

  const result = await updateBotIdentity(guild, { ...changes, reason: `Bot profile changed by ${interaction.user.tag}` });

  if (!result.ok) {
    return result.error;
  }

  if (result.role) {
    notes.push(result.role.ok
      ? `🏷️ Rôle du bot renommé : ${result.role.name}.`
      : `⚠️ Le rôle du bot n'a pas pu être renommé « ${result.role.name} ». Donne au bot un autre rôle placé plus haut avec « Gérer les rôles », ou renomme-le à la main.`);
  }

  if (reset) {
    notes.push('🤖 Le bot a retrouvé son nom, son icône et sa bannière d\'origine sur ce serveur.');
    return null;
  }

  if (name) notes.push(`🤖 Nom du bot sur ce serveur : ${name}.`);
  if (changes.avatar) notes.push('🤖 Icône du bot changée sur ce serveur.');
  if (changes.banner) notes.push('🤖 Bannière du bot changée sur ce serveur.');
  return null;
};

const handleWelcome = async (interaction, notes) => {
  const title = interaction.options.getString('titre');
  const message = interaction.options.getString('message');
  const banner = interaction.options.getString('banniere');
  const image = interaction.options.getAttachment?.('image') || null;
  const style = interaction.options.getString('style');
  const enabled = interaction.options.getBoolean('actif');

  if (banner && banner !== 'aucune' && !isHttpUrl(banner)) {
    return 'Le lien de la bannière doit commencer par `https://` (ou écris `aucune` pour la retirer).';
  }

  if (isExpiringLink(banner)) return EXPIRING_LINK_ERROR;

  if (title === null && message === null && banner === null && !image && style === null && enabled === null) {
    return 'Indique au moins un changement : titre, message, bannière, image, style ou actif.';
  }

  let bannerFile = null;

  if (image) {
    const saved = await saveGuildImage('welcome-banners', interaction.guild.id, image);
    if (saved.error) return saved.error;
    bannerFile = saved.file;
  } else if (banner === 'aucune') {
    removeGuildImage('welcome-banners', interaction.guild.id);
  }

  updateGuildProfile(interaction.guild.id, (draft) => {
    const welcome = { ...draft.welcome };

    if (title !== null) welcome.title = title;
    if (message !== null) welcome.message = message.replace(/\\n/g, '\n');
    if (banner === 'aucune') {
      delete welcome.bannerUrl;
      delete welcome.bannerFile;
    } else if (banner !== null) {
      welcome.bannerUrl = banner;
      delete welcome.bannerFile;
    }
    if (bannerFile) {
      welcome.bannerFile = bannerFile;
      delete welcome.bannerUrl;
    }
    if (style === 'carte') welcome.style = 'carte';
    if (style === 'classique') delete welcome.style;
    if (enabled === true) delete welcome.enabled;
    if (enabled === false) welcome.enabled = false;

    return { ...draft, welcome };
  }, interaction.user.id);
  notes.push('👋 Message de bienvenue mis à jour.');
  return null;
};

const handleSite = async (interaction, notes) => {
  const url = interaction.options.getString('lien');

  if (url && !isHttpUrl(url)) {
    return 'Le lien du site doit commencer par `https://`.';
  }

  updateGuildProfile(interaction.guild.id, (draft) => {
    const next = { ...draft };

    if (url) {
      next.site = { url };
    } else {
      delete next.site;
    }

    return next;
  }, interaction.user.id);

  if (!url) {
    notes.push('🌐 Le site n\'est plus surveillé.');
    return null;
  }

  const statusChannelId = readGuildSetup(interaction.guild.id)?.bindings?.statusChannelId;
  notes.push(`🌐 Site surveillé : ${url}`);
  notes.push(statusChannelId
    ? `Le salon <#${statusChannelId}> affichera en ligne / maintenance / hors ligne.`
    : '⚠️ Ce serveur n\'a pas de salon de statut créé par le bot : rien ne sera affiché.');

  // First check right away, without making the user wait.
  runSiteStatusCheck(interaction.client).catch(() => null);
  return null;
};

const handleLanguage = async (interaction, notes) => {
  const language = normalizeLanguage(interaction.options.getString('valeur', true));

  if (!language) {
    return `Langue inconnue. Choix : ${listLanguages().map((entry) => entry.label).join(', ')}.`;
  }

  updateGuildProfile(interaction.guild.id, (draft) => ({ ...draft, language }), interaction.user.id);
  notes.push(`🌍 Langue des messages du bot : ${LANGUAGES[language].label}.`);
  notes.push('Bienvenue, tickets, menus de rôles, vocaux temporaires et compteurs suivent cette langue. Les textes personnalisés et les noms des salons existants ne changent pas.');
  await refreshServerContent(interaction.guild, notes);
  refreshGuildCounters(interaction.guild).catch(() => null);
  return null;
};

const handleReset = async (interaction, notes) => {
  const removed = deleteGuildProfile(interaction.guild.id);
  for (const kind of ['welcome-banners', 'logos']) removeGuildImage(kind, interaction.guild.id);
  notes.push(removed ? '♻️ Personnalisation supprimée : les valeurs par défaut sont utilisées.' : 'Rien à réinitialiser.');

  if (removed) {
    await refreshServerContent(interaction.guild, notes);
  }

  return null;
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Personnaliser ce que le bot affiche sur ce serveur.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand((subcommand) => subcommand
      .setName('voir')
      .setDescription('Voir la personnalisation actuelle.'))
    .addSubcommand((subcommand) => subcommand
      .setName('couleur')
      .setDescription('Changer la couleur du serveur (messages, panneaux, rôles créés par le bot).')
      .addStringOption((option) => option
        .setName('valeur')
        .setDescription('Un thème (rouge, violet...) ou un code couleur comme #0461EA.')
        .setRequired(true)
        .setAutocomplete(true))
      .addBooleanOption((option) => option
        .setName('roles')
        .setDescription('Recolorer aussi les rôles créés par le bot (thèmes uniquement, oui par défaut).')
        .setRequired(false)))
    .addSubcommand((subcommand) => subcommand
      .setName('nom')
      .setDescription('Nom affiché dans les messages du bot (par défaut : le nom du serveur).')
      .addStringOption((option) => option
        .setName('texte')
        .setDescription('Le nom à afficher.')
        .setRequired(true)
        .setMaxLength(80)))
    .addSubcommand((subcommand) => subcommand
      .setName('pied')
      .setDescription('Texte en bas des messages du bot (par défaut : le nom affiché).')
      .addStringOption((option) => option
        .setName('texte')
        .setDescription('Le texte du pied de message.')
        .setRequired(true)
        .setMaxLength(120)))
    .addSubcommand((subcommand) => subcommand
      .setName('logo')
      .setDescription('Logo affiché dans les messages du bot (vide = icône du serveur).')
      .addStringOption((option) => option
        .setName('lien')
        .setDescription('Lien https de l\'image. Laisse vide pour revenir à l\'icône du serveur.')
        .setRequired(false)))
    .addSubcommand((subcommand) => subcommand
      .setName('profil')
      .setDescription('Nom, icône et bannière du bot lui-même, sur ce serveur uniquement.')
      .addStringOption((option) => option
        .setName('nom')
        .setDescription('Nom du bot dans la liste des membres et sur ses messages.')
        .setRequired(false)
        .setMaxLength(MAX_NAME_LENGTH))
      .addAttachmentOption((option) => option
        .setName('icone')
        .setDescription('Image à utiliser comme icône du bot (PNG, JPG, WEBP ou GIF).')
        .setRequired(false))
      .addBooleanOption((option) => option
        .setName('icone_du_serveur')
        .setDescription('Utiliser l\'icône du serveur comme icône du bot.')
        .setRequired(false))
      .addAttachmentOption((option) => option
        .setName('banniere')
        .setDescription('Image en haut du profil du bot (format large conseillé, ex : 680 x 240).')
        .setRequired(false))
      .addBooleanOption((option) => option
        .setName('par_defaut')
        .setDescription('Remettre le nom, l\'icône et la bannière d\'origine du bot.')
        .setRequired(false)))
    .addSubcommand((subcommand) => subcommand
      .setName('bienvenue')
      .setDescription('Message envoyé quand quelqu\'un rejoint le serveur.')
      .addStringOption((option) => option
        .setName('titre')
        .setDescription('Titre. Variables : {membre} {pseudo} {serveur} {nombre}.')
        .setRequired(false)
        .setMaxLength(256))
      .addStringOption((option) => option
        .setName('message')
        .setDescription('Texte. Variables : {membre} {pseudo} {serveur} {nombre}. \\n pour aller à la ligne.')
        .setRequired(false)
        .setMaxLength(1500))
      .addStringOption((option) => option
        .setName('banniere')
        .setDescription('Lien https d\'une image en bas du message, ou « aucune ».')
        .setRequired(false))
      .addAttachmentOption((option) => option
        .setName('image')
        .setDescription('Ou importe directement l\'image de la bannière (gardée par le bot).')
        .setRequired(false))
      .addStringOption((option) => option
        .setName('style')
        .setDescription('Classique (liens règlement/aide, nombre de membres) ou carte (nom du serveur, avatar, bannière).')
        .setRequired(false)
        .addChoices(
          { name: 'Classique', value: 'classique' },
          { name: 'Carte', value: 'carte' },
        ))
      .addBooleanOption((option) => option
        .setName('actif')
        .setDescription('Activer ou désactiver le message de bienvenue.')
        .setRequired(false)))
    .addSubcommand((subcommand) => subcommand
      .setName('site')
      .setDescription('Site web affiché dans le salon de statut (en ligne / maintenance / hors ligne).')
      .addStringOption((option) => option
        .setName('lien')
        .setDescription('Lien https du site. Laisse vide pour arrêter la surveillance.')
        .setRequired(false)))
    .addSubcommand((subcommand) => subcommand
      .setName('langue')
      .setDescription('Langue des messages vus par les membres (bienvenue, tickets, rôles, vocaux, compteurs).')
      .addStringOption((option) => option
        .setName('valeur')
        .setDescription('La langue du serveur.')
        .setRequired(true)
        .addChoices(...listLanguages().map((entry) => ({ name: entry.label, value: entry.value })))))
    .addSubcommand((subcommand) => subcommand
      .setName('reinitialiser')
      .setDescription('Revenir aux valeurs par défaut (nom et icône du serveur).')),
  async autocomplete(interaction) {
    const focused = String(interaction.options.getFocused() || '').toLowerCase();
    const choices = listColorThemes()
      .filter((theme) => theme.value.includes(focused) || theme.label.toLowerCase().includes(focused))
      .map((theme) => ({ name: `${theme.label} (${theme.color})`, value: theme.value }));

    if (/^#?[0-9a-f]{6}$/i.test(focused)) {
      choices.unshift({ name: `Couleur ${focused.startsWith('#') ? focused : `#${focused}`}`, value: focused });
    }

    await interaction.respond(choices.slice(0, 25));
  },
  async execute(interaction) {
    if (!interaction.inGuild()) {
      await interaction.reply({ content: 'Cette commande s\'utilise dans un serveur.', ...ephemeral });
      return;
    }

    if (!require('../utils/permissions').isBotOwner(interaction.user?.id) && !canConfigure(interaction.member)) {
      await interaction.reply({ content: 'Il faut la permission **Gérer le serveur**.', ...ephemeral });
      return;
    }

    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'voir') {
      await interaction.reply({ ...createGuildProfileMessage(interaction.guild), ...ephemeral });
      return;
    }

    await interaction.deferReply(ephemeral);
    const notes = [];
    const handlers = {
      couleur: () => handleColor(interaction, notes),
      nom: () => handleText(interaction, notes, 'name'),
      pied: () => handleText(interaction, notes, 'footer'),
      logo: () => handleLogo(interaction, notes),
      profil: () => handleBotProfile(interaction, notes),
      bienvenue: () => handleWelcome(interaction, notes),
      site: () => handleSite(interaction, notes),
      langue: () => handleLanguage(interaction, notes),
      reinitialiser: () => handleReset(interaction, notes),
    };

    const error = handlers[subcommand]
      ? await handlers[subcommand]()
      : 'Sous-commande inconnue.';

    if (error) {
      await interaction.editReply({ content: error });
      return;
    }

    logger.info('Server profile changed', {
      guildId: interaction.guildId,
      userId: interaction.user.id,
      change: subcommand,
      customized: Boolean(readGuildProfile(interaction.guildId)),
    });

    await interaction.editReply(createGuildProfileMessage(interaction.guild, { title: 'Personnalisation mise à jour', notes }));
  },
};
