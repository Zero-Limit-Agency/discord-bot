const { giveMemberRole, justPassedGate, lostMemberRoleWithGate } = require('../services/memberRoleService');
const { logMemberUpdate } = require('../services/serverLogService');

module.exports = {
  name: 'guildMemberUpdate',
  async execute(oldMember, newMember) {
    logMemberUpdate(oldMember, newMember);

    // Only when the member has just accepted the server rules or picked the
    // first role that opens the server, or lost it by unticking one of them.
    if ((oldMember.pending && !newMember.pending)
      || justPassedGate(oldMember, newMember)
      || lostMemberRoleWithGate(oldMember, newMember)) {
      await giveMemberRole(newMember);
    }
  },
};
