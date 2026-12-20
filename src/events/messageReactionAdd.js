const { handleRulesReaction } = require('../services/memberRoleService');

module.exports = {
  name: 'messageReactionAdd',
  async execute(reaction, user) {
    await handleRulesReaction(reaction, user);
  },
};
