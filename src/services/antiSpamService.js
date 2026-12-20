const { EmbedBuilder } = require('discord.js');
const logger = require('../utils/logger');
const { isStaffMember } = require('../utils/permissions');
const { getGuildBinding } = require('./guildSetupStore');

/*
 * Stops hacked accounts that paste the same message everywhere, which Discord's
 * AutoMod does not see (it reads one message at a time). Opt-in with
 * bindings.antiSpam. The copies are deleted, the member is muted for an hour,
 * and the staff is told in bindings.alertsChannelId (or the logs channel), so a
 * mistake can be undone. Staff members are never concerned.
 */

const WINDOW_MS = 30 * 1000;
const MAX_CHANNELS = 3;
const MAX_REPEATS = 5;
const MIN_TEXT_LENGTH = 20;
const TIMEOUT_MS = 60 * 60 * 1000;
const recent = new Map();

// Same text and same files = same message. Short texts ("hello") do not count.
const fingerprint = (message) => {
  const text = String(message.content || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const files = [...(message.attachments?.values?.() || [])].map((file) => `${file.name}:${file.size}`).join(',');
  return files || /https?:\/\//.test(text) || text.length >= MIN_TEXT_LENGTH ? `${text}|${files}` : null;
};

const forgetOldMessages = (now) => {
  recent.forEach((entries, key) => {
    if (now - entries.at(-1).at > WINDOW_MS) recent.delete(key);
  });
};

const alertStaff = async (message, copies, channelCount, muted) => {
  const { guild, author } = message;
  const channelId = getGuildBinding(guild.id, 'alertsChannelId') || getGuildBinding(guild.id, 'logsChannelId');
  const embed = new EmbedBuilder()
    .setColor(0xff5c5c)
    .setTitle('🛡️ Spam stopped')
    .setDescription([
      `<@${author.id}> (${author.username || author.id}) sent the same message ${copies} times in ${channelCount} channel${channelCount > 1 ? 's' : ''}.`,
      muted
        ? 'The messages were deleted and the member is muted for 1 hour. If it is a mistake, remove the timeout.'
        : '**The member could not be muted**: please check this account.',
      `>>> ${String(message.content || '*(files only)*').slice(0, 900)}`,
    ].join('\n\n'))
    .setTimestamp();

  await guild.channels.cache.get(channelId)?.send({ embeds: [embed], allowedMentions: { parse: [] } })
    .catch((error) => logger.warn('Spam alert could not be posted', { guildId: guild.id, error: error.message }));
};

/** Returns true when the message was spam and has been handled. */
const checkSpam = async (message, now = Date.now()) => {
  const { guild, author } = message;

  if (!guild || !author || author.bot || message.system || !getGuildBinding(guild.id, 'antiSpam')) {
    return false;
  }

  const print = fingerprint(message);

  if (!print || isStaffMember(message.member)) {
    return false;
  }

  forgetOldMessages(now);
  const key = `${guild.id}:${author.id}:${print}`;
  const entries = [...(recent.get(key) || []).filter((entry) => now - entry.at <= WINDOW_MS), { at: now, message, handled: false }];
  recent.set(key, entries);
  const channelCount = new Set(entries.map((entry) => entry.message.channelId)).size;

  if (channelCount < MAX_CHANNELS && entries.length < MAX_REPEATS) {
    return false;
  }

  // Later copies of a burst are deleted too, without a second alert.
  const alreadyHandled = entries.some((entry) => entry.handled);
  const toDelete = entries.filter((entry) => !entry.handled);
  toDelete.forEach((entry) => { entry.handled = true; });
  const muted = alreadyHandled || await Promise.resolve(message.member?.timeout?.(TIMEOUT_MS, 'Same message sent in several channels'))
    .then((result) => Boolean(result))
    .catch((error) => {
      logger.warn('Spammer could not be muted', { guildId: guild.id, userId: author.id, error: error.message });
      return false;
    });
  await Promise.all(toDelete.map((entry) => entry.message.delete().catch(() => null)));

  if (!alreadyHandled) {
    logger.warn('Spam stopped', { guildId: guild.id, userId: author.id, copies: entries.length, channels: channelCount });
    await alertStaff(message, entries.length, channelCount, muted);
  }

  return true;
};

module.exports = { checkSpam };
