const { giveMemberRole } = require('../services/memberRoleService');

module.exports = {
  name: 'guildMemberUpdate',
  async execute(oldMember, newMember) {
    // Only when the member has just accepted the server rules.
    if (oldMember.pending && !newMember.pending) {
      await giveMemberRole(newMember);
    }
  },
};
