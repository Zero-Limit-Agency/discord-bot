const { AuditLogEvent, ChannelType, EmbedBuilder, PermissionsBitField, embedLength } = require('discord.js');
const logger = require('../utils/logger');
const { getGuildBinding } = require('./guildSetupStore');

/*
 * Full activity log of a server, posted in its logs channel. Opt-in: only for
 * servers whose setup has bindings.logEverything and bindings.logsChannelId,
 * because it copies edited and deleted messages.
 *
 * Staff actions (channels, roles, bans, settings...) come from Discord's audit
 * log, which also names who did them. Messages, voice and commands come from
 * the events. Arrivals and departures are left out on purpose. Entries are grouped for a moment before
 * being sent, so a burst does not hit the rate limits.
 */

const FLUSH_DELAY_MS = 1500;
const MAX_EMBEDS = 10;
const MAX_EMBED_CHARS = 5800;
const COLORS = { create: 0x3ddc97, delete: 0xff5c5c, update: 0xffb454, info: 0x0461ea };
const queues = new Map();

const shorten = (value, max) => {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const who = (user) => (user ? `<@${user.id}> (${user.username || user.tag || user.id})` : 'unknown');
const timestamp = (value) => `<t:${Math.floor(new Date(value).getTime() / 1000)}:R>`;

const isLogged = (guild) => Boolean(guild
  && getGuildBinding(guild.id, 'logEverything')
  && getGuildBinding(guild.id, 'logsChannelId'));

const flushServerLogs = async (guild) => {
  const queue = queues.get(guild.id);

  if (!queue) {
    return;
  }

  queues.delete(guild.id);
  clearTimeout(queue.timer);
  const channel = guild.channels.cache.get(getGuildBinding(guild.id, 'logsChannelId'));

  if (!require('../utils/privateChannel')(guild, channel)) {
    logger.warn('Logs channel not found', { guildId: guild.id });
    return;
  }

  while (queue.embeds.length) {
    const batch = [];
    let size = 0;

    while (queue.embeds.length && batch.length < MAX_EMBEDS) {
      const length = embedLength(queue.embeds[0].data);

      if (batch.length && size + length > MAX_EMBED_CHARS) {
        break;
      }

      size += length;
      batch.push(queue.embeds.shift());
    }

    try {
      await channel.send({ embeds: batch, allowedMentions: { parse: [] } });
    } catch (error) {
      logger.warn('Server log could not be posted', { guildId: guild.id, error: error.message });
    }
  }
};

const logEvent = (guild, kind, title, lines) => {
  if (!isLogged(guild)) {
    return;
  }

  const embed = new EmbedBuilder()
    .setColor(COLORS[kind] || COLORS.info)
    .setTitle(shorten(title, 250))
    .setDescription(shorten(lines.filter(Boolean).join('\n'), 3500) || '—')
    .setTimestamp();
  const queue = queues.get(guild.id) || { embeds: [], timer: null };
  if (queue.embeds.length >= 200) return;
  queue.embeds.push(embed);

  if (!queue.timer) {
    queue.timer = setTimeout(() => {
      flushServerLogs(guild).catch((error) => logger.error('Server log failed', { guildId: guild.id, error: error.message }));
    }, FLUSH_DELAY_MS);
  }

  queues.set(guild.id, queue);
};

/** A log must never break the feature that triggered it. */
const safely = (label, fn) => (...args) => {
  try {
    fn(...args);
  } catch (error) {
    logger.warn('Server log entry failed', { entry: label, error: error.message });
  }
};

// --- Members -------------------------------------------------------------

// Roles, nicknames and timeouts come from the audit log.
const logMemberUpdate = safely('member update', (oldMember, newMember) => {
  if (!isLogged(newMember.guild) || oldMember.partial) {
    return;
  }

  if (Boolean(oldMember.premiumSinceTimestamp) !== Boolean(newMember.premiumSinceTimestamp)) {
    logEvent(newMember.guild, 'info', newMember.premiumSinceTimestamp ? '🚀 Server boosted' : '🚀 Boost ended', [who(newMember.user)]);
  }
});

const logUserUpdate = safely('user update', (oldUser, newUser, client) => {
  const changes = [
    oldUser.username !== newUser.username ? `Username: ${oldUser.username} → ${newUser.username}` : null,
    oldUser.globalName !== newUser.globalName ? `Display name: ${oldUser.globalName || 'none'} → ${newUser.globalName || 'none'}` : null,
    oldUser.avatar !== newUser.avatar ? 'Avatar changed' : null,
  ].filter(Boolean);

  if (oldUser.partial || newUser.bot || !changes.length) {
    return;
  }

  client.guilds.cache.forEach((guild) => {
    if (isLogged(guild) && guild.members.cache.has(newUser.id)) {
      logEvent(guild, 'update', '👤 Profile changed', [who(newUser), ...changes]);
    }
  });
});

// --- Messages ------------------------------------------------------------

const quote = (text) => (text ? shorten(text, 1400) : '*(no text)*');
const attachmentNames = (message) => {
  const names = [...(message.attachments?.values?.() || [])].map((attachment) => attachment.name);
  return names.length ? `Files: ${names.join(', ')}` : null;
};

const logMessageDelete = safely('message delete', (message) => {
  // The bot's own messages (panels, status, logs) are not worth a log.
  if (!isLogged(message.guild) || message.author?.bot) {
    return;
  }

  logEvent(message.guild, 'delete', '🗑️ Message deleted', [
    `In <#${message.channelId}> · Author: ${who(message.author)}`,
    message.partial ? '*The text is unknown: it was sent before the bot started.*' : quote(message.content),
    message.partial ? null : attachmentNames(message),
  ]);
});

const logMessageBulkDelete = safely('bulk delete', (messages, channel) => {
  if (!isLogged(channel.guild)) {
    return;
  }

  const lines = [...messages.values()].reverse().map((message) => (message.partial
    ? '*(unknown message)*'
    : `**${message.author?.username || 'unknown'}:** ${shorten(message.content || '(no text)', 200)}`));
  logEvent(channel.guild, 'delete', `🗑️ ${messages.size} messages deleted`, [`In <#${channel.id}>`, ...lines]);
});

const logMessageUpdate = safely('message update', (oldMessage, newMessage) => {
  if (!isLogged(newMessage.guild) || !newMessage.author || newMessage.author.bot) {
    return;
  }

  // A link preview also triggers this event without any edit.
  if (!newMessage.editedTimestamp || (!oldMessage.partial && oldMessage.content === newMessage.content)) {
    return;
  }

  logEvent(newMessage.guild, 'update', '✏️ Message edited', [
    `In <#${newMessage.channelId}> · Author: ${who(newMessage.author)} · [Open](${newMessage.url})`,
    `**Before:** ${oldMessage.partial ? '*unknown*' : quote(oldMessage.content)}`,
    `**After:** ${quote(newMessage.content)}`,
  ]);
});

// --- Voice ---------------------------------------------------------------

const logVoiceState = safely('voice', (oldState, newState) => {
  const guild = newState.guild || oldState.guild;

  if (!isLogged(guild)) {
    return;
  }

  const user = newState.member?.user || oldState.member?.user || { id: newState.id };
  const name = (state) => `<#${state.channelId}> (${state.channel?.name || 'deleted channel'})`;

  if (oldState.channelId !== newState.channelId) {
    if (!oldState.channelId) {
      logEvent(guild, 'create', '🔊 Joined a voice channel', [who(user), name(newState)]);
    } else if (!newState.channelId) {
      logEvent(guild, 'delete', '🔇 Left a voice channel', [who(user), name(oldState)]);
    } else {
      logEvent(guild, 'update', '🔀 Changed voice channel', [who(user), `${name(oldState)} → ${name(newState)}`]);
    }
  }

  if (newState.channelId && Boolean(oldState.streaming) !== Boolean(newState.streaming)) {
    logEvent(guild, 'info', newState.streaming ? '📡 Started streaming' : '📡 Stopped streaming', [who(user), name(newState)]);
  }

  if (newState.channelId && Boolean(oldState.selfVideo) !== Boolean(newState.selfVideo)) {
    logEvent(guild, 'info', newState.selfVideo ? '📷 Camera on' : '📷 Camera off', [who(user), name(newState)]);
  }
});

// --- Commands ------------------------------------------------------------

const logCommand = safely('command', (interaction) => {
  if (!isLogged(interaction.guild)) {
    return;
  }

  logEvent(interaction.guild, 'info', '⌨️ Command used', [
    `${who(interaction.user)} in <#${interaction.channelId}>`,
    `\`${shorten(String(interaction).replace(/`/g, '\''), 900)}\``,
  ]);
});

