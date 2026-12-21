const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');
const logger = require('../../utils/logger');
const { formatFailureMessage } = require('../../utils/templateDiagnostics');
const { readGuildSetup } = require('../../services/guildSetupStore');
const { hideNewChannels, readMaintenanceState } = require('../../services/maintenanceService');
const { prepareServerSetup, runServerSetup } = require('../../services/serverSetupService');
const { createProgressEmbed, createServerPreviewEmbed, createServerResultEmbed } = require('../../embeds/serverSetupEmbeds');
const { CONFIRM_TIMEOUT_MS, ephemeral, createProgressReporter, checkBuilderAccess, readLiveFeatures, replyPreparationFailure } = require('./shared');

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
      value: `${hidden.hidden} nouveaux salons masqués jusqu'à \`/maintenance etat:Désactiver\`.`,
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

module.exports = { handleSetup };
