const logger = require('../utils/logger');
const { shouldSync, syncGuildCommands } = require('../services/commandSync');

module.exports = {
  name: 'guildCreate',
  async execute(guild, client) {
    logger.info('Bot added to a server', { guildId: guild.id, guild: guild.name });

    if (await shouldSync(client)) {
      await syncGuildCommands(client, guild);
    }
  },
};
