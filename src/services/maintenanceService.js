const community = require('./maintenanceCommunity');
const transitions = new Set();
const exclusive = fn => async (guild, options) => {
  if (transitions.has(guild.id)) throw new Error('Transition de maintenance déjà en cours.');
  transitions.add(guild.id);
  try {
    await guild.channels.fetch?.();
    await guild.roles.fetch?.();
    return await fn(guild, options);
  } finally {
    transitions.delete(guild.id);
  }
};

async function backup(guild, state) {
  // A failed private backup must never silently discard the active snapshot.
  if (!guild.client?.users || !config.botOwnerIds.length) return;
  const owner = await guild.client.users.fetch(config.botOwnerIds[0]);
  await owner.send({ files: [{ attachment: Buffer.from(JSON.stringify(state)), name: 'maintenance-' + guild.id + '.json' }] });
}

const fs = require('node:fs');
const path = require('node:path');
const { ChannelType, OverwriteType, PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const logger = require('../utils/logger');
const { createGuildEmbed, resolveGuildBranding } = require('./guildBranding');

/*
 * Maintenance mode (/server maintenance): every channel is hidden from the
 * members, except one read-only "maintenance" channel that explains why.
 *
 * Still visible: roles at or above the bot (they are out of its reach), the
 * bot itself, the server owner and Administrator roles (Discord lets them see
 * everything), plus the Community channels (rules, updates), left untouched.
 *
 * Every channel's permissions are saved before they change and restored
 * exactly when maintenance ends. Channels created in between (a rebuild)
 * keep their own permissions.
 */

const MAINTENANCE_CHANNEL_NAME = '🔧・maintenance';
const DEFAULT_MESSAGE = 'Le serveur est en maintenance : on prépare une nouvelle version. Les salons reviennent très vite, merci de ta patience !';

const getStateDirectory = () => path.join(config.dataDir, 'maintenance');
const getStatePath = (guildId) => path.join(getStateDirectory(), `${guildId}.json`);
const isSafeGuildId = (guildId) => /^[0-9]{1,25}$/.test(String(guildId || ''));

const readMaintenanceState = (guildId) => {
  if (!isSafeGuildId(guildId) || !fs.existsSync(getStatePath(guildId))) {
    return null;
  }

  try {
    const state = JSON.parse(fs.readFileSync(getStatePath(guildId), 'utf8'));
    if (!Array.isArray(state.channels) || (state.guildId && state.guildId !== guildId)) throw new Error('Snapshot invalide');
    return state;
  } catch (error) {
    logger.error('Maintenance state is unreadable', { guildId, error: error.message });
    throw new Error('Sauvegarde illisible. Aucune modification autorisée.');
  }
};

const writeMaintenanceState = (guildId, state) => {
  fs.mkdirSync(getStateDirectory(), { recursive: true });
  const filePath = getStatePath(guildId);
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryPath, filePath);
};

const clearMaintenanceState = (guildId) => {
  if (isSafeGuildId(guildId) && fs.existsSync(getStatePath(guildId))) {
    fs.unlinkSync(getStatePath(guildId));
  }
};

const serializeOverwrites = (channel) => Array.from(channel.permissionOverwrites.cache.values()).map((overwrite) => ({
  id: overwrite.id,
  type: overwrite.type,
  allow: overwrite.allow.bitfield.toString(),
  deny: overwrite.deny.bitfield.toString(),
}));

const deserializeOverwrites = (overwrites) => overwrites.map((overwrite) => ({
  id: overwrite.id,
  type: overwrite.type,
  allow: BigInt(overwrite.allow),
  deny: BigInt(overwrite.deny),
}));

/**
 * Overwrites kept during maintenance: those of roles the bot cannot manage
 * (at or above its highest role) and of the bot itself. Everything else is
 * replaced by "@everyone cannot see", plus an explicit access for the bot.
 */
