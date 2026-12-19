const fs = require('node:fs');
const path = require('node:path');
const {
  EmbedBuilder,
  OverwriteType,
  PermissionsBitField,
} = require('discord.js');
const { buildForumOptions } = require('./nativeCommunity');
const logger = require('../utils/logger');
const { loadTemplate } = require('./discordTemplateService');
const {
  analyzeTemplateMapping,
  mapChannelType,
  mapPermission,
  normalizePermissionName,
  roleOnlyPermissions,
  voiceOnlyPermissions,
  isVoiceLikeType,
} = require('./discordTemplateMapper');

const debugDirectoryPath = path.join(process.cwd(), 'debug', 'generated-payloads');

const isProduction = () => process.env.NODE_ENV === 'production';

const ensureDebugDirectory = () => {
  fs.mkdirSync(debugDirectoryPath, { recursive: true });
};

const normalizePermissionList = (permissions = []) => (Array.isArray(permissions) ? permissions : [])
  .filter((permission) => typeof permission === 'string')
  .map(normalizePermissionName)
  .filter(Boolean);

const textOnlyOnVoicePermissions = ['send_messages', 'manage_messages', 'read_message_history', 'attach_files', 'embed_links'];

const buildPermissionBitfield = (permissions, pathLabel, warnings, errors, channelType = null) => {
  const normalizedPermissions = normalizePermissionList(permissions);
  let bitfield = 0n;

  const isRole = channelType === 'role';
  const isCategory = channelType === 'category';

  normalizedPermissions.forEach((permission) => {
    if (!isRole && roleOnlyPermissions.has(permission)) {
      warnings.push(`${pathLabel} dropped server-wide permission "${permission}" from a channel overwrite.`);
      return;
    }

    if (isRole && ['connect', 'speak'].includes(permission)) {
      warnings.push(`${pathLabel} dropped voice-oriented permission "${permission}" outside a voice channel overwrite.`);
      return;
    }

    if (!isRole && !isCategory && channelType && !isVoiceLikeType(channelType) && voiceOnlyPermissions.has(permission)) {
      warnings.push(`${pathLabel} dropped voice-oriented permission "${permission}" outside a voice channel overwrite.`);
      return;
    }

    if (isVoiceLikeType(channelType) && textOnlyOnVoicePermissions.includes(permission)) {
      warnings.push(`${pathLabel} dropped text-oriented permission "${permission}" on a voice channel.`);
      return;
    }

    const mappedPermission = mapPermission(permission);

    if (mappedPermission === null) {
      errors.push(`${pathLabel} contains unknown permission "${permission}".`);
      return;
    }

    try {
      bitfield |= PermissionsBitField.resolve(mappedPermission);
    } catch (error) {
      warnings.push(`${pathLabel} could not resolve permission "${permission}".`);
    }

  });

  return bitfield;
};

const buildRolePayload = (role, index, warnings, errors) => {
  const internalId = role.id || role.key;
  const permissionBits = buildPermissionBitfield(
    role.permissions,
    `roles[${index}].permissions`,
    warnings,
    errors,
    'role',
  );

  return {
    templateRoleId: internalId,
    discordPayload: {
      name: role.name,
      color: role.color || undefined,
      hoist: role.hoist === true,
      mentionable: role.mentionable === true,
      permissions: permissionBits.toString(),
    },
  };
};

const buildOverwritePayload = (overwrite, pathLabel, channelType, roleIds, warnings, errors) => {
  const targetRef = String(overwrite?.target || '').trim();

  if (!targetRef) {
    errors.push(`${pathLabel}.target is required.`);
    return null;
  }

  if (targetRef !== '@everyone' && !roleIds.has(targetRef)) {
    warnings.push(`${pathLabel} dropped overwrite for missing role "${targetRef}".`);
    return null;
  }

  return {
    targetRef,
    discordPayload: {
      type: OverwriteType.Role,
      allow: buildPermissionBitfield(overwrite.allow, `${pathLabel}.allow`, warnings, errors, channelType).toString(),
      deny: buildPermissionBitfield(overwrite.deny, `${pathLabel}.deny`, warnings, errors, channelType).toString(),
    },
  };
};

/**
 * Merges category overwrites (inherited) with channel overwrites (explicit).
 * Channel bits win over category bits for the same target, mirroring how a
 * Discord admin would "sync then tweak" a channel.
 */
