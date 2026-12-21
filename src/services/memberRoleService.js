const logger = require('../utils/logger');
const { getGuildBinding, listGuildSetupIds } = require('./guildSetupStore');

/*
 * Gives the server's "member" role (bindings.memberRoleId of its setup) to
 * every human: on arrival, once the rules screening is passed, and at startup
 * for those who joined while the bot was off. Servers without this binding
 * are left alone.
 *
 * With bindings.rulesReaction ({ channelId, messageId, emoji }), the role is
 * only given to members who click that reaction under the rules. When channels
 * are visible to the member role only, that click opens the server. Clicks made
 * while the bot was off are caught up at startup.
 */

const REASON = 'Automatic member role';

const getRulesReaction = (guildId) => getGuildBinding(guildId, 'rulesReaction');

const giveMemberRole = async (member, { acceptedRules = false } = {}) => {
  const guild = member.guild;
  const roleId = getGuildBinding(guild.id, 'memberRoleId');

  if (!roleId || member.user.bot || member.roles.cache.has(roleId)) {
    return false;
  }

  // Without the reaction, a pending member has not accepted the rules yet:
  // guildMemberUpdate follows.
  if (!acceptedRules && (getRulesReaction(guild.id) || member.pending)) {
    return false;
  }

  const role = guild.roles.cache.get(roleId);

  if (!require('../services/rolePanelService').isSelfAssignable(role)) {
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

const matchesEmoji = (emoji, stored) => {
  const custom = /^<a?:[^:]+:([0-9]+)>$/.exec(stored);
  const normalize = value => String(value).replaceAll('\uFE0F', '');
  return custom ? emoji.id === custom[1] : !emoji.id && normalize(emoji.name) === normalize(stored);
};

const handleRulesReaction = async (reaction, user) => {
  const { message } = reaction;
  const guild = message.guild;
  const rules = guild ? getRulesReaction(guild.id) : null;

  if (!rules || user.bot || message.id !== rules.messageId || !matchesEmoji(reaction.emoji, rules.emoji)) {
    return false;
  }

  const member = await guild.members.fetch(user.id).catch(() => null);
  return member ? giveMemberRole(member, { acceptedRules: true }) : false;
};

const MAX_REACTION_PAGE = 100;

/** IDs of everyone who clicked the reaction, read page by page. */
const fetchRulesReactionUserIds = async (guild, rules) => {
  const channel = guild.channels.cache.get(rules.channelId);
  const message = await channel?.messages.fetch(rules.messageId);
  const reaction = message?.reactions.cache.find((entry) => matchesEmoji(entry.emoji, rules.emoji));
  const userIds = new Set();
  let page = null;

  while (reaction && (!page || page.size === MAX_REACTION_PAGE)) {
    page = await reaction.users.fetch({ limit: MAX_REACTION_PAGE, after: page ? [...page.keys()].pop() : undefined });
    [...page.keys()].forEach((id) => userIds.add(id));
  }

  return userIds;
};

const catchUpMemberRoles = async (client) => {
  for (const guildId of listGuildSetupIds()) {
    const guild = client.guilds.cache.get(guildId);

    if (!guild || !getGuildBinding(guildId, 'memberRoleId')) {
      continue;
    }

    try {
      const members = await guild.members.fetch();
      const rules = getRulesReaction(guildId);
      const accepted = rules ? await fetchRulesReactionUserIds(guild, rules) : new Set();
      let given = 0;

      for (const member of members.values()) {
        if (await giveMemberRole(member, { acceptedRules: accepted.has(member.id) })) {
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
  matchesEmoji,
  catchUpMemberRoles,
  giveMemberRole,
  handleRulesReaction,
};
