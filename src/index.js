const fs = require('node:fs');
const path = require('node:path');
const { Client, Collection, GatewayIntentBits, Partials } = require('discord.js');
const config = require('./config');
const logger = require('./utils/logger');
const { reconcileInterruptedBuildJobs } = require('./services/buildJobService');

const validateStartupConfig = () => {
  if (!config.discordToken) {
    throw new Error('Missing DISCORD_TOKEN in environment variables.');
  }
};

const loadCommands = (client) => {
  const commandsPath = path.join(__dirname, 'commands');
  const commandFiles = fs.readdirSync(commandsPath).filter((file) => file.endsWith('.js'));

  client.commands = new Collection();

  for (const file of commandFiles) {
    const command = require(path.join(commandsPath, file));
    client.commands.set(command.data.name, command);
  }

  logger.info('Commands loaded', { count: client.commands.size });
};

const loadEvents = (client) => {
  const eventsPath = path.join(__dirname, 'events');
  const eventFiles = fs.readdirSync(eventsPath).filter((file) => file.endsWith('.js'));

  for (const file of eventFiles) {
    const event = require(path.join(eventsPath, file));
    const handler = (...args) => event.execute(...args, client);

    if (event.once) {
      client.once(event.name, handler);
      continue;
    }

    client.on(event.name, handler);
  }

  logger.info('Events loaded', { count: eventFiles.length });
};

const createClient = ({ messageContent = true } = {}) => {
  const client = new Client({
    allowedMentions: { parse: [], repliedUser: false },
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildVoiceStates,
      // Server logs: messages and audit log entries.
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildModeration,
      // Reaction that accepts the rules.
      GatewayIntentBits.GuildMessageReactions,
      ...(messageContent ? [GatewayIntentBits.MessageContent] : []),
    ],
    // Without them, events on messages sent before the start go unnoticed.
    partials: [Partials.Message, Partials.Reaction],
  });

  loadCommands(client);
  loadEvents(client);
  return client;
};

const start = async () => {
  validateStartupConfig();
  await require('./services/store').start(true);

  const interruptedJobs = reconcileInterruptedBuildJobs();

  if (interruptedJobs.length) {
    logger.warn('Interrupted build jobs reconciled after restart', {
      count: interruptedJobs.length,
      runIds: interruptedJobs.map((job) => job.runId).join(','),
    });
  }

  process.on('unhandledRejection', (error) => {
    logger.error('Unhandled promise rejection', { error: error?.message, stack: error?.stack });
  });

  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception', { error: error?.message, stack: error?.stack });
  });

  try {
    await createClient().login(config.discordToken);
  } catch (error) {
    if (!/disallowed intents/i.test(error.message)) {
      throw error;
    }

    logger.warn('Message Content intent is off in the Developer Portal: server logs will not show the text of messages.');
    await createClient({ messageContent: false }).login(config.discordToken);
  }
};

start().catch((error) => {
  logger.error('Bot failed to start', { error: error.message });
  process.exitCode = 1;
});
