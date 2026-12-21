const { listNamingStyles } = require('../services/templateLayout');
const { listColorThemes } = require('../services/colorThemes');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const config = require('../config');
const logger = require('../utils/logger');
const { canUseServerBuilder, isStaffMember } = require('../utils/permissions');
const { formatFailureMessage } = require('../utils/templateDiagnostics');
const { listTemplates, loadTemplate } = require('../services/discordTemplateService');
const { deleteGuildSetup, readGuildSetup } = require('../services/guildSetupStore');
const { confirmationMatches, executeGuildWipe, planGuildWipe } = require('../services/guildWipeService');
const { disableMaintenance, enableMaintenance, hideNewChannels, readMaintenanceState } = require('../services/maintenanceService');
const { prepareServerSetup, runServerSetup, summarizePlan } = require('../services/serverSetupService');
const { applyServerUpdate, prepareServerUpdate } = require('../services/serverUpdateService');
const {
  createGuildSetupStatusEmbed,
  createProgressEmbed,
  createServerPreviewEmbed,
  createServerResultEmbed,
  createServerUpdatePreviewEmbed,
  createServerUpdateResultEmbed,
  createTemplateCatalogEmbed,
} = require('../embeds/serverSetupEmbeds');

const CONFIRM_TIMEOUT_MS = 120000;
const PROGRESS_THROTTLE_MS = 1500;

const templateOption = (option) => option
  .setName('template')
  .setDescription('Modèle à utiliser (ex : esport-team).')
  .setRequired(true)
  .setAutocomplete(true);

const ephemeral = { flags: MessageFlags.Ephemeral };

const canManageServer = (member) => Boolean(member?.permissions?.has(PermissionFlagsBits.ManageGuild));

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

