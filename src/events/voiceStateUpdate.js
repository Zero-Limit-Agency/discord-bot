const logger = require('../utils/logger');
const { requestCounterRefresh } = require('../services/counterService');
const { logVoiceState } = require('../services/serverLogService');
const { handleVoiceStateUpdate } = require('../services/tempVoiceService');

module.exports = {
  name: 'voiceStateUpdate',
  async execute(oldState, newState) {
    logVoiceState(oldState, newState);

    try {
      await handleVoiceStateUpdate(oldState, newState);
    } catch (error) {
      logger.error('Voice state handling failed', { error: error.message });
    }

    if (Boolean(oldState.channelId) !== Boolean(newState.channelId)) {
      requestCounterRefresh(newState.guild || oldState.guild);
    }
  },
};
