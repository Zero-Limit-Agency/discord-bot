const { logAuditEntry } = require('../services/serverLogService');

module.exports = {
  name: 'guildAuditLogEntryCreate',
  async execute(entry, guild) {
    logAuditEntry(entry, guild);
  },
};