const replyPreparationFailure = async (interaction, prepared) => {
  const titles = {
    template: 'Le modèle est invalide.',
    'dry-run': 'La simulation a échoué.',
    'bot-permissions': 'Le bot n\'a pas les permissions nécessaires.',
    reset: 'Le nettoyage a été refusé par sécurité.',
    preflight: 'Les vérifications avant création ont échoué.',
  };

  await interaction.editReply({
    content: formatFailureMessage(titles[prepared.stage] || 'Préparation impossible.', {
      errors: prepared.errors,
      warnings: prepared.warnings,
    }),
    embeds: [],
    components: [],
  });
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

const createProgressReporter = (target, templateName) => {
  let lastUpdate = 0;
  let pending = null;

  return async (progress) => {
    const now = Date.now();
    const isLast = progress.done >= progress.total;

    if (!isLast && now - lastUpdate < PROGRESS_THROTTLE_MS) {
      pending = progress;
      return;
    }

    lastUpdate = now;
    pending = null;

    try {
      await target.editReply({ embeds: [createProgressEmbed({ templateName, progress })], components: [] });
    } catch (error) {
      logger.warn('Server setup progress update failed', { error: error.message, pending: Boolean(pending) });
    }
  };
};

const handleSetup = async (interaction) => {
  if (!await checkBuilderAccess(interaction, 'construire un serveur')) {
    return;
  }

  await interaction.deferReply(ephemeral);

  const templateSlug = interaction.options.getString('template', true);
  const reset = interaction.options.getBoolean('reset') === true;
  const confirmed = interaction.options.getBoolean('confirmer') === true;
  if (readGuildSetup(interaction.guildId)) return interaction.editReply('Configuration existante protégée. Utilise /server modifier.');
  if (reset && readMaintenanceState(interaction.guildId) && !confirmed) return interaction.editReply('Maintenance active. Confirme le nettoyage avec confirmer:oui.');
  const rollbackOnFailure = interaction.options.getBoolean('rollback') !== false;
  const style = interaction.options.getString('style');
  const theme = interaction.options.getString('couleur');
  const prepared = await prepareServerSetup({
    guild: interaction.guild,
    templateSlug,
    style,
    theme,
    liveFeatures: readLiveFeatures(interaction),
    reset,
    keepChannelIds: [interaction.channelId],
  });

  if (!prepared.ok) {
    await replyPreparationFailure(interaction, prepared);
    return;
  }

  const templateName = prepared.planResult.template.name;
  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('server-setup:confirm')
      .setLabel(reset ? 'Nettoyer et créer' : 'Créer le serveur')
      .setStyle(reset ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('server-setup:cancel')
      .setLabel('Annuler')
      .setStyle(ButtonStyle.Secondary),
  );

  const message = await interaction.editReply({
    embeds: [createServerPreviewEmbed({
      planResult: prepared.planResult,
      summary: prepared.summary,
      warnings: prepared.warnings,
      resetPlan: prepared.resetPlan,
      title: 'CONFIRMER LA CONSTRUCTION',
    })],
    components: [buttons],
  });

  let button;

  try {
    button = await message.awaitMessageComponent({
      componentType: ComponentType.Button,
      filter: (component) => component.user.id === interaction.user.id && ['server-setup:confirm', 'server-setup:cancel'].includes(component.customId),
      time: CONFIRM_TIMEOUT_MS,
    });
  } catch (error) {
    await interaction.editReply({ content: 'Temps écoulé, rien n\'a été créé.', embeds: [], components: [] });
    return;
  }

  if (reset && readMaintenanceState(interaction.guildId) && !confirmed) {
    return button.update({ content: 'Maintenance activée depuis l’aperçu. Relance avec confirmation.', components: [], embeds: [] });
  }
  if (button.customId === 'server-setup:cancel') {
    await button.update({ content: 'Construction annulée, rien n\'a été modifié.', embeds: [], components: [] });
    return;
  }

  await button.update({
    embeds: [createProgressEmbed({ templateName, progress: { done: 0, total: prepared.summary.totalSteps, label: 'Démarrage' } })],
    components: [],
  });

  logger.info('Server setup started', {
    guildId: interaction.guildId,
    userId: interaction.user.id,
    template: templateSlug,
    reset,
    rollback: rollbackOnFailure,
  });

  const result = await runServerSetup({
    guild: interaction.guild,
    prepared,
    rollbackOnFailure,
    userId: interaction.user.id,
    onProgress: createProgressReporter(button, templateName),
  });

  if (!result.ok) {
    await button.editReply({
      content: formatFailureMessage('La construction n\'a pas pu démarrer.', { errors: result.errors, warnings: result.warnings }),
      embeds: [],
    });
    return;
  }

  const resultEmbed = createServerResultEmbed({
    templateName,
    result: { ...result, kept: prepared.resetPlan?.kept || [] },
  });

  if (readMaintenanceState(interaction.guildId)) {
    const hidden = await hideNewChannels(interaction.guild);
    resultEmbed.addFields({
      name: '🔧 Maintenance',
      value: `${hidden.hidden} nouveaux salons masqués jusqu'à \`/server maintenance etat:Désactiver\`.`,
    });
  }

  try {
    await button.editReply({ content: '', embeds: [resultEmbed], components: [] });
  } catch (error) {
    // Interaction tokens expire after 15 minutes: fall back to the channel.
    logger.warn('Server setup result could not be sent through the interaction', { error: error.message });
    await interaction.channel?.send({ content: `<@${interaction.user.id}>`, embeds: [resultEmbed] }).catch(() => null);
  }
};

const checkBuilderAccess = async (interaction, action) => {
  if (!config.discordTemplateExecutionEnabled) {
    await interaction.reply({
      content: 'La création en direct est désactivée. Mets `DISCORD_TEMPLATE_EXECUTION_ENABLED=true` dans le .env pour l\'activer.',
      ...ephemeral,
    });
    return false;
  }

  if (!require('../utils/permissions').isBotOwner(interaction.user?.id) && !canManageServer(interaction.member)) {
    await interaction.reply({ content: `Il faut la permission **Gérer le serveur** pour ${action}.`, ...ephemeral });
    return false;
  }

  if (!canUseServerBuilder(interaction.user.id)) {
    await interaction.reply({ content: 'La construction de serveur est réservée aux propriétaires du bot.', ...ephemeral });
    return false;
  }

  return true;
};

const listNames = (items, max = 8) => {
  const names = items.slice(0, max).map((item) => item.name).join(', ');
  return items.length > max ? `${names}… (+${items.length - max})` : names;
};

const handleWipe = async (interaction) => {
  if (!await checkBuilderAccess(interaction, 'effacer le serveur')) {
    return;
  }

  const { guild } = interaction;
  const typed = interaction.options.getString('confirmation');
  const includeRoles = interaction.options.getBoolean('roles') !== false;

  if (!confirmationMatches(guild, typed)) {
    await interaction.reply({
      content: `Confirmation incorrecte : tape exactement le nom du serveur (**${guild.name}**) dans l'option \`confirmation\`. Rien n'a été supprimé.`,
      ...ephemeral,
    });
    return;
  }

  const me = guild.members.me;
  const missing = [
    ['ManageChannels', 'Gérer les salons'],
    ...(includeRoles ? [['ManageRoles', 'Gérer les rôles']] : []),
  ].filter(([flag]) => !me?.permissions?.has(PermissionFlagsBits[flag])).map(([, label]) => label);

  if (missing.length) {
    await interaction.reply({ content: `Le bot n'a pas les permissions : ${missing.join(', ')}.`, ...ephemeral });
    return;
  }

  const maintenance = readMaintenanceState(guild.id);
  const maintenanceChannel = maintenance?.maintenanceChannelId ? guild.channels.cache.get(maintenance.maintenanceChannelId) : null;
  const plan = planGuildWipe(guild, {
    includeRoles,
    protectedGuildIds: config.protectedGuildIds,
    keepChannelIds: maintenanceChannel ? [maintenanceChannel.id] : [],
  });

  if (!plan.ok) {
    await interaction.reply({ content: plan.errors.join('\n'), ...ephemeral });
    return;
  }

  const lines = [
    `⚠️ **Tout effacer sur ${guild.name} ?** Cette action est **définitive** : l'historique des messages sera perdu. Les membres restent sur le serveur.`,
    '',
    `🗑️ **${plan.channels.length} salons et catégories** seront supprimés.`,
    includeRoles ? `🗑️ **${plan.roles.length} rôles** seront supprimés${plan.roles.length ? ` : ${listNames(plan.roles)}` : ''}.` : '🔒 Les rôles sont conservés.',
  ];

  if (plan.skippedRoles.length) {
    lines.push(`🔒 Rôles conservés (bots, boosts ou au-dessus du bot) : ${listNames(plan.skippedRoles)}.`);
  }

  if (plan.communityChannels.length) {
    lines.push(`🔒 Salons imposés par le mode Communauté, que Discord interdit de supprimer : ${listNames(plan.communityChannels)}.`);
  }

  lines.push('', maintenanceChannel
    ? `🔧 Maintenance active : le salon **#${maintenanceChannel.name}** est conservé. Tu as ${CONFIRM_TIMEOUT_MS / 60000} minutes pour confirmer.`
    : `Un salon **#général** vide sera recréé à la fin. Tu as ${CONFIRM_TIMEOUT_MS / 60000} minutes pour confirmer.`);

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('server-wipe:confirm').setLabel('Tout effacer').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('server-wipe:cancel').setLabel('Annuler').setStyle(ButtonStyle.Secondary),
  );

  const message = await interaction.reply({ content: lines.join('\n'), components: [buttons], ...ephemeral, withResponse: true })
    .then((response) => response.resource?.message || interaction.fetchReply());

  let button;

  try {
    button = await message.awaitMessageComponent({
      componentType: ComponentType.Button,
      filter: (component) => component.user.id === interaction.user.id && ['server-wipe:confirm', 'server-wipe:cancel'].includes(component.customId),
      time: CONFIRM_TIMEOUT_MS,
    });
  } catch (error) {
    await interaction.editReply({ content: 'Temps écoulé, rien n\'a été supprimé.', components: [] }).catch(() => null);
    return;
  }

  if (button.customId === 'server-wipe:cancel') {
    await button.update({ content: 'Effacement annulé, rien n\'a été supprimé.', components: [] });
    return;
  }

  await button.update({
    content: maintenanceChannel
      ? '🗑️ Effacement en cours… Le compte rendu te sera envoyé en message privé.'
      : '🗑️ Effacement en cours… Le compte rendu sera posté dans le nouveau #général.',
    components: [],
  });

  logger.warn('Server wipe started', {
    guildId: guild.id,
    userId: interaction.user.id,
    channels: plan.channels.length,
    roles: plan.roles.length,
  });

  const result = await executeGuildWipe(plan, {
    keepChannelId: interaction.channelId,
    recreateChannel: !maintenanceChannel,
    reason: `Server builder: full wipe by ${interaction.user.tag}`,
  });

  deleteGuildSetup(guild.id);

  const report = [
    `<@${interaction.user.id}> ✅ **Effacement terminé.**`,
    `Salons supprimés : ${result.channelResults.length - result.failedChannels.length}/${result.channelResults.length}`,
    `Rôles supprimés : ${result.roleResults.length - result.failedRoles.length}/${result.roleResults.length}`,
  ];

  if (result.failedChannels.length || result.failedRoles.length) {
    report[0] = `<@${interaction.user.id}> ⚠️ **Effacement terminé avec des erreurs.**`;
    report.push(`Non supprimés : ${listNames([...result.failedChannels, ...result.failedRoles])}.`);
  }

  if (plan.communityChannels.length) {
    report.push('Pour supprimer les salons du mode Communauté, désactive d\'abord la Communauté dans les paramètres du serveur.');
  }

  report.push('Tu peux maintenant lancer `/server setup`.');

  if (result.freshChannel) {
    await result.freshChannel.send({ content: report.join('\n'), allowedMentions: { users: [interaction.user.id] } }).catch(() => null);
    return;
  }

  // In maintenance the report stays private: the maintenance channel is public.
  const sent = await button.editReply({ content: report.join('\n') }).then(() => true).catch(() => false)
    || await interaction.user.send({ content: report.join('\n') }).then(() => true).catch(() => false);

  if (!sent) {
    logger.warn('Server wipe report could not be delivered', { guildId: guild.id });
  }
};

