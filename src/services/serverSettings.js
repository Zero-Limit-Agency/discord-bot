const {
  GuildDefaultMessageNotifications,
  GuildExplicitContentFilter,
  GuildVerificationLevel,
} = require('discord.js');

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const toCleanString = (value) => (typeof value === 'string' ? value.trim() : '');
const toKey = (value) => toCleanString(value).toLowerCase().replace(/[\s-]+/g, '_');

const verificationLevels = {
  none: GuildVerificationLevel.None,
  low: GuildVerificationLevel.Low,
  medium: GuildVerificationLevel.Medium,
  high: GuildVerificationLevel.High,
  very_high: GuildVerificationLevel.VeryHigh,
};

const explicitContentFilters = {
  disabled: GuildExplicitContentFilter.Disabled,
  members_without_roles: GuildExplicitContentFilter.MembersWithoutRoles,
  all_members: GuildExplicitContentFilter.AllMembers,
};

const defaultNotificationLevels = {
  all_messages: GuildDefaultMessageNotifications.AllMessages,
  only_mentions: GuildDefaultMessageNotifications.OnlyMentions,
};

const afkTimeouts = new Set([60, 300, 900, 1800, 3600]);
const channelRefKeys = ['systemChannelId', 'rulesChannelId', 'publicUpdatesChannelId', 'afkChannelId'];
const bindingChannelKeys = ['welcomeChannelId', 'statusChannelId', 'socialsChannelId', 'logsChannelId', 'transcriptsChannelId'];

const pickEnum = (settings, key, allowed, cleaned, warnings) => {
  if (settings[key] === undefined) {
    return;
  }

  const value = toKey(settings[key]);

  if (Object.prototype.hasOwnProperty.call(allowed, value)) {
    cleaned[key] = value;
    return;
  }

  warnings.push(`settings.${key} "${settings[key]}" is not supported (${Object.keys(allowed).join(', ')}) and was ignored.`);
};

/**
 * Cleans the optional template "settings" block. Invalid values are dropped
 * with a warning instead of blocking the whole template.
 */
const normalizeServerSettings = (settings, warnings = []) => {
  if (settings === undefined || settings === null) {
    return undefined;
  }

  if (!isPlainObject(settings)) {
    warnings.push('settings must be an object and was ignored.');
    return undefined;
  }

  const cleaned = {};

  if (settings.serverName !== undefined) {
    const serverName = toCleanString(settings.serverName);

    if (serverName.length >= 2 && serverName.length <= 100) {
      cleaned.serverName = serverName;
    } else {
      warnings.push('settings.serverName must contain 2 to 100 characters and was ignored.');
    }
  }

  pickEnum(settings, 'verificationLevel', verificationLevels, cleaned, warnings);
  pickEnum(settings, 'explicitContentFilter', explicitContentFilters, cleaned, warnings);
  pickEnum(settings, 'defaultNotifications', defaultNotificationLevels, cleaned, warnings);

  if (settings.afkTimeout !== undefined) {
    const afkTimeout = Number(settings.afkTimeout);

    if (afkTimeouts.has(afkTimeout)) {
      cleaned.afkTimeout = afkTimeout;
    } else {
      warnings.push(`settings.afkTimeout must be one of ${Array.from(afkTimeouts).join(', ')} seconds and was ignored.`);
    }
  }

  if (settings.preferredLocale !== undefined) {
    const locale = toCleanString(settings.preferredLocale);

    if (/^[a-z]{2}(-[A-Z]{2})?$/.test(locale)) {
      cleaned.preferredLocale = locale;
    } else {
      warnings.push(`settings.preferredLocale "${settings.preferredLocale}" is not a valid locale and was ignored.`);
    }
  }

  channelRefKeys.forEach((key) => {
    const channelRef = toCleanString(settings[key]);

    if (channelRef) {
      cleaned[key] = channelRef;
    }
  });

  return Object.keys(cleaned).length ? cleaned : undefined;
};

/**
 * Cleans the optional template "bindings" block, which tells the bot which
 * created channels/roles power its own features (welcome, status, staff...).
 */
const normalizeBindings = (bindings, warnings = []) => {
  if (bindings === undefined || bindings === null) {
    return undefined;
  }

  if (!isPlainObject(bindings)) {
    warnings.push('bindings must be an object and was ignored.');
    return undefined;
  }

  const cleaned = {};

  bindingChannelKeys.forEach((key) => {
    const channelRef = toCleanString(bindings[key]);

    if (channelRef) {
      cleaned[key] = channelRef;
    }
  });

  if (bindings.staffRoleIds !== undefined) {
    const staffRoleIds = (Array.isArray(bindings.staffRoleIds) ? bindings.staffRoleIds : [bindings.staffRoleIds])
      .map(toCleanString)
      .filter(Boolean);

    if (staffRoleIds.length) {
      cleaned.staffRoleIds = Array.from(new Set(staffRoleIds));
    }
  }

  return Object.keys(cleaned).length ? cleaned : undefined;
};

/**
 * Converts a cleaned settings payload (with channel refs already resolved to
 * runtime IDs) into the options object accepted by guild.edit().
 */
const toGuildEditOptions = (payload, resolvedChannelIds = {}, { isCommunity = false } = {}) => {
  const options = {};
  const skipped = [];

  if (payload.serverName) options.name = payload.serverName;
  if (payload.verificationLevel) options.verificationLevel = verificationLevels[payload.verificationLevel];
  if (payload.explicitContentFilter) options.explicitContentFilter = explicitContentFilters[payload.explicitContentFilter];
  if (payload.defaultNotifications) options.defaultMessageNotifications = defaultNotificationLevels[payload.defaultNotifications];
  if (payload.afkTimeout) options.afkTimeout = payload.afkTimeout;
  if (payload.preferredLocale) options.preferredLocale = payload.preferredLocale;

  if (resolvedChannelIds.systemChannelId) options.systemChannel = resolvedChannelIds.systemChannelId;
  if (resolvedChannelIds.afkChannelId) options.afkChannel = resolvedChannelIds.afkChannelId;

  ['rulesChannelId', 'publicUpdatesChannelId'].forEach((key) => {
    if (!resolvedChannelIds[key]) {
      return;
    }

    if (!isCommunity) {
      skipped.push(`${key} requires a Community server and was skipped.`);
      return;
    }

    options[key === 'rulesChannelId' ? 'rulesChannel' : 'publicUpdatesChannel'] = resolvedChannelIds[key];
  });

  return { options, skipped };
};

module.exports = {
  bindingChannelKeys,
  channelRefKeys,
  normalizeBindings,
  normalizeServerSettings,
  toGuildEditOptions,
};
