const logger = require('../utils/logger');
const { startSiteStatusMonitor } = require('../services/siteStatus');
const { startStatusHeartbeat } = require('../services/statusHeartbeat');
const { startSocialWatcher } = require('../services/socialWatcher');
const { startCounterService } = require('../services/counterService');
const { sweepTemporaryChannels } = require('../services/tempVoiceService');
const { startYoutubeWatcher } = require('../services/youtubeWatcher');
const { syncAllGuildCommands } = require('../services/commandSync');
const { catchUpMemberRoles } = require('../services/memberRoleService');
const { startOwnerAlerts } = require('../services/ownerAlerts');
const { startPortfolioOfMonth } = require('../services/portfolioOfMonthService');

module.exports = {
  name: 'clientReady',
  once: true,
  async execute(client) {
    logger.info('Bot connected to Discord', {
      tag: client.user.tag,
      guilds: client.guilds.cache.size,
    });

    startOwnerAlerts(client);

    if (!require('../config').botOwnerIds.length) {
      logger.warn('BOT_OWNER_IDS is empty. Slash commands and autocomplete are disabled.');
    }

    try {
      startStatusHeartbeat(client);
    } catch (error) {
      logger.error('Failed to start status heartbeat', { error: error.message });
    }

    await syncAllGuildCommands(client).catch((error) => {
      logger.error('Failed to register slash commands on servers', { error: error.message });
    });

    await startSiteStatusMonitor(client).catch((error) => {
      logger.error('Failed to start site status monitor', { error: error.message });
    });

    await startSocialWatcher(client).catch((error) => {
      logger.error('Failed to start social watcher', { error: error.message });
    });

    try {
      startYoutubeWatcher(client);
    } catch (error) {
      logger.error('Failed to start YouTube watcher', { error: error.message });
    }

    try {
      startCounterService(client);
    } catch (error) {
      logger.error('Failed to start counter service', { error: error.message });
    }

    await sweepTemporaryChannels(client).catch((error) => {
      logger.error('Failed to clean temporary voice channels', { error: error.message });
    });

    startPortfolioOfMonth(client);
    await catchUpMemberRoles(client);
  },
};
