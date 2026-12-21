const { REST, Routes } = require('discord.js');
const config = require('./config');
const logger = require('./utils/logger');
const { buildRegistrationPlan, loadCommandModules } = require('./services/commandRegistry');

/*
 * Registers the slash commands.
 *
 *   npm run register-commands                        -> every command on GUILD_ID only
 *                                                       (instant, for tests)
 *   npm run register-commands -- --global            -> shared commands on every server
 *                                                       the bot joins (can take up to an
 *                                                       hour to show); homeOnly commands
 *                                                       (Zero Limit content) stay on GUILD_ID
 *   add --dry-run to print what would be registered, without calling Discord.
 */

const isGlobal = process.argv.includes('--global');
const isDryRun = process.argv.includes('--dry-run');

const validateRequiredConfig = () => {
  const missing = [];

  if (!config.discordToken) missing.push('DISCORD_TOKEN');
  if (!config.clientId) missing.push('CLIENT_ID');
  if (!config.guildId && !isGlobal) missing.push('GUILD_ID');

  if (missing.length) {
    throw new Error(`Missing required environment variables for command registration: ${missing.join(', ')}`);
  }
};

const names = (commands) => (commands || []).map((command) => `/${command.name}`).join(' ') || '-';

const registerCommands = async () => {
  if (!isDryRun) await require('./services/store').start();
  const plan = buildRegistrationPlan(loadCommandModules(), { global: isGlobal, guildId: config.guildId });

  if (isDryRun) {
    logger.info('Command registration dry run', {
      scope: isGlobal ? 'global' : 'guild',
      global: plan.global ? names(plan.global) : 'unchanged',
      guild: plan.guild ? names(plan.guild) : 'unchanged',
      guildId: plan.guildId || 'none',
    });
    return;
  }

  validateRequiredConfig();
  const rest = new REST({ version: '10' }).setToken(config.discordToken);

  if (plan.global) {
    await rest.put(Routes.applicationCommands(config.clientId), { body: plan.global });
    logger.info('Slash commands registered', { scope: 'global', count: plan.global.length });
  }

  if (plan.guild) {
    // In global mode this also removes the guild copy of shared commands,
    // which would otherwise show twice on the home server.
    await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), { body: plan.guild });
    logger.info('Slash commands registered', { scope: 'guild', count: plan.guild.length, guildId: config.guildId });
  }

  if (plan.skippedHomeOnly) {
    logger.warn('Home-only commands skipped because GUILD_ID is missing', { count: plan.skippedHomeOnly });
  }
};

registerCommands().catch((error) => {
  logger.error('Failed to register slash commands', { error: error.message });
  process.exitCode = 1;
});
