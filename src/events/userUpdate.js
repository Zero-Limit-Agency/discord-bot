const { logUserUpdate } = require('../services/serverLogService');

module.exports = {
  name: 'userUpdate',
  async execute(oldUser, newUser, client) {
    logUserUpdate(oldUser, newUser, client);
  },
};
