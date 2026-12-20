const { logMessageUpdate } = require('../services/serverLogService');

module.exports = {
  name: 'messageUpdate',
  async execute(oldMessage, newMessage) {
    logMessageUpdate(oldMessage, newMessage);
  },
};
