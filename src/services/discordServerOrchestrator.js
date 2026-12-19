const fs = require('node:fs');
const path = require('node:path');
const logger = require('../utils/logger');
const { buildDiscordPayloads } = require('./discordPayloadBuilder');
const { buildAutomodRules, buildOnboardingSpec, collectNativeRefs } = require('./nativeCommunity');

const debugDirectoryPath = path.join(process.cwd(), 'debug', 'execution-plans');

const isProduction = () => process.env.NODE_ENV === 'production';

const ensureDebugDirectory = () => {
  fs.mkdirSync(debugDirectoryPath, { recursive: true });
};

const textCapableChannelTypes = new Set([0, 5]);

const createPlaceholderMaps = (payloads) => ({
  rolePlaceholders: Object.fromEntries(
    payloads.roles.map((role) => [role.templateRoleId, `FUTURE_ROLE_${role.templateRoleId}`]),
  ),
  categoryPlaceholders: Object.fromEntries(
    payloads.categories.map((category) => [category.templateCategoryId, `FUTURE_CATEGORY_${category.templateCategoryId}`]),
  ),
  channelPlaceholders: Object.fromEntries(
    payloads.channels.map((channel) => [channel.templateChannelId, `FUTURE_CHANNEL_${channel.templateChannelId}`]),
  ),
});

const writeDebugPlan = (slug, plan) => {
  if (isProduction()) {
    return null;
  }

  ensureDebugDirectory();

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = path.join(debugDirectoryPath, `${slug}-${timestamp}.json`);
  fs.writeFileSync(filePath, JSON.stringify(plan, null, 2));
  return filePath;
};

const resolveOnboardingChannelRef = (template, payloads, warnings, errors) => {
  const compatibleChannels = payloads.channels.filter((channel) => (
    textCapableChannelTypes.has(channel.discordPayload.type)
  ));

  if (template.onboardingChannelId) {
    const explicitChannel = payloads.channels.find((channel) => channel.templateChannelId === template.onboardingChannelId);

    if (!explicitChannel) {
      warnings.push(`Onboarding channel "${template.onboardingChannelId}" is not defined in channels. Falling back to the first text-capable channel when available.`);
    } else if (!textCapableChannelTypes.has(explicitChannel.discordPayload.type)) {
      warnings.push(`Onboarding channel "${template.onboardingChannelId}" is not text-capable. Falling back to the first text-capable channel when available.`);
    } else {
      return explicitChannel.templateChannelId;
    }
  }

  if (compatibleChannels.length > 0) {
    return compatibleChannels[0].templateChannelId;
  }

  if (payloads.embeds.length > 0) {
    errors.push('Onboarding embeds require at least one text or announcement channel.');
  }

  return null;
};

const channelRefSettings = ['systemChannelId', 'rulesChannelId', 'publicUpdatesChannelId', 'afkChannelId'];

/**
 * Builds the optional final step that edits guild-level settings
 * (verification level, system/rules/AFK channels, ...). Template channel refs
 * are resolved to runtime IDs by the runner through dependsOn placeholders.
 */
const buildServerSettingsStep = (template, placeholders, warnings) => {
  const settings = template.settings;

  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return null;
  }

  const payload = {};
  const channelRefs = {};
  const dependsOn = [];

  ['serverName', 'verificationLevel', 'explicitContentFilter', 'defaultNotifications', 'afkTimeout', 'preferredLocale']
    .forEach((key) => {
      if (settings[key] !== undefined) {
        payload[key] = settings[key];
      }
    });

  channelRefSettings.forEach((key) => {
    const channelRef = settings[key];

    if (!channelRef) {
      return;
    }

    const channelPlaceholder = placeholders.channelPlaceholders[channelRef];

    if (!channelPlaceholder) {
      warnings.push(`settings.${key} references unknown channel "${channelRef}" and was ignored.`);
      return;
    }

    channelRefs[key] = channelRef;
    dependsOn.push(channelPlaceholder);
  });

  if (!Object.keys(payload).length && !Object.keys(channelRefs).length) {
    return null;
  }

  return {
    stepId: 'server-settings-1',
    action: 'apply_server_settings',
    templateRef: 'settings',
    payload: { ...payload, channelRefs },
    dependsOn,
  };
};

