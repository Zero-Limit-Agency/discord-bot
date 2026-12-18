const {
  ChannelType,
  PermissionFlagsBits,
} = require('discord.js');

const isVoiceLikeType = (type) => type === 'voice' || type === 'stage';

const channelTypeMap = {
  text: ChannelType.GuildText,
  voice: ChannelType.GuildVoice,
  stage: ChannelType.GuildStageVoice,
  announcement: ChannelType.GuildAnnouncement,
  forum: ChannelType.GuildForum,
};

// Template permission vocabulary (snake_case) -> discord.js flag name.
// Only flags that exist in the installed discord.js version are exposed.
const permissionFlagNames = {
  // General / server-level
  administrator: 'Administrator',
  view_audit_log: 'ViewAuditLog',
  view_guild_insights: 'ViewGuildInsights',
  manage_guild: 'ManageGuild',
  manage_roles: 'ManageRoles',
  manage_channels: 'ManageChannels',
  manage_webhooks: 'ManageWebhooks',
  manage_guild_expressions: 'ManageGuildExpressions',
  create_guild_expressions: 'CreateGuildExpressions',
  manage_events: 'ManageEvents',
  create_events: 'CreateEvents',
  kick_members: 'KickMembers',
  ban_members: 'BanMembers',
  moderate_members: 'ModerateMembers',
  manage_nicknames: 'ManageNicknames',
  change_nickname: 'ChangeNickname',
  create_instant_invite: 'CreateInstantInvite',
  // Text
  view_channel: 'ViewChannel',
  send_messages: 'SendMessages',
  send_messages_in_threads: 'SendMessagesInThreads',
  create_public_threads: 'CreatePublicThreads',
  create_private_threads: 'CreatePrivateThreads',
  manage_threads: 'ManageThreads',
  manage_messages: 'ManageMessages',
  pin_messages: 'PinMessages',
  embed_links: 'EmbedLinks',
  attach_files: 'AttachFiles',
  read_message_history: 'ReadMessageHistory',
  mention_everyone: 'MentionEveryone',
  add_reactions: 'AddReactions',
  use_external_emojis: 'UseExternalEmojis',
  use_external_stickers: 'UseExternalStickers',
  use_application_commands: 'UseApplicationCommands',
  use_external_apps: 'UseExternalApps',
  send_tts_messages: 'SendTTSMessages',
  send_voice_messages: 'SendVoiceMessages',
  send_polls: 'SendPolls',
  bypass_slowmode: 'BypassSlowmode',
  // Voice
  connect: 'Connect',
  speak: 'Speak',
  stream: 'Stream',
  use_vad: 'UseVAD',
  priority_speaker: 'PrioritySpeaker',
  mute_members: 'MuteMembers',
  deafen_members: 'DeafenMembers',
  move_members: 'MoveMembers',
  request_to_speak: 'RequestToSpeak',
  use_soundboard: 'UseSoundboard',
  use_external_sounds: 'UseExternalSounds',
  use_embedded_activities: 'UseEmbeddedActivities',
};

const permissionMap = Object.fromEntries(
  Object.entries(permissionFlagNames)
    .filter(([, flagName]) => PermissionFlagsBits[flagName] !== undefined)
    .map(([key, flagName]) => [key, PermissionFlagsBits[flagName]]),
);

// Common synonyms produced by humans or AI models.
const permissionAliases = {
  admin: 'administrator',
  manage_server: 'manage_guild',
  manage_permissions: 'manage_roles',
  manage_emojis: 'manage_guild_expressions',
  manage_emojis_and_stickers: 'manage_guild_expressions',
  manage_expressions: 'manage_guild_expressions',
  timeout_members: 'moderate_members',
  read_messages: 'view_channel',
  view_channels: 'view_channel',
  read_channel: 'view_channel',
  send_message: 'send_messages',
  embed: 'embed_links',
  attach: 'attach_files',
  external_emojis: 'use_external_emojis',
  use_slash_commands: 'use_application_commands',
  use_voice_activity: 'use_vad',
  video: 'stream',
  go_live: 'stream',
  create_invite: 'create_instant_invite',
  use_activities: 'use_embedded_activities',
};

const voiceOnlyPermissions = new Set([
  'connect',
  'speak',
  'stream',
  'use_vad',
  'priority_speaker',
  'mute_members',
  'deafen_members',
  'move_members',
  'request_to_speak',
  'use_soundboard',
  'use_external_sounds',
]);

// Permissions that only make sense on a role (server-wide), never on a channel overwrite.
const roleOnlyPermissions = new Set([
  'administrator',
  'view_audit_log',
  'view_guild_insights',
  'manage_guild',
  'kick_members',
  'ban_members',
  'moderate_members',
  'manage_nicknames',
  'change_nickname',
  'manage_guild_expressions',
  'create_guild_expressions',
]);

/**
 * Converts "Manage Roles", "manage-roles", "ManageRoles" or an alias into the
 * canonical snake_case template permission name.
 */
