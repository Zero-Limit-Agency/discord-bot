const logger = require('../utils/logger');
const { startSiteStatusMonitor } = require('../services/siteStatus');
const { startSocialWatcher } = require('../services/socialWatcher');
const { startCounterService } = require('../services/counterService');
const { sweepTemporaryChannels } = require('../services/tempVoiceService');

module.exports = {
  name: 'clientReady',
  once: true,
  async execute(client) {
    logger.info('Bot connected to Discord', {
      tag: client.user.tag,
      guilds: client.guilds.cache.size,
    });

    await startSiteStatusMonitor(client).catch((error) => {
      logger.error('Failed to start site status monitor', { error: error.message });
    });

    await startSocialWatcher(client).catch((error) => {
      logger.error('Failed to start social watcher', { error: error.message });
    });

    try {
      startCounterService(client);
    } catch (error) {
      logger.error('Failed to start counter service', { error: error.message });
    }

    await sweepTemporaryChannels(client).catch((error) => {
      logger.error('Failed to clean temporary voice channels', { error: error.message });
    });
  },
};