const mergeOverwrites = (inherited = [], explicit = []) => {
  const merged = new Map();

  inherited.forEach((overwrite) => {
    merged.set(overwrite.roleRef, {
      ...overwrite,
      allow: BigInt(overwrite.allow),
      deny: BigInt(overwrite.deny),
    });
  });

  explicit.forEach((overwrite) => {
    const allow = BigInt(overwrite.allow);
    const deny = BigInt(overwrite.deny);
    const current = merged.get(overwrite.roleRef);

    if (!current) {
      merged.set(overwrite.roleRef, { ...overwrite, allow, deny });
      return;
    }

    merged.set(overwrite.roleRef, {
      ...current,
      allow: (current.allow & ~deny) | allow,
      deny: (current.deny & ~allow) | deny,
    });
  });

  return Array.from(merged.values()).map((overwrite) => ({
    ...overwrite,
    allow: overwrite.allow.toString(),
    deny: overwrite.deny.toString(),
  }));
};

const toPlanOverwrite = (overwrite) => ({
  type: overwrite.discordPayload.type,
  allow: overwrite.discordPayload.allow,
  deny: overwrite.discordPayload.deny,
  roleRef: overwrite.targetRef,
});

const buildChannelPayload = (channel, index, roleIds, warnings, errors, categoryOverwritesById = new Map()) => {
  const internalId = channel.id || channel.key;
  const mappedType = mapChannelType(channel.type);

  if (mappedType === null) {
    errors.push(`channels[${index}].type "${channel.type}" cannot be converted to a Discord.js payload.`);
  }

  const permissionOverwrites = Array.isArray(channel.permissions)
    ? channel.permissions.map((overwrite, overwriteIndex) => buildOverwritePayload(
      overwrite,
      `channels[${index}].permissions[${overwriteIndex}]`,
      channel.type,
      roleIds,
      warnings,
      errors,
    )).filter(Boolean)
    : [];

  const explicitOverwrites = permissionOverwrites.map(toPlanOverwrite);
  const inheritedOverwrites = channel.syncWithCategory === false
    ? []
    : (categoryOverwritesById.get(channel.categoryId) || []);

  return {
    templateChannelId: internalId,
    parentRef: channel.categoryId || null,
    discordPayload: {
      name: channel.name,
      type: mappedType,
      topic: channel.topic || undefined,
      nsfw: channel.nsfw === true ? true : undefined,
      rateLimitPerUser: Number.isInteger(channel.slowmode) && channel.slowmode > 0
        ? Math.min(channel.slowmode, 21600)
        : undefined,
      userLimit: isVoiceLikeType(channel.type) && Number.isInteger(channel.userLimit) && channel.userLimit > 0
        ? Math.min(channel.userLimit, channel.type === 'stage' ? 10000 : 99)
        : undefined,
      parent: channel.categoryId || undefined,
      counter: channel.counter || undefined,
      separator: channel.separator || undefined,
      forum: buildForumOptions(channel, warnings, `channels[${index}]`),
      permissionOverwrites: mergeOverwrites(inheritedOverwrites, explicitOverwrites),
    },
  };
};

const buildCategoryPayload = (category, index, roleIds, warnings, errors) => {
  const permissionOverwrites = Array.isArray(category.permissions)
    ? category.permissions.map((overwrite, overwriteIndex) => buildOverwritePayload(
      overwrite,
      `categories[${index}].permissions[${overwriteIndex}]`,
      'category',
      roleIds,
      warnings,
      errors,
    )).filter(Boolean)
    : [];

  return {
    templateCategoryId: category.id || category.key,
    discordPayload: {
      name: category.name,
      position: Number.isInteger(category.position) ? category.position : undefined,
      permissionOverwrites: permissionOverwrites.map(toPlanOverwrite),
    },
  };
};

const buildEmbedPayload = (embed, index, warnings) => {
  const builder = new EmbedBuilder();

  if (embed.title) {
    builder.setTitle(embed.title);
  }

  if (embed.description) {
    builder.setDescription(embed.description);
  }

  if (embed.color) {
    builder.setColor(embed.color);
  }

  if (Array.isArray(embed.fields)) {
    const validFields = embed.fields
      .filter((field) => field && typeof field === 'object' && field.name && field.value)
      .map((field) => ({
        name: String(field.name),
        value: String(field.value),
        inline: field.inline === true,
      }));

    if (validFields.length) {
      builder.addFields(validFields);
    } else if (embed.fields.length) {
      warnings.push(`welcomeEmbeds[${index}].fields contains no valid fields.`);
    }
  }

  return {
    templateEmbedIndex: index + 1,
    targetChannelRef: typeof embed.channelId === 'string' && embed.channelId.trim() ? embed.channelId.trim() : null,
    discordPayload: builder.toJSON(),
  };
};

