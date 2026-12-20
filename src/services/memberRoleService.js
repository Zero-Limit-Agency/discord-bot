const logger = require('../utils/logger');
const { getGuildBinding, listGuildSetupIds } = require('./guildSetupStore');

/*
 * Gives the server's "member" role (bindings.memberRoleId of its setup) to
 * every human: on arrival, once the rules screening is passed, and at startup
 * for those who joined while the bot was off. Servers without this binding
 * are left alone.
 *
 * With bindings.memberGateRoleIds, the role waits until the member owns one of
 * these roles (for example a language picked in a role menu). When channels
 * are visible to the member role only, that choice opens the server. Discord's
 * onboarding can give both roles itself, so it also works with the bot off.
 */

const REASON = 'Automatic member role';

const getGateRoleIds = (guildId) => getGuildBinding(guildId, 'memberGateRoleIds') || [];
const hasGateRole = (member, gate) => gate.some((id) => member.roles.cache.has(id));

/** True when this update gave the member their first gate role. */
const justPassedGate = (oldMember, newMember) => {
  const gate = getGateRoleIds(newMember.guild.id);
  return gate.length > 0 && hasGateRole(newMember, gate) && (oldMember.partial || !hasGateRole(oldMember, gate));
};

/**
 * When onboarding answers give a language and the member role together, taking
 * one language back can remove the member role too. A role removed alone by the
 * staff is not concerned.
 */
const lostMemberRoleWithGate = (oldMember, newMember) => {
  const gate = getGateRoleIds(newMember.guild.id);
  const roleId = getGuildBinding(newMember.guild.id, 'memberRoleId');
  return !oldMember.partial && gate.length > 0
    && oldMember.roles.cache.has(roleId) && !newMember.roles.cache.has(roleId)
    && gate.some((id) => oldMember.roles.cache.has(id) && !newMember.roles.cache.has(id));
};

const giveMemberRole = async (member) => {
  const guild = member.guild;
  const roleId = getGuildBinding(guild.id, 'memberRoleId');

  // A pending member has not accepted the rules yet: guildMemberUpdate follows.
  if (!roleId || member.user.bot || member.pending || member.roles.cache.has(roleId)) {
    return false;
  }

  const gate = getGateRoleIds(guild.id);

  if (gate.length && !hasGateRole(member, gate)) {
    return false;
  }

  const role = guild.roles.cache.get(roleId);

  if (!role?.editable) {
    logger.warn('Member role not found or above the bot', { guildId: guild.id, roleId });
    return false;
  }

  try {
    await member.roles.add(role, REASON);
    logger.info('Member role given', { guildId: guild.id, userId: member.id });
    return true;
  } catch (error) {
    logger.error('Member role could not be given', { guildId: guild.id, userId: member.id, error: error.message });
    return false;
  }
};

const catchUpMemberRoles = async (client) => {
  for (const guildId of listGuildSetupIds()) {
    const guild = client.guilds.cache.get(guildId);

    if (!guild || !getGuildBinding(guildId, 'memberRoleId')) {
      continue;
    }

    try {
      const members = await guild.members.fetch();
      let given = 0;

      for (const member of members.values()) {
        if (await giveMemberRole(member)) {
          given += 1;
        }
      }

      logger.info('Member role catch-up completed', { guildId, given });
    } catch (error) {
      logger.error('Member role catch-up failed', { guildId, error: error.message });
    }
  }
};

module.exports = {
  catchUpMemberRoles,
  giveMemberRole,
  justPassedGate,
  lostMemberRoleWithGate,
};