const handleMaintenance = async (interaction) => {
  if (!await checkBuilderAccess(interaction, 'gérer la maintenance')) {
    return;
  }

  const { guild } = interaction;
  const enable = interaction.options.getString('etat') === 'on';
  const me = guild.members.me;

  if (!me?.permissions?.has(PermissionFlagsBits.ManageChannels) || !me?.permissions?.has(PermissionFlagsBits.ManageRoles)) {
    await interaction.reply({ content: 'Le bot a besoin des permissions Gérer les salons et Gérer les rôles.', ...ephemeral });
    return;
  }

  await interaction.deferReply(ephemeral);

  if (!enable) {
    const restore = interaction.options.getBoolean('restaurer') !== false;
    if (!restore && !interaction.options.getBoolean('confirmer')) return interaction.editReply('Ajoute confirmer:oui pour quitter sans restaurer les permissions ni réactiver l’accueil.');
    const result = await disableMaintenance(guild, { restore, userTag: interaction.user.tag });

    if (result.errors) {
      await interaction.editReply({ content: result.errors.join('\n') });
      return;
    }

    const lines = [
      result.ok ? '✅ **Maintenance terminée.**' : '⚠️ **Maintenance terminée avec des erreurs.**',
      ...result.notes,
      `Salons restaurés : ${result.restored}${result.missing ? ` · ${result.missing} supprimés entre-temps (ignorés)` : ''}.`,
    ];

    if (result.failed.length) {
      lines.push(`Non restaurés : ${listNames(result.failed)}. Relance \`/server maintenance etat:off\` pour réessayer.`);
    }

    await interaction.editReply({ content: lines.join('\n') }).catch(() => null);
    return;
  }

  const result = await enableMaintenance(guild, {
    message: interaction.options.getString('message')?.trim() || undefined,
    userTag: interaction.user.tag,
  });

  if (result.errors) {
    await interaction.editReply({ content: result.errors.join('\n') });
    return;
  }

  const lines = [
    result.ok ? '🔧 **Maintenance activée.**' : '⚠️ **Maintenance activée avec des erreurs.**',
    `Salons masqués : ${result.hidden - result.failed.length}/${result.hidden}.`,
    result.maintenanceChannel ? `Salon d'information : <#${result.maintenanceChannel.id}>.` : '',
    require('../services/maintenanceCommunity').notice,
    'Toujours visibles : toi, les rôles au-dessus du bot et le bot.',
  ];

  if (result.community.length) {
    lines.push(`Salons Communauté laissés tels quels : ${listNames(result.community)}.`);
  }

  if (result.adminRoles.length) {
    lines.push(`⚠️ Ces rôles ont la permission Administrateur et voient tout quand même : ${listNames(result.adminRoles)}.`);
  }

  if (result.failed.length) {
    lines.push(`Non masqués : ${listNames(result.failed)}.`);
  }

  lines.push('', 'Tu peux maintenant `/server effacer` puis `/server setup`. Termine avec `/server maintenance etat:off`.');
  await interaction.editReply({ content: lines.filter(Boolean).join('\n') });
};

