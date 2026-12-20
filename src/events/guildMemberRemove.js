const { requestCounterRefresh } = require('../services/counterService');
const { logMemberLeave } = require('../services/serverLogService');

module.exports = {
  name: 'guildMemberRemove',
  async execute(member) {
    requestCounterRefresh(member.guild);
    logMemberLeave(member);
  },
};
