const { ChannelType, OverwriteType, PermissionsBitField } = require('discord.js');
const { toGuildEditOptions } = require('../serverSettings');
const { forumFlags, toAutomodRulePayload, toForumCreateOptions, toOnboardingPayload } = require('../nativeCommunity');

const communityOnlyChannelTypes = new Set([ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildStageVoice]);
const voiceLikeChannelTypes = new Set([ChannelType.GuildVoice, ChannelType.GuildStageVoice]);

// Without Community, stage channels fall back to voice, the rest to text.
const communityFallbackType = (type) => (type === ChannelType.GuildStageVoice ? ChannelType.GuildVoice : ChannelType.GuildText);

const counterValue = (guild, kind) => {
  switch (kind) {
    case 'boosts':
      return guild?.premiumSubscriptionCount || 0;
    case 'voice':
    case 'online':
      return 0;
    default:
      return guild?.memberCount || 0;
  }
};
const isCommunityGuild = (guild) => Array.isArray(guild?.features) && guild.features.includes('COMMUNITY');

const asBigInt = (value) => {
  const parsed = BigInt(value || '0');

  if (parsed < 0n) {
    throw new Error('Permission bitfield cannot be negative.');
  }

  return parsed;
};

const normalizeName = (value) => String(value || '').trim().toLowerCase();

const findDuplicateNames = (names) => {
  const seen = new Set();
  const duplicates = new Set();

  names.map(normalizeName).filter(Boolean).forEach((name) => {
    if (seen.has(name)) {
      duplicates.add(name);
    }
    seen.add(name);
  });

  return Array.from(duplicates);
};

const DISCORD_MAX_ROLES = 250;
const DISCORD_MAX_CHANNELS = 500;

const describePermissionBits = (bits) => new PermissionsBitField(bits).toArray();

/**
 * Discord refuses to let a bot grant a permission it does not have itself
 * (error 50013), both on roles and on channel overwrites.
 */
const findUngrantablePermissions = (botMember, steps) => {
  const botPermissions = botMember?.permissions;

  if (!botPermissions || botPermissions.has(PermissionsBitField.Flags.Administrator)) {
    return [];
  }

  let requested = 0n;

  steps.forEach((step) => {
    if (step.action === 'create_role') {
      requested |= asBigInt(step.payload?.permissions);
    }

    (step.payload?.permissionOverwrites || []).forEach((overwrite) => {
      requested |= asBigInt(overwrite.allow);
      requested |= asBigInt(overwrite.deny);
    });
  });

  return describePermissionBits(requested & ~botPermissions.bitfield);
};