const buildHiddenOverwrites = (channel, guild) => {
  const botId = guild.members.me.id;
  const kept = Array.from(channel.permissionOverwrites.cache.values()).filter((overwrite) => {
    if (overwrite.type === OverwriteType.Member) {
      return overwrite.id === botId;
    }

    const role = guild.roles.cache.get(overwrite.id);
    return Boolean(role) && role.id !== guild.roles.everyone.id && (role.managed || !role.editable);
  }).map((overwrite) => ({
    id: overwrite.id,
    type: overwrite.type,
    allow: overwrite.allow.bitfield,
    deny: overwrite.deny.bitfield,
  }));

  return [
    ...kept.filter((overwrite) => overwrite.id !== botId),
    { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: PermissionFlagsBits.ViewChannel },
    { id: botId, type: OverwriteType.Member, allow: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ManageChannels | PermissionFlagsBits.ManageRoles },
  ];
};

const canonical = list => JSON.stringify(list.map(item =>
  [item.id, item.type, String(item.allow ?? 0), String(item.deny ?? 0)]).sort());
const snapshotOf = (channel, guild) => ({
  id: channel.id, name: channel.name, overwrites: serializeOverwrites(channel),
  hidden: canonical(buildHiddenOverwrites(channel, guild)),
});

const planMaintenance = (guild) => {
  const communityIds = new Set([guild.rulesChannelId, guild.publicUpdatesChannelId].filter(Boolean));
  const channels = Array.from(guild.channels.cache.values())
    .filter((channel) => channel && !channel.isThread?.() && channel.permissionOverwrites);
  const adminRoles = Array.from(guild.roles.cache.values())
    .filter((role) => role.id !== guild.roles.everyone.id && !role.managed && role.editable
      && role.permissions?.has?.(PermissionFlagsBits.Administrator));

  return {
    toHide: channels.filter((channel) => !communityIds.has(channel.id)),
    community: channels.filter((channel) => communityIds.has(channel.id)),
    adminRoles,
  };
};

const createMaintenanceChannel = async (guild, message, reason) => {
  const channel = await guild.channels.create({
    name: MAINTENANCE_CHANNEL_NAME,
    type: ChannelType.GuildText,
    position: 0,
    reason,
    permissionOverwrites: [
      {
        id: guild.roles.everyone.id,
        allow: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory,
        deny: PermissionFlagsBits.SendMessages | PermissionFlagsBits.AddReactions
          | PermissionFlagsBits.CreatePublicThreads | PermissionFlagsBits.CreatePrivateThreads,
      },
      { id: guild.members.me.id, type: OverwriteType.Member, allow: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.EmbedLinks },
    ],
  });

  const branding = resolveGuildBranding(guild);
  const embed = createGuildEmbed(guild)
    .setTitle('🔧 Maintenance en cours')
    .setDescription(message)
    .setFooter({ text: branding.footer });

  await channel.send({ embeds: [embed] }).catch((error) => {
    logger.warn('Maintenance message could not be posted', { guildId: guild.id, error: error.message });
  });

  return channel;
};

const enableMaintenance = async (guild, { message = DEFAULT_MESSAGE, userTag = 'owner' } = {}) => {
  if (readMaintenanceState(guild.id)) {
    return { ok: false, errors: ['La maintenance est déjà active sur ce serveur.'] };
  }

  const reason = `Maintenance enabled by ${userTag}`;
  const plan = planMaintenance(guild);
  const snapshots = plan.toHide.map(channel => snapshotOf(channel, guild));

  // Saved first: if the bot stops halfway, `off` can still restore everything.
  const state = { guildId: guild.id, native: await community.capture(guild), enabledAt: new Date().toISOString(), maintenanceChannelId: null, channels: snapshots };
  await backup(guild, state);
  writeMaintenanceState(guild.id, state);
  await community.suspend(guild, state.native);

  const failed = [];

  for (const channel of plan.toHide) {
    try {
      await channel.permissionOverwrites.set(buildHiddenOverwrites(channel, guild), reason);
    } catch (error) {
      failed.push({ name: channel.name, error: error.message });
    }
  }

  let maintenanceChannel = null;

  try {
    maintenanceChannel = await createMaintenanceChannel(guild, message || DEFAULT_MESSAGE, reason);
    state.maintenanceChannelId = maintenanceChannel.id;
    writeMaintenanceState(guild.id, state);
  } catch (error) {
    failed.push({ name: MAINTENANCE_CHANNEL_NAME, error: error.message });
  }

  logger.warn('Maintenance mode enabled', { guildId: guild.id, hidden: plan.toHide.length - failed.length, failed: failed.length });

  return {
    ok: failed.length === 0,
    hidden: plan.toHide.length,
    failed,
    community: plan.community,
    adminRoles: plan.adminRoles,
    maintenanceChannel,
  };
};

