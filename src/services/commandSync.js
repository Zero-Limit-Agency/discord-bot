const config = require('../config');
const logger = require('../utils/logger');
const { buildGuildCommandSet } = require('./commandRegistry');

/*
 * Keeps slash commands available on every server the bot is in, without
 * running `npm run register-commands` by hand: server commands appear
 * instantly (global ones can take up to an hour).
 *
 * Skipped when global commands are already registered, to avoid showing
 * every command twice. Disable with AUTO_REGISTER_COMMANDS=false.
 */

const getCommandModules = (client) => Array.from(client.commands?.values?.() || []);

const syncGuildCommands = async (client, guild) => {
  const isHome = Boolean(config.guildId) && guild.id === config.guildId;
  const commands = buildGuildCommandSet(getCommandModules(client), { isHome });

  try {
    await guild.commands.set(commands);
    logger.info('Slash commands registered on server', { guildId: guild.id, guild: guild.name, count: commands.length });
    return { ok: true, count: commands.length };
  } catch (error) {
    logger.error('Slash commands could not be registered on server', { guildId: guild.id, error: error.message });
    return { ok: false, error: error.message };
  }
};

const hasGlobalCommands = async (client) => {
  try {
    const globalCommands = await client.application.commands.fetch();
    return globalCommands.size > 0;
  } catch (error) {
    logger.warn('Global commands could not be checked', { error: error.message });
    return false;
  }
};

const shouldSync = async (client) => {
  if (!config.autoRegisterCommands) {
    return false;
  }

  if (await hasGlobalCommands(client)) {
    logger.info('Global slash commands found: automatic server registration skipped');
    return false;
  }

  return true;
};

const syncAllGuildCommands = async (client) => {
  if (!await shouldSync(client)) {
    return [];
  }

  const results = [];

  for (const guild of client.guilds.cache.values()) {
    results.push({ guildId: guild.id, ...await syncGuildCommands(client, guild) });
  }

  return results;
};

module.exports = {
  shouldSync,
  syncAllGuildCommands,
  syncGuildCommands,
};
