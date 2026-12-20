const { ChannelType } = require('discord.js');
const logger = require('../utils/logger');

/*
 * Full server wipe (/server effacer): deletes every channel and, optionally,
 * every role the bot is allowed to delete, then leaves one fresh text
 * channel so the server stays usable.
 *
 * Never deleted: @everyone, roles managed by an integration (bots, boosts),
 * roles at or above the bot's highest role. Discord also refuses to delete
 * the rules and community-updates channels of a Community server: those are
 * reported, not forced.
 */

const AFTER_WIPE_CHANNEL_NAME = 'général';

const normalizeName = (value) => String(value || '').trim().toLowerCase();

const confirmationMatches = (guild, typed) => Boolean(guild?.name) && normalizeName(typed) === normalizeName(guild.name);

const planGuildWipe = (guild, { includeRoles = true, protectedGuildIds = [], keepChannelIds = [] } = {}) => {
  const errors = [];

  if (protectedGuildIds.includes(String(guild.id))) {
    errors.push('Ce serveur est protégé (PROTECTED_GUILD_IDS) : l\'effacement est refusé.');
  }

  const channels = Array.from(guild.channels.cache.values())
    .filter((channel) => channel && !channel.isThread?.());
  const protectedChannelIds = new Set([guild.rulesChannelId, guild.publicUpdatesChannelId].filter(Boolean));
  const kept = new Set(keepChannelIds.filter(Boolean));
  const deletableChannels = channels.filter((channel) => !protectedChannelIds.has(channel.id) && !kept.has(channel.id));
  const keptChannels = channels.filter((channel) => kept.has(channel.id));
  const communityChannels = channels.filter((channel) => protectedChannelIds.has(channel.id));

  const roles = Array.from(guild.roles.cache.values())
    .filter((role) => role && role.id !== guild.roles.everyone?.id);
  const deletableRoles = includeRoles ? roles.filter((role) => !role.managed && role.editable) : [];
  const skippedRoles = includeRoles ? roles.filter((role) => role.managed || !role.editable) : [];

  return {
    ok: errors.length === 0,
    errors,
    guild,
    channels: deletableChannels,
    communityChannels,
    keptChannels,
    roles: deletableRoles,
    skippedRoles,
  };
};

const deleteAll = async (items, reason) => {
  const results = [];

  for (const item of items) {
    try {
      await item.delete(reason);
      results.push({ id: item.id, name: item.name, ok: true });
    } catch (error) {
      results.push({ id: item.id, name: item.name, ok: false, error: error.message });
    }
  }

  return results;
};

const executeGuildWipe = async (plan, { keepChannelId = null, recreateChannel = true, reason = 'Server builder: full wipe' } = {}) => {
  // The channel the command was typed in goes last, so progress can still be shown there.
  const ordered = [
    ...plan.channels.filter((channel) => channel.type !== ChannelType.GuildCategory && channel.id !== keepChannelId),
    ...plan.channels.filter((channel) => channel.type === ChannelType.GuildCategory && channel.id !== keepChannelId),
    ...plan.channels.filter((channel) => channel.id === keepChannelId),
  ];

  const channelResults = await deleteAll(ordered, reason);
  // Highest roles first is not required, but keeps the role list tidy if it stops halfway.
  const roleResults = await deleteAll([...plan.roles].sort((a, b) => (b.position || 0) - (a.position || 0)), reason);

  let freshChannel = null;

  try {
    freshChannel = !recreateChannel ? null : await plan.guild.channels.create({ name: AFTER_WIPE_CHANNEL_NAME, type: ChannelType.GuildText, reason });
  } catch (error) {
    logger.warn('Fresh channel could not be created after wipe', { guildId: plan.guild.id, error: error.message });
  }

  const failedChannels = channelResults.filter((result) => !result.ok);
  const failedRoles = roleResults.filter((result) => !result.ok);

  logger.info('Server wipe completed', {
    guildId: plan.guild.id,
    channelsDeleted: channelResults.length - failedChannels.length,
    rolesDeleted: roleResults.length - failedRoles.length,
    failed: failedChannels.length + failedRoles.length,
  });

  return {
    ok: failedChannels.length === 0 && failedRoles.length === 0,
    channelResults,
    roleResults,
    failedChannels,
    failedRoles,
    freshChannel,
  };
};

module.exports = {
  AFTER_WIPE_CHANNEL_NAME,
  confirmationMatches,
  executeGuildWipe,
  planGuildWipe,
};
