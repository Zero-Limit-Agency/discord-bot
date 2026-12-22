const fs = require('node:fs');
const path = require('node:path');
const { MessageFlags } = require('discord.js');
const logger = require('../utils/logger');
const { findComponentHandler } = require('../components');
const { isHomeGuild } = require('../utils/homeGuild');

const { isBotOwner } = require('../utils/permissions');
const { logCommand } = require('../services/serverLogService');

const globalCrashDebugDirectoryPath = path.join(process.cwd(), 'debug', 'global-command-crashes');

const ensureGlobalCrashDebugDirectory = () => {
  fs.mkdirSync(globalCrashDebugDirectoryPath, { recursive: true });
};

const safeString = (value, fallback = 'N/A') => {
  if (typeof value === 'string' && value.trim()) {
    return value;
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  return fallback;
};

const writeGlobalCommandCrashFile = (interaction, error) => {
  if (process.env.NODE_ENV === 'production') {
    return null;
  }

  ensureGlobalCrashDebugDirectory();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(globalCrashDebugDirectoryPath, `global-command-crash-${timestamp}.txt`);
  const content = [
    `command: ${safeString(interaction?.commandName, 'unknown')}`,
    `userId: ${safeString(interaction?.user?.id, 'unknown')}`,
    `deferred: ${interaction?.deferred ? 'true' : 'false'}`,
    `replied: ${interaction?.replied ? 'true' : 'false'}`,
    `name: ${safeString(error?.name, 'UnknownError')}`,
    `message: ${safeString(error?.message, 'No error message')}`,
    `cause: ${safeString(error?.cause?.message || error?.cause, 'None')}`,
    '',
    '[STACK]',
    safeString(error?.stack, 'No stack available.'),
  ].join('\n');

  fs.writeFileSync(filePath, `${content}\n`, 'utf8');
  return filePath;
};

module.exports = {
  name: 'interactionCreate',
  async execute(interaction) {
    if (interaction.isAutocomplete()) {
      const autocompleteCommand = interaction.client.commands.get(interaction.commandName);

      if (typeof autocompleteCommand?.autocomplete !== 'function') {
        return;
      }

      if (!isBotOwner(interaction.user?.id)) {
        await interaction.respond([]).catch(() => null);
        return;
      }

      try {
        if (!interaction.guildId) return interaction.respond([]);
        await require('../services/draftTemplateStore').inGuild(interaction.guildId, () => autocompleteCommand.autocomplete(interaction));
      } catch (error) {
        logger.warn('Autocomplete failed', { command: interaction.commandName, error: error.message });
        await interaction.respond([]).catch(() => null);
      }

      return;
    }

    if ((interaction.isMessageComponent?.() || interaction.isModalSubmit?.()) && interaction.customId?.startsWith('zl:')) {
      return require('../components/controlPanel').handle(interaction);
    }

    if (interaction.isMessageComponent?.()) {
      const handler = findComponentHandler(interaction);

      if (!handler) {
        return;
      }

      try {
        await handler(interaction);
      } catch (error) {
        logger.error('Component interaction failed', { guildId: interaction.guildId, customId: interaction.customId, error: error.message });
        const payload = { content: 'Cette action a échoué, réessaie dans un instant.', flags: MessageFlags.Ephemeral };
        await (interaction.deferred || interaction.replied ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => null);
      }

      return;
    }

    if (!interaction.isChatInputCommand()) {
      return;
    }


    const command = interaction.client.commands.get(interaction.commandName);

    if (!command) {
      logger.warn('Received unknown command interaction', { command: interaction.commandName });
      return;
    }

    // With BOT_OWNER_IDS, every command belongs to the bot owners only, on
    // every server (even the owner of a client server after the transfer).
    // Member buttons and menus (tickets, roles) are components, not commands.
    if (!isBotOwner(interaction.user?.id)) {
      await interaction.reply({
        content: 'Les commandes de ce bot sont réservées à son propriétaire.',
        flags: MessageFlags.Ephemeral,
      }).catch(() => null);
      logger.warn('Command refused: not a bot owner', {
        command: interaction.commandName,
        guildId: interaction.guildId,
        userId: interaction.user?.id,
      });
      return;
    }

    logCommand(interaction);
    // Commands are registered for servers only; this guards older registrations.
    if (!interaction.guildId) {
      await interaction.reply({
        content: 'Les commandes de ce bot s\'utilisent uniquement sur un serveur.',
        flags: MessageFlags.Ephemeral,
      }).catch(() => null);
      return;
    }

    if (command.homeOnly && !isHomeGuild(interaction.guildId)) {
      await interaction.reply({
        content: 'Cette commande n\'est pas disponible sur ce serveur.',
        flags: MessageFlags.Ephemeral,
      }).catch(() => null);
      logger.warn('Home-only command refused outside the home server', {
        command: interaction.commandName,
        guildId: interaction.guildId,
      });
      return;
    }

    try {
      const store = require('../services/store');
      await store.log(interaction.guildId, interaction.user.id, interaction.commandName);
      await store.as(interaction.user.id, () => require('../services/draftTemplateStore').inGuild(interaction.guildId,
        () => require('../services/ai/aiClient').withBudget(() => command.execute(interaction))));
      await store.flush(interaction.guildId);
      logger.info('Slash command executed', {
        command: interaction.commandName,
        userId: interaction.user.id,
      });
    } catch (error) {
      const crashFilePath = writeGlobalCommandCrashFile(interaction, error);

      logger.error('Global command crash', {
        command: interaction.commandName,
        error: safeString(error?.message, 'No error message'),
        name: safeString(error?.name, 'UnknownError'),
        cause: safeString(error?.cause?.message || error?.cause, 'None'),
        deferred: interaction.deferred ? 'true' : 'false',
        replied: interaction.replied ? 'true' : 'false',
        stack: safeString(error?.stack, 'No stack available.'),
        crashFilePath,
      });

      const payload = {
        content: error?.code === 'STORE_PENDING'
          ? `⏳ ${error.message}`
          : `La commande /${safeString(interaction.commandName, 'inconnue')} a planté : ${safeString(error?.message, 'erreur inconnue.')}`.slice(0, 1900),
        flags: MessageFlags.Ephemeral,
      };

      try {
        if (interaction.deferred || interaction.replied) {
          await interaction.followUp(payload);
          return;
        }

        await interaction.reply(payload);
      } catch (responseError) {
        logger.error('Failed to send Discord response', {
          command: interaction.commandName,
          error: safeString(responseError?.message, 'No error message'),
          name: safeString(responseError?.name, 'UnknownError'),
          stack: safeString(responseError?.stack, 'No stack available.'),
          deferred: interaction.deferred ? 'true' : 'false',
          replied: interaction.replied ? 'true' : 'false',
        });
      }
    }
  },
};
