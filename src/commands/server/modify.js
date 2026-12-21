const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');
const logger = require('../../utils/logger');
const { formatFailureMessage } = require('../../utils/templateDiagnostics');
const { readMaintenanceState } = require('../../services/maintenanceService');
const { applyServerUpdate, prepareServerUpdate } = require('../../services/serverUpdateService');
const { createProgressEmbed, createServerUpdatePreviewEmbed, createServerUpdateResultEmbed } = require('../../embeds/serverSetupEmbeds');
const { CONFIRM_TIMEOUT_MS, ephemeral, createProgressReporter, checkBuilderAccess } = require('./shared');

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

module.exports = { handleModify };
