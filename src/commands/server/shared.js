const { MessageFlags, PermissionFlagsBits } = require('discord.js');
const config = require('../../config');
const logger = require('../../utils/logger');
const { canUseServerBuilder } = require('../../utils/permissions');
const { formatFailureMessage } = require('../../utils/templateDiagnostics');
const { createProgressEmbed } = require('../../embeds/serverSetupEmbeds');

const CONFIRM_TIMEOUT_MS = 120000;
const PROGRESS_THROTTLE_MS = 1500;

const ephemeral = { flags: MessageFlags.Ephemeral };

const canManageServer = (member) => Boolean(member?.permissions?.has(PermissionFlagsBits.ManageGuild));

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

const checkBuilderAccess = async (interaction, action) => {
  if (!config.discordTemplateExecutionEnabled) {
    await interaction.reply({
      content: 'La création en direct est désactivée. Mets `DISCORD_TEMPLATE_EXECUTION_ENABLED=true` dans le .env pour l\'activer.',
      ...ephemeral,
    });
    return false;
  }

  if (!require('../../utils/permissions').isBotOwner(interaction.user?.id) && !canManageServer(interaction.member)) {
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

// Off by default (LIVE_FEATURES=true in the .env to change it): the server
// is delivered as a structure that works without the bot.
const readLiveFeatures = (interaction) => {
  const value = interaction.options.getBoolean('fonctions');
  return value === null ? config.liveFeaturesByDefault : value;
};

module.exports = { CONFIRM_TIMEOUT_MS, ephemeral, createProgressReporter, checkBuilderAccess, listNames, readLiveFeatures, replyPreparationFailure };
