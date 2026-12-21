const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, PermissionFlagsBits } = require('discord.js');
const config = require('../../config');
const logger = require('../../utils/logger');
const { deleteGuildSetup } = require('../../services/guildSetupStore');
const { confirmationMatches, executeGuildWipe, planGuildWipe } = require('../../services/guildWipeService');
const { readMaintenanceState } = require('../../services/maintenanceService');
const { CONFIRM_TIMEOUT_MS, ephemeral, checkBuilderAccess, listNames } = require('./shared');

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

  if (!result.failedChannels.length && !result.failedRoles.length) deleteGuildSetup(guild.id);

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

module.exports = { handleWipe };
