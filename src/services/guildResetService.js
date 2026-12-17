const { ChannelType } = require('discord.js');
const logger = require('../utils/logger');

/*
 * Optional "fresh server" cleanup: removes the default channels Discord
 * creates with a new server (e.g. "Salons textuels" / "général") so the
 * template can be applied on a clean slate.
 *
 * Safety rails:
 * - refused when the server already looks used (too many channels, custom
 *   roles), so it can never wipe a real community by mistake;
 * - never deletes the channel the command was typed in (the reply lives
 *   there); the report tells the user they can remove it afterwards.
 */

const MAX_RESETTABLE_CHANNELS = 10;

const planGuildReset = (guild, { keepChannelIds = [] } = {}) => {
  const errors = [];
  const keep = new Set(keepChannelIds.filter(Boolean));
  const channels = Array.from(guild.channels.cache.values())
    .filter((channel) => channel && !channel.isThread?.());
  const customRoles = Array.from(guild.roles.cache.values())
    .filter((role) => role && role.id !== guild.roles.everyone?.id && !role.managed);

  if (channels.length > MAX_RESETTABLE_CHANNELS) {
    errors.push(`Reset refused: the server already has ${channels.length} channels (maximum ${MAX_RESETTABLE_CHANNELS} for a fresh server).`);
  }

  if (customRoles.length) {
    errors.push(`Reset refused: the server already has custom roles (${customRoles.slice(0, 5).map((role) => role.name).join(', ')}). It does not look like a fresh server.`);
  }

  const toDelete = channels.filter((channel) => !keep.has(channel.id));
  const kept = channels.filter((channel) => keep.has(channel.id));

  return {
    ok: errors.length === 0,
    errors,
    toDelete,
    kept,
  };
};

const executeGuildReset = async (resetPlan) => {
  const results = [];
  // Children first, categories last.
  const ordered = [
    ...resetPlan.toDelete.filter((channel) => channel.type !== ChannelType.GuildCategory),
    ...resetPlan.toDelete.filter((channel) => channel.type === ChannelType.GuildCategory),
  ];

  for (const channel of ordered) {
    try {
      await channel.delete('Server builder: fresh server reset');
      results.push({ id: channel.id, name: channel.name, ok: true });
    } catch (error) {
      results.push({ id: channel.id, name: channel.name, ok: false, error: error.message });
    }
  }

  const failed = results.filter((result) => !result.ok);

  logger.info('Fresh server reset completed', {
    deleted: results.length - failed.length,
    failed: failed.length,
  });

  return {
    ok: failed.length === 0,
    results,
  };
};

module.exports = {
  MAX_RESETTABLE_CHANNELS,
  executeGuildReset,
  planGuildReset,
};
