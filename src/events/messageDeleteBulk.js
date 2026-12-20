const { logMessageBulkDelete } = require('../services/serverLogService');

module.exports = {
  name: 'messageDeleteBulk',
  async execute(messages, channel) {
    logMessageBulkDelete(messages, channel);
  },
};
