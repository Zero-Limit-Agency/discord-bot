/*
 * Offline checks for native Discord features set at build time: AutoMod
 * rules, onboarding questions and forum settings. No Discord API calls.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  AutoModerationActionType,
  AutoModerationRuleTriggerType,
  ChannelFlags,
  ChannelType,
  ForumLayoutType,
  PermissionsBitField,
} = require('discord.js');

process.env.NODE_ENV = 'production';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zl-native-community-'));

const {
  buildAutomodRules,
  buildForumOptions,
  buildOnboardingSpec,
  toAutomodRulePayload,
  toOnboardingPayload,
} = require('../src/services/nativeCommunity');
const { prepareTemplate } = require('../src/services/discordTemplateService');
const { buildDiscordPayloadsFromLoaded } = require('../src/services/discordPayloadBuilder');
const { buildExecutionPlanFromPayloadResult } = require('../src/services/discordServerOrchestrator');
const { executeTemplateRunFromPlan } = require('../src/services/discordTemplateRunner');
const mockAdapter = require('../src/services/executionAdapters/mockDiscordExecutionAdapter');
const {
  createLiveDiscordExecutionAdapter,
  validateLiveExecutionPreflight,
} = require('../src/services/executionAdapters/discordLiveExecutionAdapter');
const { summarizePlan } = require('../src/services/serverSetupService');
const { createServerPreviewEmbed } = require('../src/embeds/serverSetupEmbeds');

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

const fixture = {
  name: 'Native Fixture',
  roles: [
    { id: 'staff', name: 'Staff', permissions: ['view_channel', 'manage_messages'] },
    { id: 'fps', name: 'FPS', permissions: [] },
  ],
  categories: [{ id: 'main', name: 'Main' }],
  channels: [
    { id: 'general', name: 'general', type: 'text', categoryId: 'main' },
    { id: 'logs', name: 'logs', type: 'text', categoryId: 'main' },
    { id: 'fps-chat', name: 'fps-chat', type: 'text', categoryId: 'main' },
    {
      id: 'ideas', name: 'idees', type: 'forum', categoryId: 'main',
      tags: ['Idée', { name: 'Acceptée', emoji: '✅', moderated: true }],
      defaultReaction: '👍', layout: 'gallery', sortOrder: 'creation', requireTag: true,
    },
  ],
  automod: {
    spam: true,
    mentionSpam: true,
    invites: true,
    words: ['*Free Nitro*', '*free nitro*'],
    alertChannelId: 'logs',
    exemptRoles: ['staff'],
  },
  onboarding: {
    defaultChannels: ['general', 'ideas'],
    prompts: [{ title: 'Tes jeux', options: [{ title: 'FPS', emoji: '🎯', roles: ['fps'], channels: ['fps-chat'] }] }],
  },
};

const planFromTemplate = (template) => {
  const loaded = prepareTemplate(template, { slug: 'native-fixture', source: 'test' });
  assert(loaded.ok, `template failed to load: ${(loaded.errors || []).join(' | ')}`);
  const payloads = buildDiscordPayloadsFromLoaded(loaded);
  assert(payloads.ok, `payloads failed: ${(payloads.errors || []).join(' | ')}`);
  const plan = buildExecutionPlanFromPayloadResult(payloads);
  assert(plan.plan.status === 'ready', `plan not ready: ${plan.plan.blockingErrors.join(' | ')}`);
  return plan;
};

const createFakeGuild = ({ community = true, onboardingFailsWhenEnabled = false } = {}) => {
  const calls = [];
  let counter = 0;
  const channels = new Map();
  const roles = new Map();
  const nextId = () => String(300000000000000000n + BigInt(++counter));
  const guild = {
    id: '323456789012345678',
    features: community ? ['COMMUNITY'] : [],
    members: { me: { permissions: new PermissionsBitField([PermissionsBitField.Flags.Administrator]) } },
    roles: {
      everyone: { id: 'everyone-id' },
      cache: roles,
      fetch: async (id) => (id ? roles.get(id) || null : roles),
      create: async (options) => {
        const role = { id: nextId(), name: options.name, editable: true, permissions: { has: () => false }, delete: async () => roles.delete(role.id) };
        roles.set(role.id, role);
        return role;
      },
    },
    channels: {
      cache: channels,
      fetch: async (id) => (id ? channels.get(id) || null : channels),
      create: async (options) => {
        const channel = {
          id: nextId(),
          name: options.name,
          type: options.type,
          isTextBased: () => options.type === ChannelType.GuildText,
          send: async () => ({ id: nextId() }),
          edit: async (editOptions) => { calls.push({ op: 'editChannel', id: channel.id, options: editOptions }); },
          delete: async () => channels.delete(channel.id),
        };
        channels.set(channel.id, channel);
        calls.push({ op: 'createChannel', options, id: channel.id });
        return channel;
      },
    },
    edit: async (options) => { calls.push({ op: 'editGuild', options }); },
    autoModerationRules: {
      create: async (options) => { calls.push({ op: 'createAutoModRule', options }); return { id: nextId() }; },
    },
    editOnboarding: async (options) => {
      calls.push({ op: 'editOnboarding', options });

      if (onboardingFailsWhenEnabled && options.enabled) {
        throw new Error('Onboarding requires at least 7 default channels');
      }

      return {};
    },
  };

  return { guild, calls };
};

const main = async () => {
  await check('AutoMod block becomes native rules with alerts, timeout and exemptions', async () => {
    const warnings = [];
    const rules = buildAutomodRules(fixture.automod, warnings);
    assert(JSON.stringify(rules.map((rule) => rule.key)) === JSON.stringify(['spam', 'mentions', 'invites', 'words']), rules.map((rule) => rule.key).join(','));
    const mentions = rules.find((rule) => rule.key === 'mentions');
    assert(mentions.triggerMetadata.mentionTotalLimit === 6, 'default mention limit');
    assert(mentions.actions.some((action) => action.type === AutoModerationActionType.Timeout), 'mention spam must time out');
    const spam = rules.find((rule) => rule.key === 'spam');
    assert(!spam.actions.some((action) => action.type === AutoModerationActionType.Timeout), 'spam filter cannot time out');
    assert(rules.find((rule) => rule.key === 'words').triggerMetadata.keywordFilter.length === 1, 'duplicate words not merged');
    assert(rules.find((rule) => rule.key === 'invites').triggerType === AutoModerationRuleTriggerType.Keyword, 'invites rule type');
    assert(rules.every((rule) => rule.actions.some((action) => action.channelRef === 'logs')), 'alert channel missing');
    assert(warnings.length === 0, warnings.join(' | '));

    assert(buildAutomodRules(undefined).length === 0 && buildAutomodRules(false).length === 0, 'absent automod must create nothing');
    const badWarnings = [];
    buildAutomodRules({ mentionSpam: 500, presets: ['nope'] }, badWarnings);
    assert(badWarnings.length === 2, badWarnings.join(' | '));
  });

  await check('the invite pattern catches invite links but not normal links', async () => {
    const pattern = new RegExp(buildAutomodRules({ invites: true })[0].triggerMetadata.regexPatterns[0], 'i');
    assert(pattern.test('rejoins discord.gg/abc123') && pattern.test('https://discord.com/invite/xyz'), 'invite not caught');
    assert(!pattern.test('https://discord.com/channels/1/2') && !pattern.test('https://example.com'), 'normal link caught');
  });

  await check('unresolved refs are dropped instead of failing a rule', async () => {
    const [rule] = buildAutomodRules({ spam: true, alertChannelId: 'missing', exemptRoles: ['staff', 'ghost'] });
    const payload = toAutomodRulePayload(rule, (ref) => (ref === 'staff' ? 'R1' : null), () => null);
    assert(JSON.stringify(payload.exemptRoles) === '["R1"]', JSON.stringify(payload.exemptRoles));
    assert(payload.actions.length === 1 && payload.actions[0].type === AutoModerationActionType.BlockMessage, 'alert without channel kept');
  });

  await check('onboarding keeps valid questions only and maps refs to IDs', async () => {
    const warnings = [];
    const spec = buildOnboardingSpec({
      defaultChannels: ['general'],
      prompts: [
        { title: 'Jeux', options: [{ title: 'FPS', roles: ['fps'] }, { title: 'Vide' }] },
        { title: 'Sans option', options: [] },
      ],
    }, warnings);
    assert(spec.prompts.length === 1 && spec.prompts[0].options.length === 1, JSON.stringify(spec));
    assert(warnings.length === 2, warnings.join(' | '));
    const payload = toOnboardingPayload(spec, (ref) => `role:${ref}`, (ref) => `channel:${ref}`);
    assert(payload.enabled && payload.defaultChannels[0] === 'channel:general', JSON.stringify(payload));
    assert(payload.prompts[0].options[0].roles[0] === 'role:fps' && payload.prompts[0].inOnboarding, 'option not mapped');
    assert(buildOnboardingSpec({ prompts: [] }, []) === null, 'empty onboarding kept');
  });

  await check('forum settings are cleaned and ignored on non-forum channels', async () => {
    const warnings = [];
    const forum = buildForumOptions({ type: 'forum', tags: ['A', 'a', { name: 'B', emoji: '<:x:123>' }], defaultReaction: 'ok', requireTag: true }, warnings, 'c');
    assert(forum.tags.length === 2 && forum.tags[1].emoji === null, JSON.stringify(forum.tags));
    assert(forum.requireTag && forum.defaultReaction === undefined, JSON.stringify(forum));
    assert(warnings.some((warning) => warning.includes('defaultReaction')), warnings.join(' | '));
    assert(buildForumOptions({ type: 'text', tags: ['A'] }, warnings, 't') === undefined, 'text channel got forum options');
    assert(buildForumOptions({ type: 'forum', requireTag: true }, warnings, 'f') === undefined, 'requireTag without tags kept');
  });

  const planResult = planFromTemplate(fixture);
  const steps = planResult.plan.phases.flatMap((phase) => phase.steps);

  await check('the plan adds AutoMod and onboarding after the server settings', async () => {
    const lastPhase = planResult.plan.phases[planResult.plan.phases.length - 1];
    assert(lastPhase.steps.filter((step) => step.action === 'create_automod_rule').length === 4, 'automod steps');
    assert(lastPhase.steps.some((step) => step.action === 'apply_onboarding'), 'onboarding step');
    const ideas = steps.find((step) => step.templateRef === 'ideas');
    assert(ideas.payload.forum && ideas.payload.forum.layout === ForumLayoutType.GalleryView, 'forum options not in the payload');
    const summary = summarizePlan(planResult);
    assert(summary.automodRules === 4 && summary.onboarding && summary.forumsWithOptions === 1, JSON.stringify(summary));
    const preview = JSON.stringify(createServerPreviewEmbed({ planResult, summary }).toJSON());
    assert(preview.includes('AutoMod') && preview.includes('Onboarding'), 'preview does not mention native features');
    const run = await executeTemplateRunFromPlan(planResult, mockAdapter, { mode: 'test' });
    assert(run.run.finalStatus === 'success', `mock run ${run.run.finalStatus}`);
  });

  await check('live build on a Community server: rules, onboarding and forum are sent to Discord', async () => {
    const { guild, calls } = createFakeGuild({ community: true });
    const run = await executeTemplateRunFromPlan(planResult, createLiveDiscordExecutionAdapter(guild), { mode: 'test-live', stopOnFailure: true, rollbackOnFailure: true });
    assert(run.run.finalStatus === 'success', `status ${run.run.finalStatus}`);

    const rules = calls.filter((call) => call.op === 'createAutoModRule');
    const created = (ref) => run.run.runtimeRefs[`FUTURE_CHANNEL_${ref}`];
    assert(rules.length === 4, `rules ${rules.length}`);
    const alert = rules[0].options.actions.find((action) => action.type === AutoModerationActionType.SendAlertMessage);
    assert(alert && alert.metadata.channel === created('logs'), 'alert channel not resolved');
    assert(rules[0].options.exemptRoles[0] === run.run.runtimeRefs.FUTURE_ROLE_staff, 'exempt role not resolved');

    const onboarding = calls.find((call) => call.op === 'editOnboarding');
    assert(onboarding && onboarding.options.enabled === true, 'onboarding not enabled');
    assert(onboarding.options.prompts[0].options[0].channels[0] === created('fps-chat'), 'onboarding channel not resolved');

    const forum = calls.find((call) => call.op === 'createChannel' && call.options.name === 'idees');
    assert(forum.options.type === ChannelType.GuildForum && forum.options.availableTags.length === 2, 'forum tags missing');
    assert(forum.options.defaultReactionEmoji.name === '👍' && forum.options.defaultForumLayout === ForumLayoutType.GalleryView, 'forum options missing');
    const flags = calls.find((call) => call.op === 'editChannel' && call.id === forum.id);
    assert(flags && flags.options.flags === ChannelFlags.RequireTag, 'require-tag flag not set');
  });

  await check('without Community: onboarding is skipped and forums become text, the build still succeeds', async () => {
    const { guild, calls } = createFakeGuild({ community: false });
    const preflight = await validateLiveExecutionPreflight(guild, planResult);
    assert(preflight.warnings.some((warning) => warning.includes('Onboarding needs a Community server')), preflight.warnings.join(' | '));
    const run = await executeTemplateRunFromPlan(planResult, createLiveDiscordExecutionAdapter(guild), { mode: 'test-live', stopOnFailure: true });
    assert(run.run.finalStatus === 'success', `status ${run.run.finalStatus}`);
    assert(!calls.some((call) => call.op === 'editOnboarding'), 'onboarding sent to a non-Community server');
    const forum = calls.find((call) => call.op === 'createChannel' && call.options.name === 'idees');
    assert(forum.options.type === ChannelType.GuildText && forum.options.availableTags === undefined, 'forum options sent to a text channel');
    assert(calls.filter((call) => call.op === 'createAutoModRule').length === 4, 'AutoMod needs no Community');
  });

  await check('onboarding refused by Discord is saved disabled with a warning', async () => {
    const { guild, calls } = createFakeGuild({ community: true, onboardingFailsWhenEnabled: true });
    const run = await executeTemplateRunFromPlan(planResult, createLiveDiscordExecutionAdapter(guild), { mode: 'test-live', stopOnFailure: true });
    assert(run.run.finalStatus === 'success', `status ${run.run.finalStatus}`);
    const attempts = calls.filter((call) => call.op === 'editOnboarding');
    assert(attempts.length === 2 && attempts[1].options.enabled === false, 'no disabled retry');
    const step = run.run.phases.flatMap((phase) => phase.steps).find((entry) => entry.action === 'apply_onboarding');
    assert(step.warnings.some((warning) => warning.includes('not enabled')), JSON.stringify(step.warnings));
  });

  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} native community checks passed.`);

  if (failed.length) {
    process.exitCode = 1;
  }
};

main().catch((error) => {
  console.error(`[FAIL] verify-native-community: ${error.stack || error.message}`);
  process.exitCode = 1;
});