// Native AutoMod rules and onboarding. Unknown refs are reported here and
// skipped at run time, so they never block the build.
const buildNativeCommunitySteps = (template, placeholders, warnings) => {
  const automodRules = buildAutomodRules(template.automod, warnings);
  const onboarding = buildOnboardingSpec(template.onboarding, warnings);
  const { roleRefs, channelRefs } = collectNativeRefs({ automodRules, onboarding });

  roleRefs
    .filter((ref) => !placeholders.rolePlaceholders[ref])
    .forEach((ref) => warnings.push(`automod/onboarding references unknown role "${ref}"; it will be skipped.`));
  channelRefs
    .filter((ref) => !placeholders.channelPlaceholders[ref])
    .forEach((ref) => warnings.push(`automod/onboarding references unknown channel "${ref}"; it will be skipped.`));

  const steps = automodRules.map((rule) => ({
    stepId: `automod-${rule.key}`,
    action: 'create_automod_rule',
    templateRef: `automod.${rule.key}`,
    payload: rule,
    dependsOn: [],
  }));

  if (onboarding) {
    steps.push({
      stepId: 'onboarding-1',
      action: 'apply_onboarding',
      templateRef: 'onboarding',
      payload: onboarding,
      dependsOn: [],
    });
  }

  return steps;
};