const validateLiveExecutionPreflight = async (guild, executionPlanResult, preflightOptions = {}) => {
  const ignoredChannelIds = new Set(preflightOptions.ignoredChannelIds || []);
  const errors = [];
  const warnings = [];
  const plan = executionPlanResult?.plan;

  if (!guild?.roles?.cache || !guild?.channels?.cache) {
    errors.push('Discord guild roles or channels are not available for preflight.');
  }

  if (!plan || plan.status !== 'ready') {
    errors.push('The execution plan is not ready.');
  }

  if (!errors.length) {
    try {
      if (typeof guild.roles.fetch === 'function') {
        await guild.roles.fetch();
      }

      if (typeof guild.channels.fetch === 'function') {
        await guild.channels.fetch();
      }
    } catch (error) {
      errors.push(`Discord state could not be refreshed for preflight: ${error.message || 'unknown error'}`);
    }
  }

  if (errors.length) {
    return { ok: false, errors, warnings };
  }

  const steps = plan.phases.flatMap((phase) => phase.steps || []);
  const roleNames = steps.filter((step) => step.action === 'create_role').map((step) => step.payload?.name);
  const categoryNames = steps.filter((step) => step.action === 'create_category').map((step) => step.payload?.name);
  // Separators share the same name on purpose, so they are left out of the name checks.
  const channelNames = steps
    .filter((step) => step.action === 'create_channel' && !step.payload?.separator)
    .map((step) => step.payload?.name);
  const existingRoles = new Set(Array.from(guild.roles.cache.values()).map((role) => normalizeName(role?.name)).filter(Boolean));
  const remainingChannels = Array.from(guild.channels.cache.values())
    .filter((channel) => channel && !ignoredChannelIds.has(channel.id));
  const existingCategories = new Set(remainingChannels
    .filter((channel) => channel?.type === ChannelType.GuildCategory)
    .map((channel) => normalizeName(channel?.name))
    .filter(Boolean));
  const existingChannels = new Set(remainingChannels
    .filter((channel) => channel?.type !== ChannelType.GuildCategory)
    .map((channel) => normalizeName(channel?.name))
    .filter(Boolean));

  findDuplicateNames(roleNames).forEach((name) => errors.push(`The plan contains duplicate role name "${name}".`));
  findDuplicateNames(categoryNames).forEach((name) => errors.push(`The plan contains duplicate category name "${name}".`));
  findDuplicateNames(channelNames).forEach((name) => errors.push(`The plan contains duplicate channel name "${name}".`));

  roleNames.map(normalizeName).filter(Boolean).forEach((name) => {
    if (existingRoles.has(name)) {
      errors.push(`Role "${name}" already exists. Live creation will not overwrite or duplicate it.`);
    }
  });
  categoryNames.map(normalizeName).filter(Boolean).forEach((name) => {
    if (existingCategories.has(name)) {
      errors.push(`Category "${name}" already exists. Live creation will not overwrite or duplicate it.`);
    }
  });
  channelNames.map(normalizeName).filter(Boolean).forEach((name) => {
    if (existingChannels.has(name)) {
      errors.push(`Channel "${name}" already exists. Live creation will not overwrite or duplicate it.`);
    }
  });

  if (!steps.length) {
    errors.push('The execution plan contains no actions.');
  }

  const botMember = guild.members?.me || null;
  const ungrantable = findUngrantablePermissions(botMember, steps);

  if (ungrantable.length) {
    errors.push(`The bot cannot grant permissions it does not have: ${ungrantable.join(', ')}. Give the bot these permissions (or Administrator) and retry.`);
  }

  if (guild.roles.cache.size + roleNames.length > DISCORD_MAX_ROLES) {
    errors.push(`The server would exceed Discord's limit of ${DISCORD_MAX_ROLES} roles.`);
  }

  if (remainingChannels.length + categoryNames.length + channelNames.length > DISCORD_MAX_CHANNELS) {
    errors.push(`The server would exceed Discord's limit of ${DISCORD_MAX_CHANNELS} channels.`);
  }

  const communityOnlyCount = steps
    .filter((step) => step.action === 'create_channel' && communityOnlyChannelTypes.has(step.payload?.type))
    .length;

  if (communityOnlyCount && !isCommunityGuild(guild)) {
    warnings.push(`${communityOnlyCount} announcement/forum/stage channel(s) will be downgraded (to text, or to voice for stages) because Community is not enabled on this server.`);
  }

  if (steps.some((step) => step.action === 'apply_onboarding') && !isCommunityGuild(guild)) {
    warnings.push('Onboarding needs a Community server: it will be skipped. Enable Community (Server Settings → Enable Community) before the setup to get it.');
  }

  if (steps.some((step) => step.action === 'create_automod_rule')
    && botMember?.permissions && !botMember.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
    warnings.push('The bot lacks Manage Server: AutoMod rules will fail.');
  }

  const settingsStep = steps.find((step) => step.action === 'apply_server_settings');

  if (settingsStep && botMember?.permissions && !botMember.permissions.has(PermissionsBitField.Flags.ManageGuild)) {
    warnings.push('The bot lacks Manage Server: server settings (verification level, system channel...) will fail.');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      roleCount: roleNames.length,
      categoryCount: categoryNames.length,
      channelCount: channelNames.length,
      totalSteps: steps.length,
    },
  };
};

