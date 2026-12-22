const { PermissionsBitField } = require('discord.js');
const logger = require('../utils/logger');
const { executeDryRun, executeLiveRunFromPlan } = require('./discordTemplateRunner');
const {
  createLiveDiscordExecutionAdapter,
  validateLiveExecutionPreflight,
} = require('./executionAdapters/discordLiveExecutionAdapter');
const { executeGuildReset, planGuildReset } = require('./guildResetService');
const { saveGuildSetup } = require('./guildSetupStore');
const { seedGuildProfileFromTemplate } = require('./guildProfileStore');
const { listTemplateFeatures } = require('./serverFeatures');
const { publishFeaturePanels } = require('./featurePanels');
const { refreshGuildCounters } = require('./counterService');

/*
 * One place for the full "build a server from a template" flow, shared by
 * /server setup and /template-create:
 *   template -> dry-run -> bot checks -> (reset plan) -> live preflight
 *   -> (reset) -> live run with rollback -> save created IDs and bindings.
 */

const basePermissions = [
  ['ManageRoles', PermissionsBitField.Flags.ManageRoles],
  ['ManageChannels', PermissionsBitField.Flags.ManageChannels],
  ['ViewChannel', PermissionsBitField.Flags.ViewChannel],
  ['SendMessages', PermissionsBitField.Flags.SendMessages],
  ['EmbedLinks', PermissionsBitField.Flags.EmbedLinks],
];

const getPlanSteps = (planResult) => (planResult?.plan?.phases || []).flatMap((phase) => phase.steps || []);

const summarizePlan = (planResult) => {
  const steps = getPlanSteps(planResult);
  const count = (action) => steps.filter((step) => step.action === action).length;

  const features = listTemplateFeatures(planResult?.template);

  return {
    counters: features.counters.length,
    tempVoiceHubs: features.tempVoiceHubs.length,
    ticketPanels: features.ticketPanels.length,
    rolePanels: features.rolePanels.length,
    roles: count('create_role'),
    categories: count('create_category'),
    channels: count('create_channel'),
    embeds: count('publish_onboarding_embed'),
    settings: count('apply_server_settings') > 0,
    automodRules: count('create_automod_rule'),
    onboarding: count('apply_onboarding') > 0,
    forumsWithOptions: steps.filter((step) => step.action === 'create_channel' && step.payload?.forum).length,
    overwrites: planResult?.plan?.summary?.overwriteCount || 0,
    totalSteps: steps.length,
  };
};

const resolveBotMember = async (guild) => guild?.members?.me || guild?.members?.fetchMe?.().catch(() => null) || null;

const findMissingBotPermissions = (botMember, planResult) => {
  const permissions = botMember?.permissions;

  if (!permissions) {
    return basePermissions.map(([name]) => name);
  }

  const missing = basePermissions
    .filter(([, flag]) => !permissions.has(flag))
    .map(([name]) => name);

  const summary = summarizePlan(planResult);

  if ((summary.settings || summary.automodRules || summary.onboarding) && !permissions.has(PermissionsBitField.Flags.ManageGuild)) {
    missing.push('ManageGuild');
  }

  if (summary.tempVoiceHubs && !permissions.has(PermissionsBitField.Flags.MoveMembers)) {
    missing.push('MoveMembers');
  }

  return missing;
};

/**
 * Validates a template and everything that can be checked before touching
 * the server. Does not modify Discord.
 */
const prepareServerSetup = async ({
  guild,
  templateSlug,
  reset = false,
  keepChannelIds = [],
  style = null,
  theme = null,
  liveFeatures = true,
}) => {
  const dryRunResult = await executeDryRun(templateSlug, undefined, { style, theme, liveFeatures });

  if (!dryRunResult.ok) {
    return {
      ok: false,
      stage: 'template',
      errors: dryRunResult.errors || [dryRunResult.message || 'Template could not be prepared.'],
      warnings: dryRunResult.warnings || [],
    };
  }

  if (dryRunResult.dryRun.finalStatus !== 'success') {
    return {
      ok: false,
      stage: 'dry-run',
      errors: ['The simulated run did not complete successfully.', ...(dryRunResult.dryRun.blockingErrors || [])],
      warnings: dryRunResult.dryRun.warnings || [],
      planResult: dryRunResult,
    };
  }

  const botMember = await resolveBotMember(guild);
  const missingPermissions = findMissingBotPermissions(botMember, dryRunResult);

  if (missingPermissions.length) {
    return {
      ok: false,
      stage: 'bot-permissions',
      errors: [`The bot is missing required permissions: ${missingPermissions.join(', ')}.`],
      warnings: [],
      planResult: dryRunResult,
    };
  }

  let resetPlan = null;

  if (reset) {
    resetPlan = planGuildReset(guild, { keepChannelIds });

    if (!resetPlan.ok) {
      return {
        ok: false,
        stage: 'reset',
        errors: resetPlan.errors,
        warnings: [],
        planResult: dryRunResult,
      };
    }
  }

  const preflight = await validateLiveExecutionPreflight(guild, dryRunResult, {
    ignoredChannelIds: resetPlan ? resetPlan.toDelete.map((channel) => channel.id) : [],
  });

  if (!preflight.ok) {
    return {
      ok: false,
      stage: 'preflight',
      errors: preflight.errors,
      warnings: preflight.warnings,
      planResult: dryRunResult,
    };
  }

  return {
    ok: true,
    planResult: dryRunResult,
    theme: theme || null,
    liveFeatures: liveFeatures !== false,
    resetPlan,
    summary: summarizePlan(dryRunResult),
    warnings: [
      ...(dryRunResult.plan.warnings || []),
      ...(preflight.warnings || []),
    ],
  };
};

