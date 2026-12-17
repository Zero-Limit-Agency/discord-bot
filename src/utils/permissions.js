const { PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const { getGuildBinding } = require('../services/guildSetupStore');

/**
 * Staff = Administrator, or a role listed in STAFF_ROLE_IDS, or a staff role
 * created by the server builder for this guild.
 */
const getStaffRoleIds = (guildId) => {
  const storedRoleIds = guildId ? getGuildBinding(guildId, 'staffRoleIds') || [] : [];
  return Array.from(new Set([...config.staffRoleIds, ...storedRoleIds]));
};

const isStaffMember = (member) => {
  if (!member) {
    return false;
  }

  if (member.permissions.has(PermissionFlagsBits.Administrator)) {
    return true;
  }

  const staffRoleIds = getStaffRoleIds(member.guild?.id);

  if (!staffRoleIds.length) {
    return false;
  }

  return member.roles.cache.some((role) => staffRoleIds.includes(role.id));
};

module.exports = {
  getStaffRoleIds,
  isStaffMember,
};