/**
 * Hides channels created during maintenance (for example by /server setup)
 * and records their permissions, so `off` reveals them like the others.
 */
const hideNewChannels = async (guild) => {
  const state = readMaintenanceState(guild.id);

  if (!state) {
    return { hidden: 0, failed: [] };
  }

  const known = new Set([...(state.channels || []).map((snapshot) => snapshot.id), state.maintenanceChannelId]);
  const fresh = planMaintenance(guild).toHide.filter((channel) => !known.has(channel.id));
  const failed = [];

  for (const channel of fresh) {
    state.channels.push(snapshotOf(channel, guild));
  }

  writeMaintenanceState(guild.id, state);
  await backup(guild, state);

  for (const channel of fresh) {
    try {
      await channel.permissionOverwrites.set(buildHiddenOverwrites(channel, guild), 'Maintenance: hide new channel');
    } catch (error) {
      failed.push({ name: channel.name, error: error.message });
    }
  }

  logger.info('New channels hidden during maintenance', { guildId: guild.id, hidden: fresh.length - failed.length, failed: failed.length });
  return { hidden: fresh.length - failed.length, failed };
};

const disableMaintenance = async (guild, { restore = true, userTag = 'owner' } = {}) => {
  const state = readMaintenanceState(guild.id);

  if (!state) {
    return { ok: false, errors: ['La maintenance n\'est pas active sur ce serveur.'] };
  }

  const reason = `Maintenance disabled by ${userTag}`;
  const failed = [];
  let restored = 0;
  let missing = 0;

  const notes = [community.notice];
  if (!restore) {
    await backup(guild, state);
    notes.push('Permissions conservées. Fonctions natives laissées en l’état.');
  }
  for (const snapshot of restore ? state.channels : []) {
    const channel = guild.channels.cache.get(snapshot.id);

    if (!channel) {
      missing += 1;
      continue;
    }

    try {
      const live = canonical(serializeOverwrites(channel));
      if (snapshot.hidden && live !== snapshot.hidden && live !== canonical(snapshot.overwrites)) {
        throw new Error('Permissions modifiées pendant la maintenance, restauration suspendue.');
      }
      await channel.permissionOverwrites.set(deserializeOverwrites(snapshot.overwrites.filter(o => o.type !== OverwriteType.Role || guild.roles.cache.has(o.id))), reason);
      restored += 1;
    } catch (error) {
      failed.push({ name: snapshot.name, error: error.message });
    }
  }

  const maintenanceChannel = state.maintenanceChannelId ? guild.channels.cache.get(state.maintenanceChannelId) : null;

  if (restore && !failed.length) {
    try { await community.restore(guild, state.native, notes); }
    catch (error) { failed.push({ name: 'Accueil ou onboarding', error: error.message }); }
  }
  if (maintenanceChannel && !failed.length) {
    await maintenanceChannel.delete(reason).catch((error) => {
      failed.push({ name: MAINTENANCE_CHANNEL_NAME, error: error.message });
    });
  }

  if (!failed.length) {
    clearMaintenanceState(guild.id);
  }

  logger.info('Maintenance mode disabled', { guildId: guild.id, restored, missing, failed: failed.length });

  return { ok: failed.length === 0, restored, missing, failed, notes };
};

module.exports = {
  DEFAULT_MESSAGE,
  MAINTENANCE_CHANNEL_NAME,
  buildHiddenOverwrites,
  disableMaintenance: exclusive(disableMaintenance),
  enableMaintenance: exclusive(enableMaintenance),
  hideNewChannels: exclusive(hideNewChannels),
  planMaintenance,
  readMaintenanceState,
};