const normalizePermissionName = (permission) => {
  if (typeof permission !== 'string') {
    return '';
  }

  const snake = permission
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');

  if (snake === 'use_v_a_d') {
    return 'use_vad';
  }

  if (snake === 'send_t_t_s_messages') {
    return 'send_tts_messages';
  }

  return permissionAliases[snake] || snake;
};

const textOrForumPermissions = new Set([
  'send_messages',
  'manage_messages',
  'read_message_history',
  'mention_everyone',
  'attach_files',
  'embed_links',
]);

const isKnownPermission = (permission) => Object.prototype.hasOwnProperty.call(permissionMap, permission);

const mapChannelType = (type) => {
  if (!type || !Object.prototype.hasOwnProperty.call(channelTypeMap, type)) {
    return null;
  }

  return channelTypeMap[type];
};

const mapPermission = (permission) => {
  const normalized = normalizePermissionName(permission);

  if (!normalized || !isKnownPermission(normalized)) {
    return null;
  }

  return permissionMap[normalized];
};

const validatePermissionList = (permissions, pathLabel, channelType, errors, warnings) => {
  if (!Array.isArray(permissions)) {
    return 0;
  }

  let mappedCount = 0;

  permissions.forEach((permission) => {
    const normalized = normalizePermissionName(permission);

    if (!normalized || !isKnownPermission(normalized)) {
      errors.push(`${pathLabel} contains unknown permission "${permission}".`);
      return;
    }

    mappedCount += 1;

    const isOverwrite = channelType !== 'role';
    const isChannelOverwrite = isOverwrite && channelType !== 'category';

    if (isOverwrite && roleOnlyPermissions.has(normalized)) {
      warnings.push(`${pathLabel} uses server-wide permission "${normalized}" in a channel overwrite; it will be ignored.`);
      return;
    }

    if (isChannelOverwrite && voiceOnlyPermissions.has(normalized) && !isVoiceLikeType(channelType)) {
      warnings.push(`${pathLabel} uses voice permission "${normalized}" on ${channelType} channel.`);
    }

    if (isChannelOverwrite && textOrForumPermissions.has(normalized) && isVoiceLikeType(channelType)) {
      warnings.push(`${pathLabel} uses text/forum permission "${normalized}" on voice channel.`);
    }

    if (channelType === 'forum' && normalized === 'send_messages') {
      warnings.push(`${pathLabel} uses "send_messages" on forum channel; check whether forum posting behavior matches your intent.`);
    }
  });

  return mappedCount;
};

const analyzeTemplateMapping = (template) => {
  const errors = [];
  const warnings = [];

  let mappedChannelTypeCount = 0;
  let mappedPermissionCount = 0;

  (template.roles || []).forEach((role, roleIndex) => {
    mappedPermissionCount += validatePermissionList(
      role.permissions,
      `roles[${roleIndex}].permissions`,
      'role',
      errors,
      warnings,
    );
  });

  (template.categories || []).forEach((category, categoryIndex) => {
    (Array.isArray(category?.permissions) ? category.permissions : []).forEach((overwrite, overwriteIndex) => {
      ['allow', 'deny'].forEach((field) => {
        mappedPermissionCount += validatePermissionList(
          overwrite?.[field],
          `categories[${categoryIndex}].permissions[${overwriteIndex}].${field}`,
          'category',
          errors,
          warnings,
        );
      });
    });
  });

  (template.channels || []).forEach((channel, channelIndex) => {
    const mappedChannelType = mapChannelType(channel.type);

    if (mappedChannelType === null) {
      errors.push(`channels[${channelIndex}].type "${channel.type}" cannot be mapped to Discord.js.`);
    } else {
      mappedChannelTypeCount += 1;
    }

    (channel.permissions || []).forEach((overwrite, overwriteIndex) => {
      mappedPermissionCount += validatePermissionList(
        overwrite.allow,
        `channels[${channelIndex}].permissions[${overwriteIndex}].allow`,
        channel.type,
        errors,
        warnings,
      );

      mappedPermissionCount += validatePermissionList(
        overwrite.deny,
        `channels[${channelIndex}].permissions[${overwriteIndex}].deny`,
        channel.type,
        errors,
        warnings,
      );
    });
  });

  return {
    isValid: errors.length === 0,
    mappedChannelTypeCount,
    mappedPermissionCount,
    supportedChannelTypes: Object.keys(channelTypeMap),
    supportedPermissions: Object.keys(permissionMap),
    errors,
    warnings,
  };
};

module.exports = {
  channelTypeMap,
  permissionMap,
  supportedChannelTypes: Object.keys(channelTypeMap),
  supportedPermissions: Object.keys(permissionMap),
  mapChannelType,
  mapPermission,
  normalizePermissionName,
  roleOnlyPermissions,
  voiceOnlyPermissions,
  textOrForumPermissions,
  analyzeTemplateMapping,
  isVoiceLikeType,
};
