const fs = require('node:fs');
const path = require('node:path');
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const logger = require('../utils/logger');
const { getGuildFeatures, listGuildSetupIds } = require('./guildSetupStore');
const { localize, resolveGuildLanguage, t } = require('../i18n');

/*
 * "Create your channel" voice hubs: joining a hub creates a personal voice
 * channel next to it, moves the member there, and deletes it once empty.
 * Created channels are remembered on disk so a restart can clean them up.
 * A hub whose name format has {n} makes numbered rooms instead ("Premium 1",
 * "Premium 2"...): shared, with the hub's own permissions and no owner.
 */

const getStorePath = () => path.join(config.dataDir, 'temp-voice.json');
const creating = new Set();
const reservedNumbers = new Set();

const readStore = () => {
  try {
    return JSON.parse(fs.readFileSync(getStorePath(), 'utf8'));
  } catch {
    return {};
  }
};

const writeStore = (store) => {
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const filePath = getStorePath();
    const temporaryPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryPath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    logger.error('Temporary voice store could not be saved', { error: error.message });
  }
};

// store: { [guildId]: { [channelId]: ownerId, or "room:<hubId>:<n>" } }
const trackChannel = (guildId, channelId, ownerId) => {
  const store = readStore();
  store[guildId] = { ...(store[guildId] || {}), [channelId]: ownerId };
  writeStore(store);
};

const untrackChannel = (guildId, channelId) => {
  const store = readStore();

  if (store[guildId]?.[channelId]) {
    delete store[guildId][channelId];
    writeStore(store);
  }
};

const getTrackedChannels = (guildId) => readStore()[guildId] || {};

const findHub = (guildId, channelId) => (getGuildFeatures(guildId).tempVoiceHubs || [])
  .find((hub) => hub.channelId === channelId) || null;

const sanitizeName = (value, language = 'fr') => String(value || '').replace(/[\r\n]/g, ' ').trim().slice(0, 100)
  || t(language, 'voice.fallbackName');

const copyOverwrites = (hubChannel) => hubChannel.permissionOverwrites.cache.map((overwrite) => ({
  id: overwrite.id,
  type: overwrite.type,
  allow: overwrite.allow.bitfield,
  deny: overwrite.deny.bitfield,
}));

const moveToNewChannel = async (member, channel) => {
  try {
    await member.voice.setChannel(channel, 'Moved to temporary voice channel');
  } catch (error) {
    // The member left the hub before the move: nobody will ever join or
    // leave this channel, so no voice event would delete it.
    logger.warn('Member could not be moved to temporary channel', { guildId: member.guild.id, error: error.message });
    await deleteIfEmpty(channel);
  }

  return channel;
};

const createNumberedRoom = async (member, hub, hubChannel) => {
  const guild = member.guild;
  const keyOf = (number) => `room:${hub.channelId}:${number}`;
  const tracked = getTrackedChannels(guild.id);
  const used = new Set(Object.keys(tracked).filter((id) => guild.channels.cache.has(id)).map((id) => tracked[id]));
  let number = 1;

  // The lowest free number, kept aside while Discord creates the channel so
  // two members joining together do not get the same one.
  while (used.has(keyOf(number)) || reservedNumbers.has(keyOf(number))) {
    number += 1;
  }

  const key = keyOf(number);
  reservedNumbers.add(key);

  try {
    const channel = await guild.channels.create({
      name: sanitizeName(hub.nameFormat.replace(/\{n\}/g, number).replace(/\{user\}/g, member.displayName)),
      type: ChannelType.GuildVoice,
      parent: hubChannel.parentId || hub.categoryId || undefined,
      position: Number.isInteger(hubChannel.rawPosition) ? hubChannel.rawPosition + number : undefined,
      bitrate: hubChannel.bitrate || undefined,
      userLimit: hub.userLimit || undefined,
      permissionOverwrites: copyOverwrites(hubChannel),
      reason: `Numbered voice channel for ${member.user.tag}`,
    });
    trackChannel(guild.id, channel.id, key);
    logger.info('Numbered voice channel created', { guildId: guild.id, channelId: channel.id, number });
    return await moveToNewChannel(member, channel);
  } finally {
    reservedNumbers.delete(key);
  }
};