/**
 * Executes a prepared setup on the live server.
 */
const runServerSetup = async ({
  guild,
  prepared,
  rollbackOnFailure = true,
  userId = null,
  onProgress = null,
}) => {
  if (require('./guildSetupStore').readGuildSetup(guild.id) || require('./guildTemplateStore').readGuildTemplate(guild.id)) throw new Error('Ce serveur est déjà configuré.');
  const totalSteps = prepared.summary.totalSteps;
  let resetResult = null;

  if (prepared.resetPlan && prepared.resetPlan.toDelete.length) {
    if (typeof onProgress === 'function') {
      await onProgress({ stage: 'reset', done: 0, total: totalSteps, label: 'Nettoyage des salons par défaut' });
    }

    resetResult = await executeGuildReset(prepared.resetPlan);
  }

  let done = 0;
  const liveRunResult = await executeLiveRunFromPlan(
    prepared.planResult,
    createLiveDiscordExecutionAdapter(guild),
    {
      rollbackOnFailure,
      onStep: async ({ phase }) => {
        done += 1;

        if (typeof onProgress === 'function') {
          await onProgress({ stage: 'build', done, total: totalSteps, label: phase.label });
        }
      },
    },
  );

  if (!liveRunResult.ok) {
    return {
      ok: false,
      errors: liveRunResult.errors || [liveRunResult.message || 'The live run could not start.'],
      warnings: liveRunResult.warnings || [],
      resetResult,
    };
  }

  const run = liveRunResult.liveRun;
  let setupSave = null;

  if (['success', 'partial'].includes(run.finalStatus) && guild?.id) {
    await require('./store').refresh();
    if (require('./guildSetupStore').readGuildSetup(guild.id) || require('./guildTemplateStore').readGuildTemplate(guild.id)) {
      throw new Error('Configuration créée pendant la construction. Enregistrement annulé. Vérifie les ressources créées.');
    }
    setupSave = saveGuildSetup({
      guildId: guild.id,
      templateSlug: prepared.planResult.slug,
      templateName: prepared.planResult.template.name,
      runtimeRefs: run.runtimeRefs,
      bindings: prepared.planResult.template.bindings,
      createdBy: userId,
      template: prepared.planResult.template,
    });
  }

  if (setupSave?.ok) {
    await require('./store').flush(guild.id);
    // The server's own look (color, footer, welcome) comes from the template
    // and its theme; a theme chosen now replaces the previous color.
    seedGuildProfileFromTemplate(guild.id, prepared.planResult.template, userId, {
      overwriteColor: false,
    });
  }

  const featureWarnings = [];

  // Structure only: nothing to post or refresh, the bot can leave afterwards.
  if (setupSave?.ok && setupSave.record.liveFeatures !== false) {
    const panels = await publishFeaturePanels(guild, setupSave.record.features).catch((error) => ({
      posted: 0,
      warnings: [`Panels could not be posted: ${error.message}`],
    }));
    featureWarnings.push(...panels.warnings);
    await refreshGuildCounters(guild).catch((error) => {
      featureWarnings.push(`Counters could not be refreshed: ${error.message}`);
    });
  }

  const stepWarnings = run.phases
    .flatMap((phase) => phase.steps)
    .flatMap((step) => step.warnings || []);
  const stepErrors = run.phases
    .flatMap((phase) => phase.steps)
    .flatMap((step) => step.errors || []);

  logger.info('Server setup finished', {
    guildId: guild?.id,
    template: prepared.planResult.slug,
    status: run.finalStatus,
    created: run.summary.successCount,
    failed: run.summary.failedCount,
    rolledBack: run.rollback?.attempted ? run.rollback.results.length : 0,
  });

  return {
    ok: true,
    run,
    resetResult,
    setupSave,
    warnings: [...prepared.warnings, ...stepWarnings, ...featureWarnings],
    errors: stepErrors,
    debugFilePath: liveRunResult.debugFilePath,
  };
};

module.exports = {
  findMissingBotPermissions,
  prepareServerSetup,
  runServerSetup,
  summarizePlan,
};