// --- Audit log -----------------------------------------------------------

const AUDIT_TITLES = {
  [AuditLogEvent.GuildUpdate]: '⚙️ Server settings changed',
  [AuditLogEvent.ChannelCreate]: '➕ Channel created',
  [AuditLogEvent.ChannelUpdate]: '🛠️ Channel changed',
  [AuditLogEvent.ChannelDelete]: '➖ Channel deleted',
  [AuditLogEvent.RoleCreate]: '➕ Role created',
  [AuditLogEvent.RoleUpdate]: '🛠️ Role changed',
  [AuditLogEvent.RoleDelete]: '➖ Role deleted',
  [AuditLogEvent.ThreadCreate]: '➕ Thread created',
  [AuditLogEvent.ThreadUpdate]: '🛠️ Thread changed',
  [AuditLogEvent.ThreadDelete]: '➖ Thread deleted',
  [AuditLogEvent.InviteCreate]: '🔗 Invite created',
  [AuditLogEvent.InviteDelete]: '🔗 Invite deleted',
  [AuditLogEvent.WebhookCreate]: '🪝 Webhook created',
  [AuditLogEvent.WebhookUpdate]: '🪝 Webhook changed',
  [AuditLogEvent.WebhookDelete]: '🪝 Webhook deleted',
  [AuditLogEvent.ChannelOverwriteCreate]: '🔐 Channel permissions added',
  [AuditLogEvent.ChannelOverwriteUpdate]: '🔐 Channel permissions changed',
  [AuditLogEvent.ChannelOverwriteDelete]: '🔐 Channel permissions removed',
  [AuditLogEvent.MemberKick]: '👢 Member kicked',
  [AuditLogEvent.MemberPrune]: '🧹 Inactive members removed',
  [AuditLogEvent.MemberBanAdd]: '🔨 Member banned',
  [AuditLogEvent.MemberBanRemove]: '🕊️ Ban removed',
  [AuditLogEvent.MemberUpdate]: '👤 Member changed',
  [AuditLogEvent.MemberRoleUpdate]: '🎭 Member roles changed',
  [AuditLogEvent.MemberMove]: '🔀 Moved by the staff',
  [AuditLogEvent.MemberDisconnect]: '🔇 Disconnected by the staff',
  [AuditLogEvent.BotAdd]: '🤖 Bot added',
  [AuditLogEvent.MessageDelete]: '🗑️ Message deleted by the staff',
  [AuditLogEvent.MessageBulkDelete]: '🗑️ Messages deleted in bulk',
};