const formatDiscordApiError = (action, error) => {
  const code = error?.code ? ` code=${error.code}` : '';
  const status = error?.status ? ` status=${error.status}` : '';
  const message = error?.message || 'Unknown Discord API error.';
  return `${action} failed:${code}${status} ${message}`.trim();
};

const buildPermissionOverwriteOptions = (allowValue, denyValue) => {
  const options = {};
  const allowed = new PermissionsBitField(asBigInt(allowValue));
  const denied = new PermissionsBitField(asBigInt(denyValue));

  allowed.toArray().forEach((permission) => {
    options[permission] = true;
  });
  denied.toArray().forEach((permission) => {
    options[permission] = false;
  });

  return options;
};

/**
 * Converts resolved plan overwrites into the array accepted by
 * guild.channels.create({ permissionOverwrites }).
 */
const toCreateOverwrites = (guild, resolvedOverwrites = []) => {
  const overwrites = [];
  const unresolved = [];

  resolvedOverwrites.forEach((overwrite) => {
    const id = overwrite.roleRef === '@everyone' ? guild.roles.everyone.id : overwrite.roleId;

    if (!id) {
      unresolved.push(overwrite.roleRef);
      return;
    }

    overwrites.push({
      id,
      type: OverwriteType.Role,
      allow: new PermissionsBitField(asBigInt(overwrite.allow)),
      deny: new PermissionsBitField(asBigInt(overwrite.deny)),
    });
  });

  return { overwrites, unresolved };
};

