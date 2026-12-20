const { giveMemberRole, justPassedGate } = require('../services/memberRoleService');
const { logMemberUpdate } = require('../services/serverLogService');

module.exports = {
  name: 'guildMemberUpdate',
  async execute(oldMember, newMember) {
    logMemberUpdate(oldMember, newMember);

    // Only when the member has just accepted the server rules or picked the
    // first role that opens the server.
    if ((oldMember.pending && !newMember.pending) || justPassedGate(oldMember, newMember)) {
      await giveMemberRole(newMember);
    }
  },
};
