const { logMessageDelete } = require('../services/serverLogService');

module.exports = {
  name: 'messageDelete',
  async execute(message) {
    logMessageDelete(message);
  },
};