const createLiveDiscordExecutionAdapter = (guild) => ({
  async createRole({ templateRef, payload }) {
    try {
      const createdRole = await guild.roles.create({
        name: payload.name,
        // discord.js 14.21+ deprecates `color` in favour of `colors`.
        colors: payload.color ? { primaryColor: payload.color } : undefined,
        hoist: payload.hoist,
        mentionable: payload.mentionable,
        permissions: new PermissionsBitField(asBigInt(payload.permissions)),
        reason: `Template creation: role ${templateRef}`,
      });

      return {
        ok: true,
        action: 'createRole',
        templateRef,
        runtimeId: createdRole.id,
      };
    } catch (error) {
      return {
        ok: false,
        error: formatDiscordApiError(`Role "${templateRef}" creation`, error),
      };
    }
  },

  async createCategory({ templateRef, payload, resolvedOverwrites = [] }) {
    try {
      const { overwrites, unresolved } = toCreateOverwrites(guild, resolvedOverwrites);

      if (unresolved.length) {
        return {
          ok: false,
          error: `Category "${templateRef}" references unresolved roles: ${unresolved.join(', ')}.`,
        };
      }

      const createdCategory = await require('../maintenanceService').createTemplateChannel(guild, {
        name: payload.name,
        type: ChannelType.GuildCategory,
        position: payload.position,
        permissionOverwrites: overwrites,
        reason: `Template creation: category ${templateRef}`,
      });

      return {
        ok: true,
        action: 'createCategory',
        templateRef,
        runtimeId: createdCategory.id,
      };
    } catch (error) {
      return {
        ok: false,
        error: formatDiscordApiError(`Category "${templateRef}" creation`, error),
      };
    }
  },

  async createChannel({
    templateRef,
    payload,
    resolvedParentId,
    resolvedOverwrites = [],
  }) {
    try {
      const warnings = [];
      const { overwrites, unresolved } = toCreateOverwrites(guild, resolvedOverwrites);

      if (unresolved.length) {
        return {
          ok: false,
          error: `Channel "${templateRef}" references unresolved roles: ${unresolved.join(', ')}.`,
        };
      }

      let type = payload.type;

      if (communityOnlyChannelTypes.has(type) && !isCommunityGuild(guild)) {
        type = communityFallbackType(type);
        warnings.push(`Channel "${templateRef}" was created as a ${type === ChannelType.GuildVoice ? 'voice' : 'text'} channel because announcement/forum/stage channels require a Community server.`);
      }

      const isVoiceLike = voiceLikeChannelTypes.has(type);
      const name = String(payload.name || '').replace(/\{count\}/g, String(counterValue(guild, payload.counter)));

      const createdChannel = await require('../maintenanceService').createTemplateChannel(guild, {
        name,
        type,
        topic: isVoiceLike ? undefined : payload.topic,
        nsfw: payload.nsfw,
        rateLimitPerUser: isVoiceLike ? undefined : payload.rateLimitPerUser,
        userLimit: isVoiceLike ? payload.userLimit : undefined,
        parent: resolvedParentId || undefined,
        permissionOverwrites: overwrites,
        ...(type === ChannelType.GuildForum ? toForumCreateOptions(payload.forum) : {}),
        reason: `Template creation: channel ${templateRef}`,
      });

      if (type === ChannelType.GuildForum && forumFlags(payload.forum)) {
        // Channel flags cannot be set at creation time.
        await createdChannel.edit({ flags: forumFlags(payload.forum), reason: `Template creation: forum ${templateRef}` })
          .catch((error) => warnings.push(`Forum "${templateRef}" was created but "tag required" could not be set: ${error.message}`));
      }

      return {
        ok: true,
        action: 'createChannel',
        templateRef,
        runtimeId: createdChannel.id,
        warnings,
      };
    } catch (error) {
      return {
        ok: false,
        error: formatDiscordApiError(`Channel "${templateRef}" creation`, error),
      };
    }
  },

  async applyPermissionOverwrite({
    targetChannelRef,
    roleRef,
    payload,
    resolvedChannelId,
    resolvedRoleId,
  }) {
    try {
      const channel = guild.channels.cache.get(resolvedChannelId) || await guild.channels.fetch(resolvedChannelId);

      if (!channel) {
        return {
          ok: false,
          error: `Created channel for overwrite "${targetChannelRef}" could not be found.`,
        };
      }

      const overwriteTarget = roleRef === '@everyone' ? guild.roles.everyone.id : resolvedRoleId;

      if (!overwriteTarget) {
        return {
          ok: false,
          error: `Overwrite target "${roleRef}" could not be resolved.`,
        };
      }

      await channel.permissionOverwrites.create(overwriteTarget, buildPermissionOverwriteOptions(
        payload.allow,
        payload.deny,
      ), {
        type: OverwriteType.Role,
        reason: `Template creation: overwrite for ${targetChannelRef}`,
      });

      return {
        ok: true,
        action: 'applyPermissionOverwrite',
        runtimeId: `${resolvedChannelId}:${overwriteTarget}`,
      };
    } catch (error) {
      return {
        ok: false,
        error: formatDiscordApiError(`Permission overwrite on "${targetChannelRef}"`, error),
      };
    }
  },

  async postOnboardingEmbed({ targetChannelRef, payload, resolvedChannelId }) {
    try {
      if (!resolvedChannelId) {
        return {
          ok: false,
          error: `Onboarding embed target "${targetChannelRef || 'unknown'}" could not be resolved.`,
        };
      }

      const channel = guild.channels.cache.get(resolvedChannelId) || await guild.channels.fetch(resolvedChannelId);

      if (!channel || !channel.isTextBased() || typeof channel.send !== 'function') {
        return {
          ok: false,
          error: `Onboarding embed target "${targetChannelRef}" is not a writable text channel.`,
        };
      }

      const sentMessage = await channel.send({
        embeds: [payload],
      });

      return {
        ok: true,
        action: 'postOnboardingEmbed',
        runtimeId: sentMessage.id,
      };
    } catch (error) {
      return {
        ok: false,
        error: formatDiscordApiError(`Onboarding embed post on "${targetChannelRef || 'unknown'}"`, error),
      };
    }
  },

  async applyServerSettings({ payload, resolvedChannelIds = {} }) {
    try {
      const { options, skipped } = toGuildEditOptions(payload, resolvedChannelIds, {
        isCommunity: isCommunityGuild(guild),
      });

      if (!Object.keys(options).length) {
        return {
          ok: true,
          action: 'applyServerSettings',
          runtimeId: guild.id,
          warnings: skipped,
        };
      }

      await guild.edit({
        ...options,
        reason: 'Template creation: server settings',
      });

      return {
        ok: true,
        action: 'applyServerSettings',
        runtimeId: guild.id,
        warnings: skipped,
      };
    } catch (error) {
      return {
        ok: false,
        error: formatDiscordApiError('Server settings update', error),
      };
    }
  },

  async createAutoModRule({ templateRef, payload, resolveRole, resolveChannel }) {
    try {
      const rule = await guild.autoModerationRules.create({
        ...toAutomodRulePayload(payload, resolveRole, resolveChannel),
        reason: `Template creation: AutoMod ${templateRef}`,
      });

      return { ok: true, action: 'createAutoModRule', runtimeId: rule.id };
    } catch (error) {
      return {
        ok: false,
        error: formatDiscordApiError(`AutoMod rule "${payload?.name || templateRef}"`, error),
      };
    }
  },

  async applyOnboarding({ payload, resolveRole, resolveChannel }) {
    if (!isCommunityGuild(guild)) {
      return {
        ok: true,
        action: 'applyOnboarding',
        runtimeId: null,
        warnings: ['Onboarding skipped: Community is not enabled on this server.'],
      };
    }

    const onboarding = toOnboardingPayload(payload, ref => {
      const id = resolveRole(ref);
      if (!require('../rolePanelService').isSelfAssignable(guild.roles.cache.get(id))) {
        throw new Error('Rôle non autorisé dans le parcours d’accueil.');
      }
      return id;
    }, resolveChannel);

    try {
      await guild.editOnboarding({ ...onboarding, reason: 'Template creation: onboarding' });
      return { ok: true, action: 'applyOnboarding', runtimeId: guild.id };
    } catch (error) {
      // Discord refuses to enable onboarding until its requirements are met
      // (enough default channels members can write in). Save it disabled so
      // the owner only has to switch it on.
      try {
        await guild.editOnboarding({ ...onboarding, enabled: false, reason: 'Template creation: onboarding (disabled)' });
        return {
          ok: true,
          action: 'applyOnboarding',
          runtimeId: guild.id,
          warnings: [`Onboarding saved but not enabled: ${error.message}. Finish it in Server Settings → Onboarding.`],
        };
      } catch (retryError) {
        return { ok: false, error: formatDiscordApiError('Onboarding', retryError) };
      }
    }
  },

  async deleteResource({ kind, id, templateRef }) {
    try {
      if (kind === 'role') {
        const role = guild.roles.cache.get(id) || await guild.roles.fetch(id).catch(() => null);

        if (role) {
          await role.delete(`Template rollback: role ${templateRef || id}`);
        }

        return { ok: true };
      }

      if (kind === 'channel' || kind === 'category') {
        const channel = guild.channels.cache.get(id) || await guild.channels.fetch(id).catch(() => null);

        if (channel) {
          await channel.delete(`Template rollback: ${kind} ${templateRef || id}`);
        }

        return { ok: true };
      }

      return { ok: false, error: `Unsupported resource kind "${kind}".` };
    } catch (error) {
      return {
        ok: false,
        error: formatDiscordApiError(`Rollback of ${kind} "${templateRef || id}"`, error),
      };
    }
  },
});

module.exports = {
  findUngrantablePermissions,
  toCreateOverwrites,
  buildPermissionOverwriteOptions,
  createLiveDiscordExecutionAdapter,
  validateLiveExecutionPreflight,
};