const CHANNEL_TARGETS = new Set(['Channel', 'Thread', 'StageInstance']);
const PERMISSION_KEYS = new Set(['permissions', 'allow', 'deny']);
const HIDDEN_KEYS = new Set(['id', 'guild_id', 'flags', 'allow_new', 'deny_new', 'permissions_new']);

// "Channel changed" says "Category renamed" when that is what happened.
const auditTitle = (entry) => {
  const { action, actionType, target } = entry;
  const changes = entry.changes || [];
  const find = (key) => changes.find((change) => change.key === key);
  let title = AUDIT_TITLES[action]
    || `📋 ${String(AuditLogEvent[action] || `Action ${action}`).replace(/([a-z])([A-Z])/g, '$1 $2')}`;

  if (actionType === 'Update' && find('name') && title.endsWith(' changed')) {
    title = title.replace('🛠️', '✏️').replace(/ changed$/, ' renamed');
  }

  const type = target?.type ?? find('type')?.new ?? find('type')?.old;
  return CHANNEL_TARGETS.has(entry.targetType) && type === ChannelType.GuildCategory
    ? title.replace('Channel', 'Category')
    : title;
};

const permissionNames = (bits) => new PermissionsBitField(BigInt(bits || 0)).toArray();

const formatValue = (key, value, guild) => {
  if (value === null || value === undefined || value === '') {
    return 'none';
  }

  if (key === 'color') {
    return `#${Number(value).toString(16).padStart(6, '0')}`;
  }

  if (key === 'communication_disabled_until') {
    return timestamp(value);
  }

  if (/_id$/.test(key) && typeof value === 'string') {
    if (guild.channels.cache.has(value)) return `<#${value}>`;
    if (guild.roles.cache.has(value)) return `<@&${value}>`;
    return /user|owner|inviter/.test(key) ? `<@${value}>` : value;
  }

  return shorten(typeof value === 'object' ? JSON.stringify(value) : value, 200);
};

