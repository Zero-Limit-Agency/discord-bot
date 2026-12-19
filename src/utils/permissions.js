const { PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const { getGuildBinding } = require('../services/guildSetupStore');
const { isHomeGuild } = require('./homeGuild');

/**
 * Staff = Administrator, or a role listed in STAFF_ROLE_IDS, or a staff role
 * created by the server builder for this guild.
 */
const getStaffRoleIds = (guildId) => {
  const storedRoleIds = guildId ? getGuildBinding(guildId, 'staffRoleIds') || [] : [];
  // STAFF_ROLE_IDS from the .env only describe the home server's roles.
  const envRoleIds = isHomeGuild(guildId) ? config.staffRoleIds : [];
  return Array.from(new Set([...envRoleIds, ...storedRoleIds]));
};

/**
 * Bot owners (BOT_OWNER_IDS) run the server builder for clients. Without
 * the variable, anyone allowed by Discord permissions can use it.
 */
const isBotOwner = (userId) => config.botOwnerIds.includes(String(userId || ''));
const builderRestrictedToOwners = () => config.botOwnerIds.length > 0;
const canUseServerBuilder = (userId) => !builderRestrictedToOwners() || isBotOwner(userId);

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
  canUseServerBuilder,
  getStaffRoleIds,
  isBotOwner,
  isStaffMember,
};
