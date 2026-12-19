/*
 * Offline checks for the server builder engine: permissions vocabulary,
 * category inheritance, creation-time overwrites, Community fallback,
 * rollback, server settings and live preflight. No Discord API calls.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChannelType, PermissionsBitField } = require('discord.js');

process.env.NODE_ENV = 'production';
// Isolated data directory so the checks never touch real .data state.
const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zla-server-builder-'));
process.env.DATA_DIR = testDataDir;

const { prepareTemplate, listTemplates, loadTemplate } = require('../src/services/discordTemplateService');
const { buildDiscordPayloadsFromLoaded } = require('../src/services/discordPayloadBuilder');
const { buildExecutionPlanFromPayloadResult } = require('../src/services/discordServerOrchestrator');
const { executeTemplateRunFromPlan } = require('../src/services/discordTemplateRunner');
const mockAdapter = require('../src/services/executionAdapters/mockDiscordExecutionAdapter');
const {
  createLiveDiscordExecutionAdapter,
  validateLiveExecutionPreflight,
} = require('../src/services/executionAdapters/discordLiveExecutionAdapter');
const { normalizePermissionName, mapPermission } = require('../src/services/discordTemplateMapper');
const { toGuildEditOptions } = require('../src/services/serverSettings');
const { getGuildBinding, readGuildSetup, clearGuildSetupCache } = require('../src/services/guildSetupStore');
const { planGuildReset } = require('../src/services/guildResetService');
const { prepareServerSetup, runServerSetup } = require('../src/services/serverSetupService');
const { isStaffMember } = require('../src/utils/permissions');
const { createServerPreviewEmbed, createServerResultEmbed } = require('../src/embeds/serverSetupEmbeds');

const results = [];

const check = async (label, fn) => {
  try {
    await fn();
    results.push({ label, ok: true });
    console.log(`[PASS] ${label}`);
  } catch (error) {
    results.push({ label, ok: false });
    console.error(`[FAIL] ${label}: ${error.message}`);
  }
};

const assert = (condition, message) => {
  if (!condition) {
    throw new Error(message);
  }
};

const bits = (...flags) => new PermissionsBitField(flags).bitfield;

const planFromTemplate = (template, slug = 'builder-fixture') => {
  const loaded = prepareTemplate(template, { slug, source: 'test' });
  assert(loaded.ok, `template failed to load: ${(loaded.errors || []).join(' | ')}`);
  const payloads = buildDiscordPayloadsFromLoaded(loaded);
  assert(payloads.ok, `payloads failed: ${(payloads.errors || []).join(' | ')}`);
  const plan = buildExecutionPlanFromPayloadResult(payloads);
  assert(plan.ok && plan.plan.status === 'ready', `plan not ready: ${(plan.plan?.blockingErrors || []).join(' | ')}`);
  return plan;
};

const allSteps = (planResult) => planResult.plan.phases.flatMap((phase) => phase.steps);

const privateTemplate = {
  name: 'Builder Fixture',
  roles: [
    { id: 'moderator', name: 'Moderator', permissions: ['Kick Members', 'timeout_members', 'ManageMessages'] },
    { id: 'staff', name: 'Staff', permissions: ['view_channel'] },
  ],
  categories: [
    {
      id: 'staff-zone',
      name: 'STAFF',
      permissions: [
        { target: '@everyone', deny: ['view_channel'] },
        { target: 'Staff', allow: ['view_channel', 'connect'] },
      ],
    },
    { id: 'public', name: 'PUBLIC' },
  ],
  channels: [
    { id: 'staff-chat', name: 'staff-chat', type: 'text', categoryId: 'staff-zone' },
    {
      id: 'staff-announce',
      name: 'staff-announce',
      type: 'announcement',
      categoryId: 'staff-zone',
      permissions: [{ target: 'staff', deny: ['send_messages'], allow: ['kick_members'] }],
    },
    { id: 'staff-voice', name: 'Staff Voice', type: 'voice', categoryId: 'staff-zone', userLimit: 5 },
    { id: 'general', name: 'general', type: 'text', categoryId: 'public', slowmode: 5 },
  ],
  welcomeEmbeds: [
    { title: 'Welcome', description: 'Hello' },
    { title: 'Staff info', description: 'Staff only', channelId: 'staff-chat' },
  ],
  settings: {
    verificationLevel: 'medium',
    explicitContentFilter: 'all members',
    systemChannelId: 'general',
    rulesChannelId: 'general',
    afkTimeout: 123,
  },
  bindings: { welcomeChannelId: 'general', staffRoleIds: ['Staff', 'moderator'] },
};

const createFakeGuild = ({ community = false, botPermissions = [PermissionsBitField.Flags.Administrator], failChannelName = null } = {}) => {
  const calls = [];
  let counter = 0;
  const channels = new Map();
  const roles = new Map();
  const nextId = (prefix) => `${prefix}-${++counter}`;
  const guild = {
    id: '123456789012345678',
    features: community ? ['COMMUNITY'] : [],
    members: { me: { permissions: new PermissionsBitField(botPermissions) } },
    roles: {
      everyone: { id: 'everyone-id' },
      cache: roles,
      fetch: async (id) => (id ? roles.get(id) || null : roles),
      create: async (options) => {
        const role = {
          id: nextId('role'),
          name: options.name,
          delete: async () => { calls.push({ op: 'deleteRole', id: role.id }); roles.delete(role.id); },
        };
        roles.set(role.id, role);
        calls.push({ op: 'createRole', options });
        return role;
      },
    },
    channels: {
      cache: channels,
      fetch: async (id) => (id ? channels.get(id) || null : channels),
      create: async (options) => {
        if (failChannelName && options.name === failChannelName) {
          const error = new Error('Missing Permissions');
          error.code = 50013;
          throw error;
        }

        const channel = {
          id: nextId('channel'),
          name: options.name,
          type: options.type,
          isTextBased: () => options.type !== ChannelType.GuildCategory,
          send: async () => ({ id: nextId('message') }),
          delete: async () => { calls.push({ op: 'deleteChannel', id: channel.id, name: channel.name }); channels.delete(channel.id); },
        };
        channels.set(channel.id, channel);
        calls.push({ op: 'createChannel', options });
        return channel;
      },
    },
    edit: async (options) => { calls.push({ op: 'editGuild', options }); },
    autoModerationRules: {
      create: async (options) => { calls.push({ op: 'createAutoModRule', options }); return { id: `automod-${calls.length}` }; },
    },
    editOnboarding: async (options) => { calls.push({ op: 'editOnboarding', options }); return {}; },
  };

  return { guild, calls };
};

const main = async () => {
  await check('permission names accept aliases, spaces and PascalCase', async () => {
    assert(normalizePermissionName('Manage Roles') === 'manage_roles', 'spaces');
    assert(normalizePermissionName('ManageRoles') === 'manage_roles', 'PascalCase');
    assert(normalizePermissionName('manage-server') === 'manage_guild', 'alias manage_server');
    assert(normalizePermissionName('timeout_members') === 'moderate_members', 'alias timeout');
    assert(normalizePermissionName('UseVAD') === 'use_vad', 'UseVAD');
    assert(mapPermission('ban_members') === PermissionsBitField.Flags.BanMembers, 'ban_members mapped');
    assert(mapPermission('administrator') === PermissionsBitField.Flags.Administrator, 'administrator mapped');
    assert(mapPermission('not_a_permission') === null, 'unknown permission rejected');
  });

  const planResult = planFromTemplate(privateTemplate);
  const steps = allSteps(planResult);
  const stepFor = (ref) => steps.find((step) => step.templateRef === ref);

  await check('moderation permissions reach the role payload', async () => {
    const moderator = BigInt(stepFor('moderator').payload.permissions);
    const expected = bits(PermissionsBitField.Flags.KickMembers, PermissionsBitField.Flags.ModerateMembers, PermissionsBitField.Flags.ManageMessages);
    assert(moderator === expected, `unexpected moderator bits ${moderator}`);
  });

  await check('overwrites are created with the channel, not as separate steps', async () => {
    assert(!steps.some((step) => step.action === 'apply_channel_overwrite'), 'legacy overwrite steps still present');
    assert(planResult.plan.summary.overwriteCount > 0, 'overwrite count missing');
  });

  await check('category overwrites are inherited and merged by channels', async () => {
    const category = stepFor('staff-zone');
    assert(category.payload.permissionOverwrites.length === 2, 'category overwrites missing');
    const staffChat = stepFor('staff-chat').payload.permissionOverwrites;
    const everyone = staffChat.find((overwrite) => overwrite.roleRef === '@everyone');
    assert(everyone && BigInt(everyone.deny) & bits(PermissionsBitField.Flags.ViewChannel), 'staff-chat is not private');
    const announceStaff = stepFor('staff-announce').payload.permissionOverwrites.find((overwrite) => overwrite.roleRef === 'staff');
    assert(BigInt(announceStaff.allow) & bits(PermissionsBitField.Flags.ViewChannel), 'inherited allow lost');
    assert(BigInt(announceStaff.deny) & bits(PermissionsBitField.Flags.SendMessages), 'explicit deny lost');
    assert(!(BigInt(announceStaff.allow) & bits(PermissionsBitField.Flags.KickMembers)), 'server-wide permission leaked into an overwrite');
    assert(stepFor('staff-chat').dependsOn.includes('FUTURE_ROLE_staff'), 'channel does not wait for its roles');
  });

  await check('embeds can target a specific channel', async () => {
    const embedSteps = steps.filter((step) => step.action === 'publish_onboarding_embed');
    assert(embedSteps.length === 2, 'expected two embed steps');
    assert(embedSteps[1].targetChannelRef === 'staff-chat', `second embed targets ${embedSteps[1].targetChannelRef}`);
  });

  await check('server settings are cleaned and planned last', async () => {
    const settings = steps.find((step) => step.action === 'apply_server_settings');
    assert(settings, 'settings step missing');
    assert(settings.payload.verificationLevel === 'medium', 'verification level');
    assert(settings.payload.explicitContentFilter === 'all_members', 'content filter normalized');
    assert(settings.payload.afkTimeout === undefined, 'invalid afk timeout kept');
    assert(settings.payload.channelRefs.systemChannelId === 'general', 'system channel ref');
    const { options, skipped } = toGuildEditOptions(settings.payload, { systemChannelId: 'c1', rulesChannelId: 'c1' }, { isCommunity: false });
    assert(options.systemChannel === 'c1' && !options.rulesChannel && skipped.length === 1, 'rules channel must need Community');
    const settingsPhaseIndex = planResult.plan.phases.findIndex((phase) => phase.steps.includes(settings));
    const creationPhaseIndex = planResult.plan.phases.findIndex((phase) => phase.steps.some((step) => step.action === 'create_channel'));
    assert(settingsPhaseIndex > creationPhaseIndex, 'settings must come after channel creation');
    assert(planResult.plan.phases.slice(settingsPhaseIndex + 1).every((phase) => phase.steps.every((step) => ['create_automod_rule', 'apply_onboarding'].includes(step.action))), 'only native features may follow the settings');
  });

  await check('bindings resolve role names to template ids', async () => {
    assert(JSON.stringify(planResult.template.bindings.staffRoleIds) === JSON.stringify(['staff', 'moderator']), JSON.stringify(planResult.template.bindings));
  });

  await check('dry-run with the mock adapter succeeds', async () => {
    const run = await executeTemplateRunFromPlan(planResult, mockAdapter, { mode: 'test' });
    assert(run.ok && run.run.finalStatus === 'success', `dry-run status ${run.run?.finalStatus}`);
  });

  await check('live adapter creates private channels with their overwrites and downgrades Community-only types', async () => {
    const { guild, calls } = createFakeGuild({ community: false });
    const run = await executeTemplateRunFromPlan(planResult, createLiveDiscordExecutionAdapter(guild), {
      mode: 'test-live',
      stopOnFailure: true,
      rollbackOnFailure: true,
    });
    assert(run.run.finalStatus === 'success', `status ${run.run.finalStatus}`);
    const staffChat = calls.find((call) => call.op === 'createChannel' && call.options.name === 'staff-chat');
    const everyone = staffChat.options.permissionOverwrites.find((overwrite) => overwrite.id === 'everyone-id');
    assert(everyone && everyone.deny.has(PermissionsBitField.Flags.ViewChannel), 'staff-chat created without private overwrite');
    const announce = calls.find((call) => call.op === 'createChannel' && call.options.name === 'staff-announce');
    assert(announce.options.type === ChannelType.GuildText, 'announcement not downgraded without Community');
    const voice = calls.find((call) => call.op === 'createChannel' && call.options.name === 'Staff Voice');
    assert(voice.options.userLimit === 5 && voice.options.topic === undefined, 'voice options wrong');
    const edit = calls.find((call) => call.op === 'editGuild');
    assert(edit && edit.options.verificationLevel !== undefined && edit.options.systemChannel, 'guild settings not applied');
    assert(run.run.createdResources.length === 8, `created resources ${run.run.createdResources.length}`);
  });

  await check('a failed creation rolls back everything created so far', async () => {
    const { guild, calls } = createFakeGuild({ failChannelName: 'general' });
    const run = await executeTemplateRunFromPlan(planResult, createLiveDiscordExecutionAdapter(guild), {
      mode: 'test-live',
      stopOnFailure: true,
      rollbackOnFailure: true,
    });
    assert(run.run.finalStatus === 'rolled_back', `status ${run.run.finalStatus}`);
    assert(run.run.rollback.results.every((result) => result.ok), 'rollback reported failures');
    assert(guild.channels.cache.size === 0 && guild.roles.cache.size === 0, 'resources left behind');
    const deleteOps = calls.filter((call) => call.op.startsWith('delete')).map((call) => call.op);
    assert(deleteOps[0] === 'deleteChannel' && deleteOps[deleteOps.length - 1] === 'deleteRole', 'rollback order must be channels then roles');
    assert(!calls.some((call) => call.op === 'editGuild'), 'settings applied after a failure');
  });

  await check('a failed embed does not halt or roll back the build', async () => {
    const adapter = {
      ...mockAdapter,
      postOnboardingEmbed: async () => ({ ok: false, error: 'Synthetic embed failure.' }),
    };
    const run = await executeTemplateRunFromPlan(planResult, adapter, {
      mode: 'test',
      stopOnFailure: true,
      rollbackOnFailure: true,
    });
    assert(run.run.finalStatus === 'partial', `status ${run.run.finalStatus}`);
    assert(run.run.rollback.attempted === false, 'rollback triggered by a cosmetic step');
  });

  await check('preflight refuses permissions the bot cannot grant', async () => {
    const { guild } = createFakeGuild({
      botPermissions: [PermissionsBitField.Flags.ManageRoles, PermissionsBitField.Flags.ManageChannels, PermissionsBitField.Flags.ViewChannel],
    });
    const preflight = await validateLiveExecutionPreflight(guild, planResult);
    assert(!preflight.ok, 'preflight should fail');
    assert(preflight.errors.some((error) => error.includes('KickMembers')), preflight.errors.join(' | '));
    assert(preflight.warnings.some((warning) => warning.includes('Community')), 'missing Community warning');
  });

  await check('preflight ignores channels scheduled for deletion', async () => {
    const { guild } = createFakeGuild();
    guild.channels.cache.set('old-general', { id: 'old-general', name: 'general', type: ChannelType.GuildText });
    const blocked = await validateLiveExecutionPreflight(guild, planResult);
    assert(!blocked.ok, 'collision not detected');
    const allowed = await validateLiveExecutionPreflight(guild, planResult, { ignoredChannelIds: ['old-general'] });
    assert(allowed.ok, allowed.errors.join(' | '));
  });

  await check('reset is refused on a server that is not fresh', async () => {
    const { guild } = createFakeGuild();
    guild.roles.cache.set('custom', { id: 'custom', name: 'Members', managed: false });
    const refused = planGuildReset(guild);
    assert(!refused.ok && refused.errors[0].includes('custom roles'), refused.errors.join(' | '));

    const { guild: busyGuild } = createFakeGuild();
    for (let index = 0; index < 12; index += 1) {
      busyGuild.channels.cache.set(`c${index}`, { id: `c${index}`, name: `c${index}`, type: ChannelType.GuildText });
    }
    assert(!planGuildReset(busyGuild).ok, 'busy server accepted for reset');
  });

  await check('full setup flow: reset, build, persist bindings, staff detection', async () => {
    const { guild, calls } = createFakeGuild({ community: true });
    const deleted = [];
    const addDefault = (id, name, type) => guild.channels.cache.set(id, {
      id,
      name,
      type,
      delete: async () => { deleted.push(name); guild.channels.cache.delete(id); },
    });
    addDefault('d1', 'Salons textuels', ChannelType.GuildCategory);
    addDefault('d2', 'général', ChannelType.GuildText);
    addDefault('d3', 'rules', ChannelType.GuildText);
    addDefault('d4', 'Général', ChannelType.GuildVoice);

    const prepared = await prepareServerSetup({
      guild,
      templateSlug: 'agence-zero-limit',
      reset: true,
      keepChannelIds: ['d2'],
    });
    assert(prepared.ok, `${prepared.stage}: ${(prepared.errors || []).join(' | ')}`);
    assert(prepared.resetPlan.toDelete.length === 3 && prepared.resetPlan.kept.length === 1, 'reset plan wrong');
    createServerPreviewEmbed({ ...prepared, resetPlan: prepared.resetPlan }).toJSON();

    const progress = [];
    const result = await runServerSetup({
      guild,
      prepared,
      userId: '42',
      onProgress: async (entry) => { progress.push(entry); },
    });
    assert(result.ok && result.run.finalStatus === 'success', `status ${result.run?.finalStatus}: ${(result.errors || []).join(' | ')}`);
    assert(deleted.length === 3 && !deleted.includes('général'), `deleted ${deleted.join(',')}`);
    assert(deleted.indexOf('Salons textuels') === deleted.length - 1, 'categories must be deleted last');
    assert(progress.length > 0 && progress[progress.length - 1].done === prepared.summary.totalSteps, 'progress incomplete');
    assert(calls.some((call) => call.op === 'editGuild'), 'settings not applied');

    clearGuildSetupCache();
    const record = readGuildSetup(guild.id);
    assert(record && record.templateSlug === 'agence-zero-limit', 'setup not persisted');
    const welcomeId = getGuildBinding(guild.id, 'welcomeChannelId');
    assert(welcomeId && guild.channels.cache.has(welcomeId), 'welcome binding not resolved to a created channel');
    const staffRoleIds = getGuildBinding(guild.id, 'staffRoleIds') || [];
    assert(staffRoleIds.length > 0, 'staff roles not bound');

    const member = {
      guild,
      permissions: new PermissionsBitField([]),
      roles: { cache: new Map([[staffRoleIds[0], { id: staffRoleIds[0] }]]) },
    };
    member.roles.cache.some = (fn) => Array.from(member.roles.cache.values()).some(fn);
    assert(isStaffMember(member), 'stored staff role not recognized');

    const embed = createServerResultEmbed({ templateName: prepared.planResult.template.name, result: { ...result, kept: prepared.resetPlan.kept } }).toJSON();
    assert(embed.fields.some((field) => field.name.includes('branchées')), 'result embed lacks bindings');
  });

  const officialTemplates = listTemplates().filter((entry) => entry.source === 'official');

  for (const entry of officialTemplates) {
    await check(`official template "${entry.slug}" is ready and dry-runs cleanly`, async () => {
      const loaded = loadTemplate(entry.slug);
      assert(loaded.ok, (loaded.errors || []).join(' | '));
      const payloads = buildDiscordPayloadsFromLoaded(loaded);
      assert(payloads.ok, (payloads.errors || []).join(' | '));
      const plan = buildExecutionPlanFromPayloadResult(payloads);
      assert(plan.plan.status === 'ready', plan.plan.blockingErrors.join(' | '));
      const run = await executeTemplateRunFromPlan(plan, mockAdapter, { mode: 'test' });
      assert(run.run.finalStatus === 'success', `status ${run.run.finalStatus}`);
    });
  }

  fs.rmSync(testDataDir, { recursive: true, force: true });

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} server builder checks passed.`);

  if (failed.length) {
    process.exitCode = 1;
  }
};

main().catch((error) => {
  console.error(`[FAIL] verify-server-builder: ${error.stack || error.message}`);
  process.exitCode = 1;
});

