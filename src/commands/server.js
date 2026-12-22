const { listNamingStyles } = require('../services/templateLayout');
const { listColorThemes } = require('../services/colorThemes');
const { PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const { isStaffMember } = require('../utils/permissions');
const { listTemplates, loadTemplate } = require('../services/discordTemplateService');
const { readGuildSetup } = require('../services/guildSetupStore');
const { prepareServerSetup, summarizePlan } = require('../services/serverSetupService');
const { createGuildSetupStatusEmbed, createServerPreviewEmbed, createTemplateCatalogEmbed } = require('../embeds/serverSetupEmbeds');
const { ephemeral, readLiveFeatures, replyPreparationFailure } = require('./server/shared');
const { handleSetup } = require('./server/setup');
const { handleModify } = require('./server/modify');
const { handleMaintenance } = require('./server/maintenance');
const { handleWipe } = require('./server/wipe');
const { handleForget } = require('./server/forget');

const templateOption = (option) => option
  .setName('template')
  .setDescription('Modèle à utiliser (ex : esport-team).')
  .setRequired(true)
  .setAutocomplete(true);

const describeTemplate = (entry) => {
  const loaded = loadTemplate(entry.slug);

  if (!loaded.ok) {
    return { ...entry, summary: '⚠️ Modèle invalide' };
  }

  const { template } = loaded;
  return {
    ...entry,
    summary: `${template.name} — ${template.roles.length} rôles · ${template.categories.length} catégories · ${template.channels.length} salons`,
  };
};

const handleTemplates = async (interaction) => {
  const entries = listTemplates().map(describeTemplate);
  await interaction.reply({ embeds: [createTemplateCatalogEmbed(entries)], ...ephemeral });
};

const handleStatus = async (interaction) => {
  await interaction.reply({ embeds: [createGuildSetupStatusEmbed(readGuildSetup(interaction.guildId))], ...ephemeral });
};

const handlePreview = async (interaction) => {
  await interaction.deferReply(ephemeral);
  const templateSlug = interaction.options.getString('template', true);
  const style = interaction.options.getString('style');
  const theme = interaction.options.getString('couleur');
  const liveFeatures = readLiveFeatures(interaction);
  const prepared = await prepareServerSetup({ guild: interaction.guild, templateSlug, style, theme, liveFeatures });

  if (!prepared.ok && !prepared.planResult) {
    await replyPreparationFailure(interaction, prepared);
    return;
  }

  const planResult = prepared.planResult;
  const embed = createServerPreviewEmbed({
    planResult,
    summary: prepared.summary || summarizePlan(planResult),
    warnings: prepared.ok ? prepared.warnings : [...(prepared.warnings || []), ...prepared.errors.map((error) => `⛔ ${error}`)],
  });

  await interaction.editReply({ embeds: [embed] });
};

const styleOption = (option) => option
  .setName('style')
  .setDescription('Style des noms (sinon celui du modèle).')
  .setRequired(false)
  .addChoices(...listNamingStyles().map((style) => ({ name: style.label.slice(0, 100), value: style.value })));

const themeOption = (option) => option
  .setName('couleur')
  .setDescription('Couleur du serveur : rôles et messages du bot (sinon celle du modèle).')
  .setRequired(false)
  .addChoices(...listColorThemes().map((theme) => ({ name: theme.label, value: theme.value })));

const featuresOption = (option) => option
  .setName('fonctions')
  .setDescription('Tickets, rôles, vocaux temporaires, compteurs : le bot doit rester en ligne (non = structure seule).')
  .setRequired(false);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('server')
    .setDescription('Construire un serveur Discord complet à partir d\'un modèle.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((subcommand) => subcommand
      .setName('templates')
      .setDescription('Lister les modèles disponibles.'))
    .addSubcommand((subcommand) => subcommand
      .setName('preview')
      .setDescription('Prévisualiser un modèle et vérifier qu\'il peut être appliqué ici.')
      .addStringOption(templateOption)
      .addStringOption(styleOption)
      .addStringOption(themeOption)
      .addBooleanOption(featuresOption))
    .addSubcommand((subcommand) => subcommand
      .setName('setup')
      .setDescription('Créer rôles, catégories, salons, messages et réglages à partir d\'un modèle.')
      .addStringOption(templateOption)
      .addStringOption(styleOption)
      .addStringOption(themeOption)
      .addBooleanOption(featuresOption)
      .addBooleanOption((option) => option
        .setName('confirmer').setDescription('Confirmer le nettoyage en maintenance.'))
      .addBooleanOption((option) => option.setName('reset')
        .setDescription('Supprimer d\'abord les salons par défaut (serveur neuf uniquement).')
        .setRequired(false))
      .addBooleanOption((option) => option
        .setName('rollback')
        .setDescription('Tout annuler si une création échoue (par défaut : oui).')
        .setRequired(false)))
    .addSubcommand((subcommand) => subcommand
      .setName('modifier')
      .setDescription('Modifier le serveur déjà construit : aperçu des changements, puis confirmation.')
      .addStringOption((option) => option
        .setName('demande')
        .setDescription('Ce qu\'il faut changer, en clair (ex : ajoute un pôle Valorant). Utilise l\'IA.')
        .setRequired(false)
        .setMaxLength(1000))
      .addStringOption((option) => option
        .setName('template')
        .setDescription('Passer à un autre modèle (sinon celui du serveur).')
        .setRequired(false)
        .setAutocomplete(true))
      .addStringOption(styleOption)
      .addStringOption(themeOption)
      .addBooleanOption((option) => option
        .setName('confirmer').setDescription('Autoriser la modification en maintenance ou sur un serveur adopté.'))
      .addBooleanOption((option) => option.setName('supprimer')
        .setDescription('Supprimer aussi ce qui n\'est plus dans le modèle (par défaut : non).')
        .setRequired(false)))
    .addSubcommand((subcommand) => subcommand
      .setName('maintenance')
      .setDescription('Masquer tous les salons aux membres pendant un rebuild, puis tout rétablir.')
      .addStringOption((option) => option
        .setName('etat')
        .setDescription('Activer ou désactiver la maintenance.')
        .setRequired(true)
        .addChoices({ name: 'Activer', value: 'on' }, { name: 'Désactiver', value: 'off' }))
      .addBooleanOption(o => o.setName('restaurer').setDescription('Rétablir les permissions et l’accueil à la sortie (oui par défaut).'))
      .addBooleanOption(o => o.setName('confirmer').setDescription('Confirmer la sortie sans restauration.'))
      .addStringOption((option) => option
        .setName('message')
        .setDescription('Texte affiché dans le salon maintenance (sinon un message par défaut).')
        .setRequired(false)
        .setMaxLength(1000)))
    .addSubcommand((subcommand) => subcommand
      .setName('effacer')
      .setDescription('Supprimer TOUS les salons (et les rôles) du serveur. Définitif.')
      .addStringOption((option) => option
        .setName('confirmation')
        .setDescription('Tape exactement le nom du serveur pour confirmer.')
        .setRequired(true)
        .setMaxLength(100))
      .addBooleanOption((option) => option
        .setName('roles')
        .setDescription('Supprimer aussi les rôles (par défaut : oui).')
        .setRequired(false)))
    .addSubcommand((subcommand) => subcommand
      .setName('oublier')
      .setDescription('Supprimer toutes les données que le bot garde sur un serveur (Discord ne change pas).')
      .addStringOption((option) => option
        .setName('serveur')
        .setDescription('ID d\'un autre serveur, même si le bot l\'a quitté (sinon : ce serveur).')
        .setRequired(false)
        .setMaxLength(25)))
    .addSubcommand((subcommand) => subcommand
      .setName('status')
      .setDescription('Voir ce que le bot a construit et branché sur ce serveur.')),
  async autocomplete(interaction) {
    const focused = String(interaction.options.getFocused() || '').toLowerCase();
    const choices = listTemplates()
      .filter((entry) => entry.slug.includes(focused))
      .slice(0, 25)
      .map((entry) => ({
        name: entry.source === 'draft' ? `${entry.slug} (brouillon)` : entry.slug,
        value: entry.slug,
      }));

    await interaction.respond(choices);
  },
  async execute(interaction) {
    if (!interaction.inGuild()) {
      await interaction.reply({ content: 'Cette commande s\'utilise dans un serveur.', ...ephemeral });
      return;
    }

    if (!require('../utils/permissions').isBotOwner(interaction.user?.id) && !isStaffMember(interaction.member)) {
      await interaction.reply({ content: 'Commande réservée au propriétaire.', ...ephemeral });
      return;
    }

    const subcommand = interaction.options.getSubcommand();

    switch (subcommand) {
      case 'templates':
        await handleTemplates(interaction);
        return;
      case 'preview':
        await handlePreview(interaction);
        return;
      case 'setup':
        await handleSetup(interaction);
        return;
      case 'modifier':
        await handleModify(interaction);
        return;
      case 'maintenance':
        await handleMaintenance(interaction);
        return;
      case 'effacer':
        await handleWipe(interaction);
        return;
      case 'oublier':
        await handleForget(interaction);
        return;
      case 'status':
        await handleStatus(interaction);
        return;
      default:
        await interaction.reply({ content: 'Sous-commande inconnue.', ...ephemeral });
    }
  },
};
