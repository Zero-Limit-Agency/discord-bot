const fs = require('node:fs');
const path = require('node:path');
const { ApplicationIntegrationType, InteractionContextType } = require('discord.js');

/*
 * Decides which slash commands go where when registering them.
 *
 *   guild mode  -> every command on the home server (instant, for tests)
 *   global mode -> shared commands on every server the bot joins; commands
 *                  marked `homeOnly` (Zero Limit content) stay on the home
 *                  server.
 *
 * Every command is limited to servers: none of them works in DMs.
 */

const loadCommandModules = (commandsPath = path.join(__dirname, '..', 'commands')) => require('./directCommands').expand(fs.readdirSync(commandsPath)
  .filter((file) => file.endsWith('.js'))
  .map((file) => require(path.join(commandsPath, file))));

const toGuildOnlyJson = (command) => {
  // `contexts` replaces the deprecated `dm_permission`; sending both is ambiguous.
  const { dm_permission: _dmPermission, ...json } = command.data.toJSON();
  return {
    ...json,
    contexts: [InteractionContextType.Guild],
    integration_types: [ApplicationIntegrationType.GuildInstall],
  };
};

const buildRegistrationPlan = (commandModules, { global = false, guildId = '' } = {}) => {
  const valid = commandModules.filter((command) => command?.data && typeof command.execute === 'function');

  if (!global) {
    return { global: null, guild: valid.map(toGuildOnlyJson), guildId, skippedHomeOnly: 0 };
  }

  const shared = valid.filter((command) => !command.homeOnly).map(toGuildOnlyJson);
  const homeOnly = valid.filter((command) => command.homeOnly).map(toGuildOnlyJson);

  return {
    global: shared,
    // Without a home server, home-only commands are not registered at all.
    guild: guildId ? homeOnly : null,
    guildId,
    skippedHomeOnly: guildId ? 0 : homeOnly.length,
  };
};

/** Commands for one server: everything on the home server, shared commands elsewhere. */
const buildGuildCommandSet = (commandModules, { isHome = false } = {}) => commandModules
  .filter((command) => command?.data && typeof command.execute === 'function')
  .filter((command) => isHome || !command.homeOnly)
  .map(toGuildOnlyJson);

module.exports = {
  buildGuildCommandSet,
  buildRegistrationPlan,
  loadCommandModules,
};
