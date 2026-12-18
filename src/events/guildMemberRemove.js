const { requestCounterRefresh } = require('../services/counterService');

module.exports = {
  name: 'guildMemberRemove',
  async execute(member) {
    requestCounterRefresh(member.guild);
  },
};