const buildExecutionPlanFromPayloadResult = (payloadResult) => {
  const { payloads, template, summary, buildErrors, buildWarnings } = payloadResult;
  const placeholders = createPlaceholderMaps(payloads);
  const errors = [...buildErrors];
  const warnings = [...buildWarnings];
  const dependencies = [];

  const phase1Steps = payloads.roles.map((role, index) => ({
    stepId: `role-${index + 1}`,
    action: 'create_role',
    templateRef: role.templateRoleId,
    outputPlaceholder: placeholders.rolePlaceholders[role.templateRoleId],
    payload: role.discordPayload,
    dependsOn: [],
  }));

  // Overwrites are applied at creation time (no window where a private
  // channel is visible). Each create step therefore depends on the roles its
  // overwrites reference.
  const resolveOverwriteDependencies = (ownerLabel, overwrites, dependsOn) => (overwrites || []).filter((overwrite) => {
    const roleRef = overwrite.roleRef;

    if (!roleRef || roleRef === '@everyone') {
      return true;
    }

    const rolePlaceholder = placeholders.rolePlaceholders[roleRef];

    if (!rolePlaceholder) {
      warnings.push(`Overwrite on ${ownerLabel} references unresolved role "${roleRef}".`);
      return false;
    }

    if (!dependsOn.includes(rolePlaceholder)) {
      dependsOn.push(rolePlaceholder);
      dependencies.push(`Overwrite on ${ownerLabel} depends on role ${roleRef}.`);
    }

    return true;
  });

  const phase2Steps = payloads.categories.map((category, index) => {
    const dependsOn = [];
    const permissionOverwrites = resolveOverwriteDependencies(
      `category "${category.templateCategoryId}"`,
      category.discordPayload.permissionOverwrites,
      dependsOn,
    );

    return {
      stepId: `category-${index + 1}`,
      action: 'create_category',
      templateRef: category.templateCategoryId,
      outputPlaceholder: placeholders.categoryPlaceholders[category.templateCategoryId],
      payload: { ...category.discordPayload, permissionOverwrites },
      dependsOn,
    };
  });

  const phase3Steps = payloads.channels.map((channel, index) => {
    const dependsOn = [];

    if (channel.parentRef) {
      const categoryPlaceholder = placeholders.categoryPlaceholders[channel.parentRef];

      if (categoryPlaceholder) {
        dependsOn.push(categoryPlaceholder);
        dependencies.push(`Channel ${channel.templateChannelId} depends on category ${channel.parentRef}.`);
      } else {
        errors.push(`Channel "${channel.templateChannelId}" depends on missing category "${channel.parentRef}".`);
      }
    }

    const permissionOverwrites = resolveOverwriteDependencies(
      `channel "${channel.templateChannelId}"`,
      channel.discordPayload.permissionOverwrites,
      dependsOn,
    );

    return {
      stepId: `channel-${index + 1}`,
      action: 'create_channel',
      templateRef: channel.templateChannelId,
      outputPlaceholder: placeholders.channelPlaceholders[channel.templateChannelId],
      payload: { ...channel.discordPayload, permissionOverwrites },
      dependsOn,
    };
  });

  const defaultOnboardingChannelRef = resolveOnboardingChannelRef(template, payloads, warnings, errors);
  const textCapableChannelRefs = new Set(payloads.channels
    .filter((channel) => textCapableChannelTypes.has(channel.discordPayload.type))
    .map((channel) => channel.templateChannelId));

  const phase4Steps = [];

  payloads.embeds.forEach((embed, index) => {
    let targetChannelRef = defaultOnboardingChannelRef;

    if (embed.targetChannelRef) {
      if (textCapableChannelRefs.has(embed.targetChannelRef)) {
        targetChannelRef = embed.targetChannelRef;
      } else {
        warnings.push(`welcomeEmbeds[${index}].channelId "${embed.targetChannelRef}" is not a text channel of this template. Falling back to the onboarding channel.`);
      }
    }

    if (!targetChannelRef) {
      return;
    }

    const channelPlaceholder = placeholders.channelPlaceholders[targetChannelRef];

    phase4Steps.push({
      stepId: `onboarding-embed-${index + 1}`,
      action: 'publish_onboarding_embed',
      targetChannelRef,
      payload: embed.discordPayload,
      dependsOn: channelPlaceholder ? [channelPlaceholder] : [],
    });
    dependencies.push(`Onboarding embed ${index + 1} depends on channel ${targetChannelRef}.`);
  });

  const phase5Steps = [];
  const settingsStep = buildServerSettingsStep(template, placeholders, warnings);

  if (settingsStep) {
    phase5Steps.push(settingsStep);
  }

  const phases = [
    { name: 'Phase 1', label: 'Create Roles', steps: phase1Steps },
    { name: 'Phase 2', label: 'Create Categories', steps: phase2Steps },
    { name: 'Phase 3', label: 'Create Channels', steps: phase3Steps },
    { name: 'Phase 4', label: 'Publish Onboarding Embeds', steps: phase4Steps },
    { name: 'Phase 5', label: 'Apply Server Settings', steps: phase5Steps },
    { name: 'Phase 6', label: 'Configure AutoMod And Onboarding', steps: buildNativeCommunitySteps(template, placeholders, warnings) },
  ];

  const overwriteCount = [...phase2Steps, ...phase3Steps]
    .reduce((total, step) => total + (step.payload.permissionOverwrites || []).length, 0);

  const totalSteps = phases.reduce((total, phase) => total + phase.steps.length, 0);
  const status = errors.length ? 'blocked' : 'ready';

  const plan = {
    templateName: template.name,
    slug: payloadResult.slug,
    status,
    templateDiagnostics: payloadResult.templateDiagnostics || {
      normalizationWarnings: [],
      repairWarnings: [],
      validationWarnings: [],
    },
    summary: {
      ...summary,
      totalSteps,
      overwriteCount,
      phaseCount: phases.length,
    },
    placeholders,
    phases,
    dependencies,
    blockingErrors: errors,
    warnings,
  };

  const debugFilePath = writeDebugPlan(payloadResult.slug, plan);

  logger.info('Discord execution plan prepared', {
    template: payloadResult.slug,
    status,
    totalSteps,
    phases: phases.length,
    dependencies: dependencies.length,
    errors: errors.length,
    warnings: warnings.length,
    debugFile: Boolean(debugFilePath),
  });

  return {
    ok: true,
    slug: payloadResult.slug,
    template,
    payloads,
    templateDiagnostics: payloadResult.templateDiagnostics,
    plan,
    debugFilePath,
  };
};

const buildExecutionPlan = (slug, options = {}) => {
  const payloadResult = buildDiscordPayloads(slug, options);

  if (!payloadResult.ok) {
    return payloadResult;
  }

  return buildExecutionPlanFromPayloadResult(payloadResult);
};

module.exports = {
  buildExecutionPlan,
  buildExecutionPlanFromPayloadResult,
};