const writeDebugPayloads = (slug, payloads) => {
  if (isProduction()) {
    return null;
  }

  ensureDebugDirectory();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(debugDirectoryPath, `${slug}-${timestamp}.json`);
  fs.writeFileSync(filePath, JSON.stringify(payloads, null, 2));
  return filePath;
};

const buildDiscordPayloadsFromLoaded = (loaded) => {
  const mapping = analyzeTemplateMapping(loaded.template);

  if (!mapping.isValid) {
    logger.warn('Discord payload build blocked by mapping errors', {
      template: loaded.slug,
      errors: mapping.errors.length,
    });

    return {
      ok: false,
      code: 'INVALID_TEMPLATE_MAPPING',
      message: 'Template mapping is invalid.',
      errors: mapping.errors,
      warnings: mapping.warnings,
    };
  }

  const warnings = [
    ...loaded.validation.warnings,
    ...mapping.warnings,
  ];
  const errors = [];
  const roleIds = new Set(loaded.template.roles.map((role) => role.id || role.key).filter(Boolean));

  const rolePayloads = loaded.template.roles.map((role, index) => buildRolePayload(role, index, warnings, errors));
  const categoryPayloads = loaded.template.categories.map((category, index) => buildCategoryPayload(category, index, roleIds, warnings, errors));
  const categoryOverwritesById = new Map(categoryPayloads.map((category) => [
    category.templateCategoryId,
    category.discordPayload.permissionOverwrites,
  ]));
  const channelPayloads = loaded.template.channels.map((channel, index) => buildChannelPayload(
    channel,
    index,
    roleIds,
    warnings,
    errors,
    categoryOverwritesById,
  ));
  const embedPayloads = loaded.template.welcomeEmbeds.map((embed, index) => buildEmbedPayload(embed, index, warnings));

  const payloads = {
    roles: rolePayloads,
    categories: categoryPayloads,
    channels: channelPayloads,
    embeds: embedPayloads,
  };

  const debugFilePath = errors.length === 0 ? writeDebugPayloads(loaded.slug, payloads) : null;

  logger.info('Discord payloads prepared', {
    template: loaded.slug,
    roles: rolePayloads.length,
    categories: categoryPayloads.length,
    channels: channelPayloads.length,
    embeds: embedPayloads.length,
    warnings: warnings.length,
    errors: errors.length,
    debugFile: Boolean(debugFilePath),
  });

  if (errors.length) {
    return {
      ok: false,
      code: 'PAYLOAD_BUILD_FAILED',
      message: 'Discord payload build failed.',
      errors,
      warnings,
      slug: loaded.slug,
      template: loaded.template,
      templateDiagnostics: {
        normalizationWarnings: loaded.normalizationWarnings || [],
        repairWarnings: loaded.repairWarnings || [],
        validationWarnings: loaded.validation.warnings,
      },
      payloads,
      summary: {
        rolePayloadCount: rolePayloads.length,
        categoryPayloadCount: categoryPayloads.length,
        channelPayloadCount: channelPayloads.length,
        embedPayloadCount: embedPayloads.length,
      },
      buildErrors: errors,
      buildWarnings: warnings,
      mapping,
      debugFilePath: null,
    };
  }

  return {
    ok: true,
    slug: loaded.slug,
    template: loaded.template,
    templateDiagnostics: {
      normalizationWarnings: loaded.normalizationWarnings || [],
      repairWarnings: loaded.repairWarnings || [],
      validationWarnings: loaded.validation.warnings,
    },
    payloads,
    summary: {
      rolePayloadCount: rolePayloads.length,
      categoryPayloadCount: categoryPayloads.length,
      channelPayloadCount: channelPayloads.length,
      embedPayloadCount: embedPayloads.length,
    },
    buildErrors: errors,
    buildWarnings: warnings,
    mapping,
    debugFilePath,
  };
};

const buildDiscordPayloads = (slug, options = {}) => {
  const loaded = loadTemplate(slug, options);

  if (!loaded.ok) {
    return loaded;
  }

  return buildDiscordPayloadsFromLoaded(loaded);
};

module.exports = {
  mergeOverwrites,
  buildDiscordPayloads,
  buildDiscordPayloadsFromLoaded,
};
