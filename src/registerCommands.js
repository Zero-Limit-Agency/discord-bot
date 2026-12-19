const fs = require('node:fs');
const path = require('node:path');
const { REST, Routes } = require('discord.js');
const config = require('./config');
const logger = require('./utils/logger');

/*
 * Registers the slash commands.
 *
 *   npm run register-commands              -> every command on GUILD_ID only
 *                                             (instant, for tests)
 *   npm run register-commands -- --global  -> shared commands on every server
 *                                             the bot joins; commands marked
 *                                             homeOnly (Zero Limit content)
 *                                             stay on GUILD_ID
 */

const commandsPath = path.join(__dirname, 'commands');
const commandModules = fs.readdirSync(commandsPath)
  .filter((file) => file.endsWith('.js'))
  .map((file) => require(path.join(commandsPath, file)));

const isGlobal = process.argv.includes('--global');

const validateRequiredConfig = () => {
  const missing = [];

  if (!config.discordToken) missing.push('DISCORD_TOKEN');
  if (!config.clientId) missing.push('CLIENT_ID');
  if (!config.guildId && !isGlobal) missing.push('GUILD_ID');

  if (missing.length) {
    throw new Error(`Missing required environment variables for command registration: ${missing.join(', ')}`);
  }
};

const registerCommands = async () => {
  validateRequiredConfig();

  const rest = new REST({ version: '10' }).setToken(config.discordToken);

  if (!isGlobal) {
    const commands = commandModules.map((command) => command.data.toJSON());
    await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body: commands });
    logger.info('Slash commands registered', { scope: 'guild', count: commands.length, guildId: config.guildId });
    return;
  }

  const shared = commandModules.filter((command) => !command.homeOnly).map((command) => command.data.toJSON());
  const homeOnly = commandModules.filter((command) => command.homeOnly).map((command) => command.data.toJSON());

  await rest.put(Routes.applicationCommands(config.clientId), { body: shared });
  logger.info('Slash commands registered', { scope: 'global', count: shared.length });

  if (config.guildId) {
    // Replaces the guild copy of shared commands, which would show twice.
    await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body: homeOnly });
    logger.info('Home server commands registered', { scope: 'guild', count: homeOnly.length, guildId: config.guildId });
  } else if (homeOnly.length) {
    logger.warn('Home-only commands skipped because GUILD_ID is missing', { count: homeOnly.length });
  }
};

registerCommands().catch((error) => {
  logger.error('Failed to register slash commands', { error: error.message });
  process.exitCode = 1;
});