const handleModify = async (interaction) => {
  if (!await checkBuilderAccess(interaction, 'modifier le serveur')) {
    return;
  }

  await interaction.deferReply(ephemeral);

  const request = interaction.options.getString('demande')?.trim() || null;
  const confirmed = interaction.options.getBoolean('confirmer') === true;
  if (readMaintenanceState(interaction.guildId) && !confirmed) return interaction.editReply('Maintenance active. Utilise confirmer:oui après vérification.');
  const removeOrphans = interaction.options.getBoolean('supprimer') === true;
  const prepared = await prepareServerUpdate({
    confirmed,
    guild: interaction.guild,
    templateSlug: interaction.options.getString('template'),
    style: interaction.options.getString('style'),
    theme: interaction.options.getString('couleur'),
    request,
  });

  if (!prepared.ok) {
    const titles = {
      setup: 'Ce serveur n\'a pas été construit par le bot.',
      ai: 'L\'IA n\'a pas pu préparer la modification.',
      template: 'Le modèle est invalide.',
      plan: 'Le plan de modification est invalide.',
      'bot-permissions': 'Le bot n\'a pas les permissions nécessaires.',
    };
    await interaction.editReply({
      content: formatFailureMessage(titles[prepared.stage] || 'Préparation impossible.', { errors: prepared.errors, warnings: prepared.warnings || [] }),
    });
    return;
  }

  const { update } = prepared;
  const templateName = prepared.planResult.template.name;
  const preview = createServerUpdatePreviewEmbed({
    templateName,
    update,
    removeOrphans,
    notes: prepared.notes,
    warnings: prepared.warnings,
    request,
  });
  const willChange = update.total > 0 || (removeOrphans && update.remove.length > 0);

  if (!willChange) {
    await interaction.editReply({ embeds: [preview] });
    return;
  }

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('server-modify:confirm')
      .setLabel(removeOrphans && update.remove.length ? `Appliquer et supprimer ${update.remove.length}` : 'Appliquer')
      .setStyle(removeOrphans && update.remove.length ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('server-modify:cancel')
      .setLabel('Annuler')
      .setStyle(ButtonStyle.Secondary),
  );

  const message = await interaction.editReply({ embeds: [preview], components: [buttons] });
  let button;

  try {
    button = await message.awaitMessageComponent({
      componentType: ComponentType.Button,
      filter: (component) => component.user.id === interaction.user.id && ['server-modify:confirm', 'server-modify:cancel'].includes(component.customId),
      time: CONFIRM_TIMEOUT_MS,
    });
  } catch (error) {
    await interaction.editReply({ content: 'Temps écoulé, rien n\'a été modifié.', embeds: [], components: [] });
    return;
  }

  if (button.customId === 'server-modify:cancel') {
    await button.update({ content: 'Modification annulée, rien n\'a changé.', embeds: [], components: [] });
    return;
  }

  await button.update({
    embeds: [createProgressEmbed({ templateName, progress: { done: 0, total: update.total, label: 'Démarrage' } })],
    components: [],
  });

  logger.info('Server update started', {
    guildId: interaction.guildId,
    userId: interaction.user.id,
    template: prepared.templateSlug,
    ai: Boolean(request),
    create: update.create.length + update.recreate.length,
    update: update.update.length,
    remove: removeOrphans ? update.remove.length : 0,
  });

  const result = await applyServerUpdate({
    confirmed,
    guild: interaction.guild,
    setup: prepared.setup,
    planResult: prepared.planResult,
    update,
    removeOrphans,
    userId: interaction.user.id,
    templateSlug: prepared.templateSlug,
    customSource: prepared.customSource,
    themeChanged: prepared.themeChanged,
    onProgress: createProgressReporter(button, templateName),
  });

  const resultEmbed = createServerUpdateResultEmbed({ templateName, result });

  try {
    await button.editReply({ content: '', embeds: [resultEmbed], components: [] });
  } catch (error) {
    logger.warn('Server update result could not be sent through the interaction', { error: error.message });
    await interaction.channel?.send({ content: `<@${interaction.user.id}>`, embeds: [resultEmbed] }).catch(() => null);
  }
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

// Off by default (LIVE_FEATURES=true in the .env to change it): the server
// is delivered as a structure that works without the bot.
const readLiveFeatures = (interaction) => {
  const value = interaction.options.getBoolean('fonctions');
  return value === null ? config.liveFeaturesByDefault : value;
};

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
      await interaction.reply({ content: 'You do not have permission to use this command.', ...ephemeral });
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
      case 'status':
        await handleStatus(interaction);
        return;
      default:
        await interaction.reply({ content: 'Sous-commande inconnue.', ...ephemeral });
    }
  },
};