const createPersonalChannel = async (member, hub, hubChannel) => {
  const guild = member.guild;
  const tracked = getTrackedChannels(guild.id);
  const existingId = Object.keys(tracked).find((channelId) => tracked[channelId] === member.id);
  const existing = existingId ? guild.channels.cache.get(existingId) : null;

  // One personal channel per member: send them back to the one they own.
  if (existing) {
    await member.voice.setChannel(existing, 'Back to own temporary channel').catch(() => null);
    return existing;
  }

  if (existingId) {
    untrackChannel(guild.id, existingId);
  }

  // A default name follows the server's language; a custom one is kept.
  const language = resolveGuildLanguage(guild);
  const nameFormat = localize(language, 'voice.channelName', hub.nameFormat);
  const name = sanitizeName(nameFormat.replace(/\{user\}/g, member.displayName), language);
  const channel = await guild.channels.create({
    name,
    type: ChannelType.GuildVoice,
    parent: hubChannel.parentId || hub.categoryId || undefined,
    userLimit: hub.userLimit || undefined,
    permissionOverwrites: [
      ...copyOverwrites(hubChannel),
      {
        id: member.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.Connect,
          PermissionFlagsBits.Speak,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.MoveMembers,
          PermissionFlagsBits.MuteMembers,
        ],
      },
    ],
    reason: `Temporary voice channel for ${member.user.tag}`,
  });

  trackChannel(guild.id, channel.id, member.id);
  logger.info('Temporary voice channel created', { guildId: guild.id, channelId: channel.id, ownerId: member.id });

  return moveToNewChannel(member, channel);
};

const deleteIfEmpty = async (channel) => {
  if (!channel || channel.members?.size) {
    return false;
  }

  try {
    await channel.delete('Temporary voice channel is empty');
    untrackChannel(channel.guild.id, channel.id);
    logger.info('Temporary voice channel deleted', { guildId: channel.guild.id, channelId: channel.id });
    return true;
  } catch (error) {
    logger.warn('Temporary voice channel could not be deleted', { channelId: channel.id, error: error.message });
    return false;
  }
};

const handleVoiceStateUpdate = async (oldState, newState) => {
  const guild = newState.guild || oldState.guild;

  if (!guild) {
    return;
  }

  if (oldState.channelId && oldState.channelId !== newState.channelId && getTrackedChannels(guild.id)[oldState.channelId]) {
    await deleteIfEmpty(oldState.channel);
  }

  if (!newState.channelId || newState.channelId === oldState.channelId || !newState.member || newState.member.user.bot) {
    return;
  }

  const hub = findHub(guild.id, newState.channelId);

  if (!hub) {
    return;
  }

  // Joining the hub twice quickly must not create two channels.
  const creationKey = `${guild.id}:${newState.member.id}`;

  if (creating.has(creationKey)) {
    return;
  }

  creating.add(creationKey);

  try {
    const createRoom = /\{n\}/.test(hub.nameFormat) ? createNumberedRoom : createPersonalChannel;
    await createRoom(newState.member, hub, newState.channel);
  } catch (error) {
    logger.error('Temporary voice channel creation failed', { guildId: guild.id, error: error.message });
  } finally {
    creating.delete(creationKey);
  }
};

/**
 * Removes tracked channels left empty (or deleted) while the bot was off.
 */
const sweepTemporaryChannels = async (client) => {
  const store = readStore();
  let removed = 0;

  for (const [guildId, channels] of Object.entries(store)) {
    const guild = client.guilds.cache.get(guildId);

    if (!guild) {
      continue;
    }

    for (const channelId of Object.keys(channels)) {
      const channel = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);

      if (!channel) {
        untrackChannel(guildId, channelId);
        continue;
      }

      if (await deleteIfEmpty(channel)) {
        removed += 1;
      }
    }
  }

  const hubs = listGuildSetupIds().reduce((total, guildId) => total + (getGuildFeatures(guildId).tempVoiceHubs || []).length, 0);
  logger.info('Temporary voice service ready', { hubs, removed });
};

module.exports = {
  handleVoiceStateUpdate,
  sweepTemporaryChannels,
};