const formatChange = (change, entry, guild) => {
  const { key, old: before, new: after } = change;

  if (key === '$add' || key === '$remove') {
    return `${key === '$add' ? 'Added' : 'Removed'}: ${(after || []).map((role) => role.name).join(', ')}`;
  }

  if (HIDDEN_KEYS.has(key)) {
    return null;
  }

  const label = key.replace(/_/g, ' ');

  if (PERMISSION_KEYS.has(key)) {
    const had = permissionNames(before);
    const has = permissionNames(after);
    const added = has.filter((name) => !had.includes(name));
    const removed = had.filter((name) => !has.includes(name));
    return added.length || removed.length
      ? `${label}:${added.length ? ` +${added.join(', +')}` : ''}${removed.length ? ` −${removed.join(', −')}` : ''}`
      : null;
  }

  if (/hash$/.test(key)) {
    return `${label}: changed`;
  }

  if (entry.actionType === 'Create') {
    // The defaults of a new channel or role would only be noise.
    return [null, undefined, '', false, 0].includes(after) || (Array.isArray(after) && !after.length)
      ? null
      : `${label}: ${formatValue(key, after, guild)}`;
  }

  // A deletion only needs the name, already shown as the target.
  return entry.actionType === 'Delete'
    ? null
    : `${label}: ${formatValue(key, before, guild)} → ${formatValue(key, after, guild)}`;
};

const describeTarget = (entry) => {
  const { targetId, targetType, target } = entry;
  const changedName = (entry.changes || []).find((change) => change.key === 'name');
  const name = target?.username || target?.name || changedName?.new || changedName?.old;
  const gone = entry.actionType === 'Delete';

  if (!targetId) {
    return name || target?.code || null;
  }

  if (CHANNEL_TARGETS.has(targetType) || entry.action === AuditLogEvent.MessageBulkDelete) {
    return gone && targetType !== 'Message' ? `#${name || targetId}` : `<#${targetId}>${name ? ` (${name})` : ''}`;
  }

  if (targetType === 'Role') {
    return gone ? `@${name || targetId}` : `<@&${targetId}>${name ? ` (${name})` : ''}`;
  }

  if (targetType === 'User' || targetType === 'Message') {
    return `<@${targetId}>${name ? ` (${name})` : ''}`;
  }

  return targetType === 'Guild' ? null : name || targetId;
};

const describeExtra = (extra) => {
  if (!extra || typeof extra !== 'object') {
    return null;
  }

  const parts = [
    extra.channel?.id ? `Channel: <#${extra.channel.id}>` : null,
    extra.autoModerationRuleName ? `AutoMod rule: ${extra.autoModerationRuleName}` : null,
    extra.count ? `Count: ${extra.count}` : null,
    extra.removed ? `Removed: ${extra.removed}` : null,
    // Channel permissions: the role or member they apply to.
    !extra.channel && extra.id ? `For: ${extra.name || extra.user?.username || extra.id}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
};

const AUDIT_KINDS = { Create: 'create', Delete: 'delete', Update: 'update' };

const logAuditEntry = safely('audit', (entry, guild) => {
  if (!isLogged(guild)) {
    return;
  }

  const target = describeTarget(entry);
  logEvent(guild, AUDIT_KINDS[entry.actionType] || 'info', auditTitle(entry), [
    target ? `Target: ${target}` : null,
    entry.executorId ? `By: <@${entry.executorId}>` : null,
    describeExtra(entry.extra),
    ...(entry.changes || []).map((change) => formatChange(change, entry, guild)).filter(Boolean).slice(0, 15),
    entry.reason ? `Reason: ${shorten(entry.reason, 300)}` : null,
  ]);
});

module.exports = {
  flushServerLogs,
  logAuditEntry,
  logCommand,
  logMemberUpdate,
  logMessageBulkDelete,
  logMessageDelete,
  logMessageUpdate,
  logUserUpdate,
  logVoiceState,
};
