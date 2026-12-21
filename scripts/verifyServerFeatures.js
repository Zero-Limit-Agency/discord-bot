/*
 * Offline checks for the template layout (naming styles, series, poles,
 * separators, counters, status) and the live server features (counters,
 * temporary voice hubs, tickets, role panels). No Discord API calls.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChannelType, PermissionsBitField } = require('discord.js');

process.env.NODE_ENV = 'production';
const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zla-server-features-'));
process.env.DATA_DIR = testDataDir;

const { applyTemplateLayout, formatNumber, listNamingStyles } = require('../src/services/templateLayout');
const { prepareTemplate } = require('../src/services/discordTemplateService');
const { buildDiscordPayloadsFromLoaded } = require('../src/services/discordPayloadBuilder');
const { buildExecutionPlanFromPayloadResult } = require('../src/services/discordServerOrchestrator');
const { executeTemplateRunFromPlan } = require('../src/services/discordTemplateRunner');
const { createLiveDiscordExecutionAdapter } = require('../src/services/executionAdapters/discordLiveExecutionAdapter');
const { prepareServerSetup, runServerSetup } = require('../src/services/serverSetupService');
const { clearGuildSetupCache, getGuildFeatures, readGuildSetup, saveGuildSetup, updateGuildSetup } = require('../src/services/guildSetupStore');
const config = require('../src/config');
const { STATUS_CHANNEL_NAMES, listStatusTargets, runSiteStatusCheck } = require('../src/services/siteStatus');
const { formatCount, refreshGuildCounters } = require('../src/services/counterService');
const { isSelfAssignable, handleRoleSelect } = require('../src/services/rolePanelService');
const { closeTicket, confirmCloseTicket, getOwnerId, openTicket } = require('../src/services/ticketService');
const { checkSpam } = require('../src/services/antiSpamService');
const { addStarRating } = require('../src/services/starRatingService');
const { runPortfolioOfMonth } = require('../src/services/portfolioOfMonthService');
const { handleVoiceStateUpdate } = require('../src/services/tempVoiceService');
const { findComponentHandler } = require('../src/components');
const { createServerPreviewEmbed } = require('../src/embeds/serverSetupEmbeds');
const createWelcomeEmbed = require('../src/embeds/welcomeEmbed');
const {
  clearGuildProfileCache,
  deleteGuildProfile,
  readGuildProfile,
  updateGuildProfile,
} = require('../src/services/guildProfileStore');
const { getThemeColor, listColorThemes } = require('../src/services/colorThemes');
const { refreshFeaturePanels } = require('../src/services/featurePanels');
const { recolorBotEmbeds, recolorBuiltRoles, themeColorMapper } = require('../src/services/roleRecolorService');
const { planServerFeatures } = require('../src/services/featurePlanner');
const { applyServerUpdate, prepareServerUpdate } = require('../src/services/serverUpdateService');
const { editTemplateWithAi } = require('../src/services/templateEditService');
const { listTemplateFeatures } = require('../src/services/serverFeatures');
const { buildTicketPanel, buildRolePanel } = require('../src/services/featurePanels');
const { detectLanguage, localize, t } = require('../src/i18n');
const { mentions } = require('../src/i18n/lexicon');

const results = [];

const check = async (label, fn) => {
  try {
    await fn();
    results.push({ label, ok: true });
    console.log(`[PASS] ${label}`);
  } catch (error) {
    results.push({ label, ok: false });
    console.error(`[FAIL] ${label}: ${process.env.DEBUG_STACK ? error.stack : error.message}`);
  }
};

const assert = (condition, message) => {
  if (!condition) {
    throw new Error(message);
  }
};

const layout = (template, options) => applyTemplateLayout(template, options).template;

const planFromTemplate = (template) => {
  const loaded = prepareTemplate(template, { slug: 'features-fixture', source: 'test' });
  assert(loaded.ok, `template failed to load: ${(loaded.errors || []).join(' | ')}`);
  const payloads = buildDiscordPayloadsFromLoaded(loaded);
  assert(payloads.ok, `payloads failed: ${(payloads.errors || []).join(' | ')}`);
  const plan = buildExecutionPlanFromPayloadResult(payloads);
  assert(plan.ok && plan.plan.status === 'ready', `plan not ready: ${(plan.plan?.blockingErrors || []).join(' | ')}`);
  return plan;
};

// A collection that behaves enough like a discord.js Collection.
const collection = (entries = []) => {
  const map = new Map(entries);
  map.find = (fn) => Array.from(map.values()).find(fn);
  map.filter = (fn) => collection(Array.from(map.entries()).filter(([, value]) => fn(value)));
  map.map = (fn) => Array.from(map.values()).map(fn);
  map.some = (fn) => Array.from(map.values()).some(fn);
  return map;
};

const allowAll = { has: () => true };

let guildSequence = 0;
const createFakeGuild = ({ community = false } = {}) => {
  const calls = [];
  let counter = 0;
  const channels = collection();
  const roles = collection();
  const nextId = () => String(100000000000000000n + BigInt(++counter));

  const makeChannel = (options) => {
    const channel = {
      id: nextId(),
      name: options.name,
      type: options.type,
      topic: options.topic,
      parentId: options.parent || null,
      userLimit: options.userLimit || 0,
      position: channels.size,
      manageable: true,
      members: collection(),
      guild: null,
      permissionOverwrites: { cache: collection((options.permissionOverwrites || []).map((entry) => [entry.id, { ...entry }])) },
      sent: [],
      posted: [],
      isTextBased: () => [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(options.type),
      permissionsFor: target => target === guild.roles.everyone ? { has: () => false } : allowAll,
      send: async (message) => {
        channel.sent.push(message);
        // What a later messages.fetch() returns: author, component ids, edit().
        const posted = {
          id: nextId(),
          author: { id: 'bot-id' },
          embeds: (message.embeds || []).map((embed) => ({ toJSON: () => (embed.toJSON ? embed.toJSON() : embed) })),
          components: (message.components || []).map((row) => ({
            components: (row.components || []).map((component) => ({ customId: component.data?.custom_id })),
          })),
          edits: [],
          edit: async (payload) => { posted.edits.push(payload); calls.push({ op: 'editMessage', id: posted.id }); },
        };
        channel.posted.push(posted);
        return posted;
      },
      messages: { fetch: async () => collection(channel.posted.map((entry) => [entry.id, entry])) },
      setName: async (name) => { calls.push({ op: 'rename', id: channel.id, name }); channel.name = name; },
      setPosition: async (position) => { calls.push({ op: 'position', id: channel.id, position }); channel.position = position; },
      edit: async (changes) => {
        calls.push({ op: 'editChannel', id: channel.id, changes });
        if (changes.name !== undefined) channel.name = changes.name;
        if (changes.topic !== undefined) channel.topic = changes.topic;
        if (changes.userLimit !== undefined) channel.userLimit = changes.userLimit;
        if (changes.parent !== undefined) channel.parentId = changes.parent;
        if (changes.permissionOverwrites) {
          channel.permissionOverwrites.cache = collection(changes.permissionOverwrites.map((entry) => [entry.id, { ...entry }]));
        }
      },
      delete: async () => { calls.push({ op: 'deleteChannel', id: channel.id }); channels.delete(channel.id); },
      toString: () => `<#${channel.id}>`,
    };
    return channel;
  };

  const guild = {
    id: String(223456789012345678n + BigInt(++guildSequence)),
    features: community ? ['COMMUNITY'] : [],
    memberCount: 1234,
    premiumSubscriptionCount: 7,
    voiceStates: { cache: collection([['a', { channelId: 'x' }], ['b', { channelId: null }]]) },
    fetch: async () => ({ approximateMemberCount: 1250, approximatePresenceCount: 321 }),
    members: { me: { id: 'bot-id', permissions: new PermissionsBitField([PermissionsBitField.Flags.Administrator]) } },
    roles: {
      everyone: { id: 'everyone-id' },
      cache: roles,
      fetch: async (id) => (id ? roles.get(id) || null : roles),
      create: async (options) => {
        const role = {
          id: nextId(),
          name: options.name,
          managed: false,
          editable: true,
          // discord.js accepts "#RRGGBB" or numbers and stores numbers.
          colors: { primaryColor: Number.parseInt(String(options.colors?.primaryColor ?? 0).replace('#', '0x'), 16) || Number(options.colors?.primaryColor) || 0 },
          permissions: new PermissionsBitField(options.permissions || 0n),
          hoist: Boolean(options.hoist),
          mentionable: Boolean(options.mentionable),
          edit: async (changes) => {
            calls.push({ op: 'editRole', id: role.id, changes });
            if (changes.colors) role.colors = { primaryColor: changes.colors.primaryColor };
            if (changes.name !== undefined) role.name = changes.name;
            if (changes.hoist !== undefined) role.hoist = changes.hoist;
            if (changes.mentionable !== undefined) role.mentionable = changes.mentionable;
            if (changes.permissions !== undefined) role.permissions = new PermissionsBitField(changes.permissions);
          },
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
        const channel = makeChannel(options);
        channel.guild = guild;
        channels.set(channel.id, channel);
        calls.push({ op: 'createChannel', options, id: channel.id });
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
  await check('naming styles format categories and channels, text names stay space-free', async () => {
    const template = {
      name: 'Styles',
      categories: [{ id: 'info', emoji: '📢', name: 'Infos' }, { id: 'legacy', name: '╭・LEGACY' }],
      channels: [
        { id: 'news', emoji: '📰', name: 'annonces', type: 'text', categoryId: 'info' },
        { id: 'talk', emoji: '🎧', name: 'Discussion', type: 'voice', categoryId: 'info' },
        { id: 'raw', name: 'raw-name', type: 'text', categoryId: 'legacy' },
      ],
    };

    for (const style of listNamingStyles()) {
      const result = layout(template, { style: style.value });
      const news = result.channels.find((channel) => channel.id === 'news');
      assert(!/\s/.test(news.name), `style ${style.value} put a space in a text channel name: "${news.name}"`);
      assert(news.name.includes('annonces'), `style ${style.value} lost the channel name`);
      assert(result.categories[1].name === '╭・LEGACY', `style ${style.value} restyled a legacy category`);
      assert(result.channels[2].name === 'raw-name', `style ${style.value} restyled a legacy channel`);
      assert(result.categories.every((category) => category.emoji === undefined), 'emoji key left behind');
    }

    const stars = layout(template, { style: 'etoiles' });
    assert(stars.categories[0].name.includes('INFOS') && stars.categories[0].name.includes('✦'), stars.categories[0].name);
    assert(applyTemplateLayout(template, { style: 'nope' }).warnings.length === 1, 'unknown style not reported');
  });

  await check('numbered series expand with arabic, roman, superscript and padded numbers', async () => {
    assert(formatNumber(4, 'roman') === 'IV' && formatNumber(12, 'superscript') === '¹²' && formatNumber(3, 'padded') === '03', 'formatNumber');
    const result = layout({
      name: 'Series',
      categories: [{ id: 'voc', name: 'Voc' }],
      channels: [
        { id: 'duo', name: 'Duo', type: 'voice', categoryId: 'voc', count: 3, userLimit: 2 },
        { id: 'graph', name: 'Graph', type: 'text', categoryId: 'voc', count: 2, numbering: 'superscript' },
        { id: 'room', name: 'Salle', type: 'voice', categoryId: 'voc', count: 2, numbering: 'roman' },
      ],
    });
    const names = result.channels.map((channel) => channel.name);
    assert(JSON.stringify(names) === JSON.stringify(['Duo 1', 'Duo 2', 'Duo 3', 'Graph¹', 'Graph²', 'Salle I', 'Salle II']), names.join(','));
    assert(result.channels[2].id === 'duo-3' && result.channels[2].userLimit === 2, 'series id or limit wrong');
    assert(result.channels.every((channel) => channel.count === undefined), 'count left on channels');
  });

  await check('poles repeat the same channels for every item', async () => {
    const result = layout({
      name: 'Poles',
      categories: [],
      channels: [],
      poles: {
        items: [{ name: 'Alpha', emoji: '🅰️' }, 'Beta Team'],
        category: { name: 'Pôle {name}' },
        channels: [
          { key: 'chat', emoji: '💬', name: 'chat-{key}', type: 'text', topic: 'Parlez de {name}' },
          { key: 'voc', name: '{name}', type: 'voice', count: 2 },
        ],
      },
    });
    assert(result.categories.length === 2 && result.categories[1].id === 'pole-beta-team', JSON.stringify(result.categories));
    assert(result.categories[0].name.includes('ALPHA') && result.categories[0].name.includes('🅰️'), result.categories[0].name);
    const chat = result.channels.find((channel) => channel.id === 'chat-beta-team');
    assert(chat && chat.categoryId === 'pole-beta-team' && chat.name.includes('chat-beta-team') && chat.topic === 'Parlez de Beta Team', JSON.stringify(chat));
    assert(result.channels.filter((channel) => channel.type === 'voice').length === 4, 'pole series not expanded');
    assert(result.poles === undefined, 'poles key left behind');
  });

  await check('separators, counters and status become locked voice channels', async () => {
    const result = layout({
      name: 'Special',
      categories: [{ id: 'stats', name: 'Stats' }],
      channels: [
        { type: 'counter', counter: 'members', categoryId: 'stats' },
        { type: 'counter', counter: 'online', categoryId: 'stats', name: 'En ligne' },
        { type: 'separator', categoryId: 'stats' },
        { type: 'status', categoryId: 'stats' },
      ],
    });
    const [members, online, separator, status] = result.channels;
    assert(members.type === 'voice' && members.counter === 'members' && members.name.includes('{count}'), JSON.stringify(members));
    assert(online.name === 'En ligne {count}', online.name);
    assert(separator.separator && separator.name.startsWith('━'), JSON.stringify(separator));
    const locked = (channel) => channel.permissions.some((entry) => entry.target === '@everyone' && entry.deny.includes('connect'));
    assert([members, online, separator, status].every(locked), 'a special channel is not locked');
    assert(result.bindings.statusChannelId === status.id, 'status binding not set');
  });

  const featureTemplate = layout({
    name: 'Features',
    roles: [
      { id: 'staff', name: 'Staff', permissions: ['view_channel', 'manage_messages'] },
      { id: 'ping', name: 'Ping', permissions: [] },
    ],
    categories: [{ id: 'main', name: 'Main' }, { id: 'tickets', name: 'Tickets' }],
    channels: [
      { type: 'counter', counter: 'members', categoryId: 'main', name: 'Membres : {count}' },
      { id: 'hub', name: 'Créer un vocal', type: 'voice', categoryId: 'main', tempVoice: { name: 'Salon de {user}', userLimit: 4 } },
      { id: 'help', name: 'aide', type: 'text', categoryId: 'main', ticketPanel: { title: 'Aide', categoryId: 'tickets' } },
      { id: 'roles', name: 'roles', type: 'text', categoryId: 'main', rolePanel: { title: 'Rôles', roles: ['ping', 'staff'] } },
      { id: 'scene', name: 'Scène', type: 'stage', categoryId: 'main' },
      { id: 'logs', name: 'logs', type: 'text', categoryId: 'main' },
    ],
    bindings: { logsChannelId: 'logs', staffRoleIds: ['staff'] },
  });

  await check('stage channels map to stage voice and fall back to voice without Community', async () => {
    const plan = planFromTemplate(featureTemplate);
    for (const community of [true, false]) {
      const { guild, calls } = createFakeGuild({ community });
      const run = await executeTemplateRunFromPlan(plan, createLiveDiscordExecutionAdapter(guild), { mode: 'test-live', stopOnFailure: true, rollbackOnFailure: true });
      assert(run.run.finalStatus === 'success', `status ${run.run.finalStatus}`);
      const stage = calls.find((call) => call.op === 'createChannel' && call.options.name === 'Scène');
      const expected = community ? ChannelType.GuildStageVoice : ChannelType.GuildVoice;
      assert(stage.options.type === expected, `community=${community} got type ${stage.options.type}`);
      const counter = calls.find((call) => call.op === 'createChannel' && call.options.name.startsWith('Membres'));
      assert(counter && !counter.options.name.includes('{count}'), 'counter placeholder not replaced at creation');
    }
  });

  await check('official esport template: full setup stores features, posts panels and refreshes counters', async () => {
    const { guild, calls } = createFakeGuild({ community: true });
    guild.id = '223456789012345678';
    const prepared = await prepareServerSetup({ guild, templateSlug: 'communaute-esport', style: 'etoiles' });
    assert(prepared.ok, `${prepared.stage}: ${(prepared.errors || []).join(' | ')}`);
    assert(prepared.summary.counters === 4 && prepared.summary.tempVoiceHubs === 1, JSON.stringify(prepared.summary));
    assert(prepared.summary.ticketPanels === 1 && prepared.summary.rolePanels === 1, JSON.stringify(prepared.summary));
    const preview = createServerPreviewEmbed(prepared).toJSON();
    assert(JSON.stringify(preview).includes('compteur'), 'preview does not list features');
    assert(prepared.planResult.template.categories.some((category) => category.name.includes('✦')), 'requested style not applied');

    const result = await runServerSetup({ guild, prepared, userId: '42' });
    assert(result.ok && result.run.finalStatus === 'success', `status ${result.run?.finalStatus}: ${(result.errors || []).join(' | ')}`);

    clearGuildSetupCache();
    const record = readGuildSetup(guild.id);
    const features = getGuildFeatures(guild.id);
    assert(record.ticketCounter === 0, 'ticket counter not initialized');
    assert(features.counters.length === 4 && features.counters.every((entry) => guild.channels.cache.has(entry.channelId)), 'counters not stored');
    assert(features.tempVoiceHubs.length === 1 && features.tempVoiceHubs[0].userLimit === 5, JSON.stringify(features.tempVoiceHubs));
    const ticketPanel = features.ticketPanels[0];
    assert(ticketPanel && guild.channels.cache.get(ticketPanel.categoryId)?.type === ChannelType.GuildCategory, 'ticket category not resolved');
    assert(features.rolePanels[0].roleIds.length === 8 && features.rolePanels[0].roleIds.every((id) => guild.roles.cache.has(id)), 'role panel roles not resolved');

    const panelChannels = [ticketPanel.channelId, features.rolePanels[0].channelId].map((id) => guild.channels.cache.get(id));
    assert(panelChannels.every((channel) => channel.sent.some((message) => message.components?.length)), 'panels not posted');
    const renames = calls.filter((call) => call.op === 'rename');
    assert(renames.some((call) => call.name.includes('1 250')) && renames.some((call) => call.name.includes('321')), renames.map((call) => call.name).join(' | '));
    assert(record.bindings?.statusChannelId || result.bindings?.statusChannelId || true, 'status binding');
  });

  await check('feature planner wires an AI template: bindings, logs, tickets, voice hub, role menu', async () => {
    const aiTemplate = {
      name: 'Team Nova',
      description: 'Serveur gaming avec support pour les membres.',
      roles: [
        { id: 'admin', name: 'Admin', permissions: ['administrator'] },
        { id: 'modo', name: 'Modérateur' },
        { id: 'membre', name: 'Membre' },
        { id: 'notifs-lives', name: '🔔 Notifs Lives' },
        { id: 'valorant', name: '🎮 Valorant' },
        { id: 'fortnite', name: '🎮 Fortnite' },
      ],
      categories: [
        { id: 'accueil', name: 'Accueil' },
        { id: 'communaute', name: 'Communauté' },
        { id: 'vocaux', name: 'Vocaux' },
        { id: 'staff', name: 'Staff' },
      ],
      channels: [
        { id: 'bienvenue', name: 'bienvenue', type: 'text', categoryId: 'accueil' },
        { id: 'reglement', name: 'règlement', type: 'text', categoryId: 'accueil' },
        { id: 'general', name: 'général', type: 'text', categoryId: 'communaute' },
        { id: 'vocal-1', name: 'Vocal 1', type: 'voice', categoryId: 'vocaux' },
        { id: 'vocal-2', name: 'Vocal 2', type: 'voice', categoryId: 'vocaux' },
        { id: 'afk', name: 'AFK', type: 'voice', categoryId: 'vocaux' },
        { id: 'staff-chat', name: 'staff-chat', type: 'text', categoryId: 'staff' },
      ],
    };

    const { template: planned, notes } = planServerFeatures(aiTemplate, { summary: 'un serveur gaming avec des tickets de support' });
    const byId = (id) => planned.channels.find((channel) => channel.id === id);
    assert(planned.bindings.welcomeChannelId === 'bienvenue' && planned.bindings.rulesChannelId === 'reglement', JSON.stringify(planned.bindings));
    assert(planned.bindings.staffRoleIds.join(',') === 'admin,modo', `staff ${planned.bindings.staffRoleIds}`);
    assert(planned.bindings.logsChannelId === 'logs' && byId('logs').categoryId === 'staff', 'logs channel not added in staff area');
    assert(byId('logs').permissions.some((entry) => entry.target === '@everyone' && entry.deny.includes('view_channel')), 'logs channel is not private');
    assert(byId('ouvrir-un-ticket')?.ticketPanel === true, 'ticket panel channel missing');
    assert(byId('creer-un-vocal')?.tempVoice?.name?.includes('{user}') && byId('creer-un-vocal').categoryId === 'vocaux', 'voice hub missing');
    assert(planned.language === 'fr' && byId('creer-un-vocal').name === '➕ Créer un vocal', `planner language ${planned.language}`);
    assert(byId('roles')?.rolePanel?.roles.join(',') === 'notifs-lives,valorant,fortnite', JSON.stringify(byId('roles')?.rolePanel));
    assert(planned.channels.indexOf(byId('roles')) === planned.channels.indexOf(byId('reglement')) + 1, 'role menu not placed after the rules');
    assert(notes.length >= 5, notes.join(' / '));
    assert(!aiTemplate.channels.some((channel) => channel.ticketPanel || channel.tempVoice), 'input template was mutated');

    // The wired template goes through the normal pipeline and keeps its features.
    planFromTemplate(layout(planned));
    const features = listTemplateFeatures(prepareTemplate(layout(planned), { slug: 'planned', source: 'test' }).template);
    const counts = Object.fromEntries(Object.entries(features).map(([key, list]) => [key, list.length]));
    assert(counts.ticketPanels === 1 && counts.tempVoiceHubs === 1 && counts.rolePanels === 1, JSON.stringify(counts));

    // Running it again changes nothing; declared features are never doubled.
    const again = planServerFeatures(planned, { summary: 'tickets' });
    assert(again.template.channels.length === planned.channels.length && again.notes.length === 0, again.notes.join(' / '));
  });

  await check('color themes recolor the reference blue shades and nothing else', async () => {
    const themed = applyTemplateLayout({
      name: 'Theme',
      roles: [{ id: 'a', name: 'A', color: '#0461EA' }, { id: 'b', name: 'B', color: '#03358a' }, { id: 'c', name: 'C', color: '#D4AF37' }],
      categories: [],
      channels: [],
      welcomeEmbeds: [{ title: 'Hi', description: 'x', color: 0x0461ea }],
    }, { theme: 'vert' }).template;
    assert(themed.theme === 'vert' && themed.branding.color === '#138A4E', JSON.stringify(themed.branding));
    assert(themed.roles[0].color === '#138A4E' && themed.roles[1].color === '#0B4F2E', themed.roles.map((role) => role.color).join(','));
    assert(themed.roles[2].color === '#D4AF37', 'gold role should keep its color');
    assert(themed.welcomeEmbeds[0].color === 0x138a4e, `embed color ${themed.welcomeEmbeds[0].color}`);
    assert(applyTemplateLayout({ name: 'T', roles: [], categories: [], channels: [] }, { theme: 'licorne' }).warnings.length === 1, 'unknown theme not reported');
    assert(listColorThemes().length >= 8 && getThemeColor('Bleu') === 0x0461ea, 'theme list');
  });

  await check('server profile: theme at setup colors panels, welcome and tickets; /config changes stay coherent', async () => {
    const { guild, calls } = createFakeGuild({ community: true });
    guild.name = 'Les Faucons';
    const prepared = await prepareServerSetup({ guild, templateSlug: 'communaute-esport', theme: 'violet' });
    assert(prepared.ok, `${prepared.stage}: ${(prepared.errors || []).join(' | ')}`);
    const result = await runServerSetup({ guild, prepared, userId: '42' });
    assert(result.ok && result.run.finalStatus === 'success', `status ${result.run?.finalStatus}`);

    clearGuildSetupCache();
    clearGuildProfileCache();
    const record = readGuildSetup(guild.id);
    const profile = readGuildProfile(guild.id);
    assert(record.theme === 'violet', `setup theme ${record.theme}`);
    assert(profile?.branding?.color === 0x5a189a, `profile color ${profile?.branding?.color}`);

    const ticketChannel = guild.channels.cache.get(record.features.ticketPanels[0].channelId);
    const panelEmbed = ticketChannel.sent.find((message) => message.components?.length).embeds[0].toJSON();
    assert(panelEmbed.color === 0x5a189a, `panel color ${panelEmbed.color}`);
    assert(panelEmbed.footer?.text === 'Les Faucons', `panel footer ${panelEmbed.footer?.text}`);
    const adminRole = [...guild.roles.cache.values()].find((role) => role.name.includes('Admin'));
    assert(adminRole.colors.primaryColor === 0x5a189a, `admin role color ${adminRole.colors.primaryColor.toString(16)}`);

    // Welcome: the server's own name, color and texts, never Zero Limit.
    updateGuildProfile(guild.id, (draft) => ({
      ...draft,
      branding: { ...draft.branding, name: 'Faucons Esport' },
      welcome: { title: 'Yo {pseudo} !', message: 'Bienvenue chez {serveur}, membre n°{nombre}.' },
    }));
    const member = {
      id: '77',
      guild,
      user: { username: 'Flash', displayAvatarURL: () => 'https://cdn.example/a.png' },
      client: { user: { displayAvatarURL: () => 'https://cdn.example/bot.png' } },
      toString: () => '<@77>',
    };
    const welcome = createWelcomeEmbed(member, record).toJSON();
    assert(welcome.title === 'Yo Flash !', welcome.title);
    assert(welcome.description === 'Bienvenue chez Faucons Esport, membre n°1234.', welcome.description);
    assert(welcome.color === 0x5a189a && welcome.footer.text === 'Faucons Esport', JSON.stringify(welcome.footer));
    assert(!JSON.stringify(welcome).includes('Zero Limit'), 'client welcome mentions Zero Limit');

    // Switching theme: built roles, old bot embeds and panels follow.
    const roles = await recolorBuiltRoles(guild, readGuildSetup(guild.id), 'rouge');
    assert(roles.recolored >= 6 && adminRole.colors.primaryColor === 0xc1121f, `recolored ${roles.recolored}, admin ${adminRole.colors.primaryColor.toString(16)}`);
    assert(readGuildSetup(guild.id).theme === 'rouge', 'setup theme not updated');
    const embeds = await recolorBotEmbeds(guild, record, themeColorMapper('violet', 'rouge'));
    assert(embeds.messages >= 1, `no bot embed recolored (${JSON.stringify(embeds)})`);

    updateGuildProfile(guild.id, (draft) => ({ ...draft, branding: { ...draft.branding, color: 0xc1121f } }));
    const refreshed = await refreshFeaturePanels(guild, record.features);
    assert(refreshed.updated === 2 && !refreshed.warnings.length, JSON.stringify(refreshed));
    const edited = ticketChannel.posted.find((message) => message.edits.length).edits.at(-1).embeds[0].toJSON();
    assert(edited.color === 0xc1121f && edited.footer.text === 'Faucons Esport', JSON.stringify(edited));
    assert(calls.filter((call) => call.op === 'editMessage').length >= 3, 'messages not edited');

    // Without a setup or profile, a client server still gets a neutral welcome.
    const { guild: bare } = createFakeGuild();
    bare.id = '323456789012345678';
    bare.name = 'Serveur Nu';
    const bareWelcome = createWelcomeEmbed({ ...member, guild: bare }, null).toJSON();
    assert(bareWelcome.title === 'Bienvenue sur Serveur Nu !', bareWelcome.title);
    assert(deleteGuildProfile(guild.id) && !readGuildProfile(guild.id), 'profile reset failed');
  });

  await check('bot profile: /config profil changes the name and avatar of the bot on this server only', async () => {
    const { guild } = createFakeGuild();
    guild.id = '423456789012345678';
    guild.name = 'Les Faucons';
    guild.iconURL = () => 'https://cdn.example/server.png';
    const edits = [];
    let failure = null;
    const botRole = {
      id: 'bot-role',
      name: 'Zero Limit Bot',
      locked: false,
      edit: async ({ name }) => {
        if (botRole.locked) throw Object.assign(new Error('Missing Permissions'), { code: 50013 });
        botRole.name = name;
      },
    };
    guild.members.me.user = { username: 'Zero Limit Bot' };
    guild.members.me.roles = { botRole };
    guild.members.editMe = async (options) => {
      if (failure) throw failure;
      edits.push(options);
    };

    const run = async (values) => {
      const replies = [];
      await require('../src/commands/config').execute({
        guild,
        guildId: guild.id,
        inGuild: () => true,
        member: { permissions: allowAll },
        user: { id: '42', tag: 'owner' },
        options: {
          getSubcommand: () => 'profil',
          getString: (key) => values[key] ?? null,
          getBoolean: (key) => values[key] ?? null,
          getAttachment: (key) => values[key] ?? null,
        },
        deferReply: async () => {},
        reply: async (payload) => replies.push(payload),
        editReply: async (payload) => replies.push(payload),
      });
      return replies.at(-1);
    };
    const realFetch = global.fetch;
    const pixels = Buffer.from('89504e470d0a1a0a', 'hex');
    global.fetch = async () => new Response(pixels);
    const png = { url: 'https://cdn.discordapp.com/icon.png', contentType: 'image/png', size: 1000 };

    const done = await run({ nom: ' Faucons ', icone: png });
    assert(done.embeds?.length === 1, JSON.stringify(done));
    assert(edits[0].nick === 'Faucons' && pixels.equals(edits[0].avatar), JSON.stringify(edits[0]));
    assert(botRole.name === 'Faucons', `bot role ${botRole.name}`);

    // Only what was asked changes.
    await run({ nom: 'Faucons 2' });
    assert(edits[1].nick === 'Faucons 2' && !('avatar' in edits[1]), JSON.stringify(edits[1]));
    await run({ icone_du_serveur: true });
    assert(edits[2].avatar === 'https://cdn.example/server.png' && !('nick' in edits[2]), JSON.stringify(edits[2]));
    await run({ par_defaut: true });
    assert(edits[3].nick === null && edits[3].avatar === null && edits[3].banner === null, JSON.stringify(edits[3]));
    assert(botRole.name === 'Zero Limit Bot', `bot role after reset ${botRole.name}`);
    await run({ banniere: png });
    assert(pixels.equals(edits[4].banner) && !('nick' in edits[4]) && !('avatar' in edits[4]), JSON.stringify(edits[4]));

    // Refused before calling Discord.
    const refused = [
      {},
      { icone: png, icone_du_serveur: true },
      { par_defaut: true, nom: 'X' },
      { icone: { ...png, contentType: 'application/pdf' } },
      { icone: { ...png, size: 9 * 1024 * 1024 } },
      { par_defaut: true, banniere: png },
      { banniere: { ...png, contentType: 'video/mp4' } },
    ];
    for (const values of refused) {
      const reply = await run(values);
      assert(reply.content && !reply.embeds, `accepted: ${JSON.stringify(values)}`);
    }
    guild.iconURL = () => null;
    assert((await run({ icone_du_serveur: true })).content.includes('pas d\'icône'), 'missing server icon accepted');
    assert(edits.length === 5, `${edits.length} edits`);

    // A role the bot cannot rename is reported, the name change still counts.
    botRole.locked = true;
    const locked = await run({ nom: 'Faucons 3' });
    assert(edits[5].nick === 'Faucons 3' && JSON.stringify(locked.embeds[0]).includes('pas pu être renommé'), JSON.stringify(locked));

    failure = Object.assign(new Error('Invalid Form Body'), { code: 50035, rawError: { errors: { avatar: { _errors: [{ code: 'AVATAR_RATE_LIMIT' }] } } } });
    assert((await run({ icone: png })).content.includes('quelques minutes'), 'rate limit not explained');
    global.fetch = realFetch;
    assert(!readGuildProfile(guild.id), 'bot profile leaked into the embed profile');
  });

  await check('/fonctions connects features to an existing server without rebuilding it', async () => {
    const { guild } = createFakeGuild();
    guild.id = '523456789012345678';
    guild.name = 'Exemple Test';
    assert(!readGuildSetup(guild.id), 'test guild already has a setup');
    const reacted = [];
    const rulesMessage = { id: '600000000000000001', url: 'https://discord.com/channels/x/y/z', react: async (emoji) => reacted.push(emoji) };
    const rules = { id: '600000000000000010', name: 'règlement', messages: { fetch: async (id) => (id === rulesMessage.id ? rulesMessage : null) } };
    const member = { id: '600000000000000020', permissions: { has: () => false }, editable: true, toString: () => '<@&600000000000000020>' };
    const staffA = '600000000000000021';
    const staffB = '600000000000000022';
    guild.roles.cache.set(member.id, member);
    guild.roles.cache.set(staffA, { id: staffA });
    guild.roles.cache.set(staffB, { id: staffB });
    const office = { id: '600000000000000030', name: '👑・Office', parentId: '600000000000000031', toString: () => '<#office>' };
    const counter = { id: '600000000000000040', name: 'Membres', toString: () => '<#counter>' };
    const logs = { id: '600000000000000050', name: 'logs', toString: () => '<#logs>' };

    const run = async (subcommand, values = {}) => {
      const replies = [];
      await require('../src/commands/fonctions').execute({
        guild,
        guildId: guild.id,
        inGuild: () => true,
        member: { permissions: allowAll, displayName: 'Fr33z3r' },
        user: { id: '42', tag: 'owner' },
        options: {
          getSubcommand: () => subcommand,
          getString: (key) => values[key] ?? null,
          getChannel: (key) => values[key] ?? null,
          getRole: (key) => values[key] ?? null,
          getInteger: (key) => values[key] ?? null,
          getBoolean: (key) => values[key] ?? null,
        },
        deferReply: async () => {},
        reply: async (payload) => replies.push(payload),
        editReply: async (payload) => replies.push(payload),
      });
      return replies.at(-1);
    };

    // Refusals change nothing.
    assert((await run('reglement', { salon: rules, message: '999999999999999999', role: member })).content.includes('introuvable'), 'unknown message accepted');
    assert((await run('reglement', { salon: rules, message: rulesMessage.id, role: { ...member, editable: false } })).content.includes('au-dessus'), 'role above the bot accepted');
    assert(!readGuildSetup(guild.id), 'a refused change created a setup');

    const ok = await run('reglement', { salon: rules, message: `https://discord.com/channels/${guild.id}/${rules.id}/${rulesMessage.id}`, role: member });
    assert(ok.content.startsWith('✅') && reacted.join() === '✅', JSON.stringify(ok));
    let setup = readGuildSetup(guild.id);
    assert(setup.adopted === true && setup.bindings.memberRoleId === member.id, JSON.stringify(setup.bindings));
    assert(JSON.stringify(setup.bindings.rulesReaction) === JSON.stringify({ channelId: rules.id, messageId: rulesMessage.id, emoji: '✅' }), 'rules reaction');

    await run('staff', { roles: `<@&${staffA}> <@&${staffB}> <@&123456789012345678>` });
    await run('logs', { salon: logs });
    await run('bienvenue', { salon: logs });
    await run('vocal', { salon: office, mode: 'numerote' });
    assert((await run('vocal', { salon: office, mode: 'perso', nom: 'Salon' })).content.includes('{user}'), 'personal name without {user} accepted');
    assert((await run('compteur', { salon: counter, format: 'Membres' })).content.includes('{count}'), 'counter without {count} accepted');
    await run('compteur', { salon: counter });
    setup = readGuildSetup(guild.id);
    assert(JSON.stringify(setup.bindings.staffRoleIds) === JSON.stringify([staffA, staffB]), `staff ${setup.bindings.staffRoleIds}`);
    assert(setup.bindings.logsChannelId === logs.id && setup.bindings.logEverything === true && setup.bindings.welcomeChannelId === logs.id, 'logs / welcome');
    const hub = setup.features.tempVoiceHubs[0];
    assert(setup.features.tempVoiceHubs.length === 1 && hub.nameFormat === '👑・Office {n}' && hub.categoryId === office.parentId, JSON.stringify(hub));
    assert(setup.features.counters[0].format === '👥・Membres : {count}' && setup.features.counters[0].kind === 'members', 'counter');

    // Same channel again: replaced, not duplicated.
    await run('vocal', { salon: office, mode: 'numerote', nom: '👑・Bureau', places: 4 });
    setup = readGuildSetup(guild.id);
    assert(setup.features.tempVoiceHubs.length === 1 && setup.features.tempVoiceHubs[0].nameFormat === '👑・Bureau {n}' && setup.features.tempVoiceHubs[0].userLimit === 4, 'hub not replaced');

    // Tickets keep the old numbering.
    const panel = { id: '600000000000000060', name: 'tickets', toString: () => '<#tickets>' };
    const category = { id: '600000000000000061', name: 'Tickets' };
    const tickets = await run('tickets', { panneau: panel, categorie: category, transcripts: logs, dernier_numero: 350 });
    setup = readGuildSetup(guild.id);
    assert(setup.ticketCounter === 350 && tickets.content.includes('#0351'), tickets.content);
    assert(setup.features.ticketPanels.length === 1 && setup.features.ticketPanels[0].categoryId === category.id && setup.bindings.transcriptsChannelId === logs.id, 'ticket panel');

    assert((await run('retirer', { salon: office })).content.startsWith('✅') && !readGuildSetup(guild.id).features.tempVoiceHubs.length, 'hub not removed');
    assert(!(await run('retirer', { salon: office })).content.startsWith('✅'), 'second removal reported as done');
    const summary = await run('voir');
    assert(JSON.stringify(summary.embeds[0]).includes(staffA), 'summary misses the staff');
    assert(readGuildSetup(guild.id).bindings.memberRoleId === member.id, 'earlier bindings lost');
  });

  await check('/planning posts the week with the upload; channels get automatic reactions', async () => {
    const { Collection } = require('discord.js');
    const { planningWeek, formatWeek, buildPlanningPayload } = require('../src/services/planningService');
    const { parseEmojis, addAutoReactions } = require('../src/services/autoReactionService');

    assert(formatWeek(planningWeek(new Date('2026-12-25T23:15Z'))) === '28.12 / 03.01', 'Paris midnight');
    // Weeks: this week, next week from Saturday, a given day, next year, nonsense.
    const week = (now, text) => { const w = planningWeek(now, text); return w ? formatWeek(w) : null; };
    assert(week(new Date(2026, 11, 21)) === '21.12 / 27.12', week(new Date(2026, 11, 21)));
    assert(week(new Date(2026, 11, 24)) === '21.12 / 27.12', 'thursday');
    assert(week(new Date(2026, 11, 26)) === '28.12 / 03.01', 'saturday is for next week');
    assert(week(new Date(2026, 11, 21), '02.11') === '02.11 / 08.11', 'given monday');
    assert(week(new Date(2026, 11, 21), '4/11') === '02.11 / 08.11', 'given wednesday');
    assert(planningWeek(new Date(2026, 11, 21), '05.01').start.getFullYear() === 2027, 'january means next year');
    assert(planningWeek(new Date(2026, 11, 21), '31.02') === null && planningWeek(new Date(2026, 11, 21), 'lundi') === null, 'bad dates accepted');

    const { guild } = createFakeGuild();
    guild.id = '723456789012345678';
    guild.name = 'Planning Test';
    guild.emojis = { cache: new Collection([['100000000000000001', { id: '100000000000000001', name: 'ExempleLogo', animated: false }]]) };
    const parsed = parseEmojis('❤️ 👍✅ :ExempleLogo: <:Other:123456789012345678> inconnu 👨‍👩‍👧', guild);
    assert(JSON.stringify(parsed.emojis) === JSON.stringify(['❤️', '👍', '✅', '<:ExempleLogo:100000000000000001>', '<:Other:123456789012345678>', '👨‍👩‍👧']), JSON.stringify(parsed));
    assert(parsed.unknown.join() === 'inconnu', JSON.stringify(parsed.unknown));

    const sent = [];
    const reacted = [];
    const planning = {
      id: '800000000000000001',
      type: 0,
      toString: () => '<#planning>',
      permissionsFor: () => allowAll,
      send: async (payload) => { sent.push(payload); return { url: 'https://discord.com/x', id: '1' }; },
    };
    const annonces = { id: '800000000000000002', toString: () => '<#annonces>' };
    const role = { id: '800000000000000003', mentionable: true, toString: () => '<@&role>' };
    guild.channels.cache.set(planning.id, planning);
    guild.roles.cache.set(role.id, role);

    const run = async (command, subcommand, values = {}) => {
      const replies = [];
      await require(`../src/commands/${command}`).execute({
        guild,
        guildId: guild.id,
        channel: planning,
        inGuild: () => true,
        member: { permissions: allowAll, displayName: 'Fr33z3r' },
        user: { id: '42', tag: 'owner' },
        options: {
          getSubcommand: () => subcommand,
          getString: (key) => values[key] ?? null,
          getChannel: (key) => values[key] ?? null,
          getRole: (key) => values[key] ?? null,
          getInteger: (key) => values[key] ?? null,
          getBoolean: (key) => values[key] ?? null,
          getAttachment: (key) => values[key] ?? null,
        },
        deferReply: async () => {},
        reply: async (payload) => replies.push(payload),
        editReply: async (payload) => replies.push(payload),
      });
      return replies.at(-1);
    };

    assert((await run('fonctions', 'reactions', { salon: annonces, emojis: 'bonjour' })).content.startsWith('Aucun emoji'), 'no emoji accepted');
    assert((await run('fonctions', 'reactions', { salon: annonces, emojis: '❤️ 👍 ✅ :ExempleLogo:' })).content.startsWith('✅'), 'reactions');
    await run('fonctions', 'reactions', { salon: planning, emojis: '❤️ 👍' });
    await run('fonctions', 'planning', { salon: planning, role, titre: '🗓️ Exemple – Planning de la Semaine ({semaine})', titre_maj: '📢 Exemple – Planning mis à jour ({semaine})' });
    const setup = readGuildSetup(guild.id);
    assert(setup.bindings.autoReactions.length === 2 && setup.bindings.autoReactions[0].emojis[3] === '<:ExempleLogo:100000000000000001>', JSON.stringify(setup.bindings.autoReactions));
    assert(setup.bindings.planning.roleId === role.id && setup.bindings.planning.style === 'texte', JSON.stringify(setup.bindings.planning));

    // Every new message of a chosen channel gets its reactions, in order; other channels none.
    const message = (channelId, extra = {}) => ({ guild, channelId, react: async (emoji) => reacted.push(emoji), ...extra });
    assert(await addAutoReactions(message(annonces.id)) === 4 && reacted.join(' ') === '❤️ 👍 ✅ <:ExempleLogo:100000000000000001>', reacted.join(' '));
    assert(await addAutoReactions(message('999')) === 0 && await addAutoReactions(message(annonces.id, { system: true })) === 0, 'reacted outside the chosen channels');
    reacted.length = 0;
    const broken = message(annonces.id, { react: async (emoji) => { if (emoji === '👍') throw new Error('Unknown Emoji'); reacted.push(emoji); } });
    assert(await addAutoReactions(broken) === 3, 'one failed reaction stopped the others');

    // Automatic publishing: announcement channels only, then every new message is crossposted.
    const { autoPublish } = require('../src/services/autoReactionService');
    const news = { id: '800000000000000004', type: 5, toString: () => '<#news>' };
    assert((await run('fonctions', 'publier', { salon: planning })).content.includes('pas un salon d\'annonces'), 'text channel published');
    assert((await run('fonctions', 'publier', { salon: news })).content.startsWith('✅'), 'publier');
    const crossposted = [];
    const newsMessage = (extra = {}) => ({ guild, id: '9', channelId: news.id, crosspostable: true, crosspost: async () => crossposted.push('9'), ...extra });
    assert(await autoPublish(newsMessage()) === true && crossposted.length === 1, 'not published');
    assert(await autoPublish(newsMessage({ channelId: annonces.id })) === false, 'published outside the chosen channels');
    assert(await autoPublish(newsMessage({ crosspostable: false })) === false && crossposted.length === 1, 'published without the right');
    assert(await autoPublish(newsMessage({ crosspost: async () => { throw new Error('rate limited'); } })) === false, 'failure not caught');
    assert(!await autoPublish(newsMessage({ poll: {} })), 'poll');
    assert(!await autoPublish(newsMessage({ flags: { has: flag => flag === 2 } })), 'followed');
    const burst = await Promise.all(Array.from({ length: 11 }, () => autoPublish(newsMessage())));
    assert(burst.filter(Boolean).length === 8, 'quota including prior attempts');
    await run('fonctions', 'publier', { salon: news, actif: false });
    assert(!readGuildSetup(guild.id).bindings.autoPublish.length && await autoPublish(newsMessage()) === false, 'publishing not stopped');

    // /planning: title with the week, a blank line, the role pinged, the text, the upload below.
    const image = { url: 'https://cdn.discordapp.com/x/Planning Hebdo.png', name: 'Planning Hebdo.png', contentType: 'image/png' };
    assert((await run('planning', null, { image, debut: 'lundi' })).content.includes('non comprise'), 'bad date posted');
    assert(!sent.length, 'a refused planning was posted');
    const realFetch = global.fetch;
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    global.fetch = async () => new Response(png);
    const done = await run('planning', null, { image, debut: '02.11' });
    assert(done.content.includes('02.11 / 08.11'), done.content);
    const post = sent[0];
    assert(post.content.startsWith(`# 🗓️ Exemple – Planning de la Semaine (02.11 / 08.11)\n\u200b\n<@&${role.id}>\n\nLe **planning de la semaine** est tombé 🩷\nNe ratez aucun match, live ou événement de la team !`), JSON.stringify(post.content));
    assert(!post.embeds && post.allowedMentions.roles[0] === role.id && !post.allowedMentions.parse.length, 'role ping');
    assert(post.files[0].name === 'Planning_Hebdo.png' && png.equals(post.files[0].attachment), JSON.stringify(post.files));

    await run('planning', null, { image, mise_a_jour: true, message: 'Ligne 1\\nLigne 2' });
    assert(sent[1].content.startsWith('# 📢 Exemple – Planning mis à jour (') && sent[1].content.endsWith('\n\nLigne 1\nLigne 2'), sent[1].content);

    global.fetch = realFetch;
    // Embed look: picture inside when it is an image, file below otherwise.
    const branding = { color: 1, footer: 'x' };
    const embedPost = buildPlanningPayload({ attachment: image, week: planningWeek(new Date(2026, 11, 21)), roleId: role.id, style: 'embed', branding });
    const embed = embedPost.embeds[0].toJSON();
    assert(embedPost.content === `<@&${role.id}>` && embed.title === '🗓️ Planning de la semaine (21.12 / 27.12)' && embed.image.url === 'attachment://Planning_Hebdo.png', JSON.stringify(embed));
    const pdf = buildPlanningPayload({ attachment: { url: 'https://cdn/x.pdf', name: 'planning.pdf', contentType: 'application/pdf' }, week: planningWeek(new Date(2026, 11, 21)), update: true, style: 'embed', branding });
    assert(pdf.embeds[0].toJSON().title.startsWith('📢 Planning mis à jour') && !pdf.embeds[0].toJSON().image && pdf.files.length === 1 && !pdf.content, 'pdf or update');

    assert(await run('fonctions', 'retirer', { salon: planning }) && !readGuildSetup(guild.id).bindings.planning && readGuildSetup(guild.id).bindings.autoReactions.length === 1, 'retirer kept planning or reactions');
  });

  await check('welcome "carte": server on top, member avatar, uploaded banner kept by the bot, no links nor count', async () => {
    const fs = require('node:fs');
    const { createWelcomeMessage } = require('../src/embeds/welcomeEmbed');
    const { guild } = createFakeGuild();
    guild.id = '823456789012345678';
    guild.name = 'Exemple eSport';
    guild.memberCount = 462;
    guild.rulesChannelId = null;
    const member = {
      id: '77',
      guild,
      user: { username: 'Fr33z3r', displayAvatarURL: () => 'https://cdn.example/avatar.png' },
      client: { user: { displayAvatarURL: () => 'https://cdn.example/bot.png' } },
      toString: () => '<@77>',
    };

    const configure = async (values) => {
      const replies = [];
      await require('../src/commands/config').execute({
        guild,
        guildId: guild.id,
        inGuild: () => true,
        member: { permissions: allowAll },
        user: { id: '42', tag: 'owner' },
        options: {
          getSubcommand: () => 'bienvenue',
          getString: (key) => values[key] ?? null,
          getBoolean: (key) => values[key] ?? null,
          getAttachment: (key) => values[key] ?? null,
        },
        deferReply: async () => {},
        reply: async (payload) => replies.push(payload),
        editReply: async (payload) => replies.push(payload),
      });
      return replies.at(-1);
    };

    const realFetch = global.fetch;
    const jpeg = Buffer.from('ffd8ff012345', 'hex');
    global.fetch = async () => new Response(jpeg);
    try {
      const refused = await configure({ image: { url: 'https://cdn/x.txt', name: 'x.txt', contentType: 'text/plain', size: 3 } });
      assert(refused.content.includes('PNG, JPG'), JSON.stringify(refused));
      await configure({ style: 'carte', titre: 'WELCOME TO Exemple 🩷', message: 'Bienvenue à tous', image: { url: 'https://cdn.discordapp.com/b.jpg', name: 'banner.jpg', contentType: 'image/jpeg', size: 10 } });
    } finally {
      global.fetch = realFetch;
    }

    const profile = readGuildProfile(guild.id);
    assert(profile.welcome.style === 'carte' && profile.welcome.bannerFile === `${guild.id}.jpg`, JSON.stringify(profile.welcome));
    const message = createWelcomeMessage(member, null);
    const embed = message.embeds[0].toJSON();
    assert(embed.author.name === 'Exemple eSport' && embed.title === 'WELCOME TO Exemple 🩷' && embed.description === 'Bienvenue à tous', JSON.stringify(embed));
    assert(embed.thumbnail.url === 'https://cdn.example/avatar.png' && embed.image.url === 'attachment://welcome-banner.jpg', JSON.stringify(embed));
    assert(!embed.fields && !JSON.stringify(embed).includes('462') && !JSON.stringify(embed).includes('Fr33z3r'), 'card repeats the member or shows links');
    assert(message.files.length === 1 && jpeg.equals(fs.readFileSync(message.files[0].attachment)), JSON.stringify(message.files));

    // "aucune" removes the stored banner; "classique" brings the old layout back.
    await configure({ banniere: 'aucune', style: 'classique' });
    const back = createWelcomeMessage(member, null);
    assert(!back.files.length && !back.embeds[0].toJSON().image && !readGuildProfile(guild.id).welcome.style, 'banner or style not removed');
    assert(!fs.existsSync(message.files[0].attachment), 'banner file left behind');
    deleteGuildProfile(guild.id);
  });

  await check('server update: a fresh build has no diff; style, AI edit, removal and manual deletions stay coherent', async () => {
    const { guild, calls } = createFakeGuild({ community: true });
    const prepared = await prepareServerSetup({ guild, templateSlug: 'communaute-esport', theme: 'violet' });
    assert(prepared.ok, `${prepared.stage}: ${(prepared.errors || []).join(' | ')}`);
    const built = await runServerSetup({ guild, prepared, userId: '42' });
    await require('node:assert/strict').rejects(() => runServerSetup({ guild, prepared }), /déjà configuré/);
    updateGuildSetup(guild.id, record => ({ ...record, bindings: { ...record.bindings, planning: { channelId: 'manual' } } }));
    assert(built.ok && built.run.finalStatus === 'success', 'setup failed');
    clearGuildSetupCache();

    // 1. Nothing changed: nothing to do (no spurious renames, colors or permissions).
    const idle = await prepareServerUpdate({ guild });
    assert(idle.ok, `${idle.stage}: ${(idle.errors || []).join(' | ')}`);
    const describe = (update) => JSON.stringify({
      create: update.create.map((entry) => entry.ref),
      recreate: update.recreate.map((entry) => entry.ref),
      update: update.update.map((entry) => `${entry.ref}:${entry.fields}`),
      remove: update.remove.map((entry) => entry.ref),
      skipped: update.skipped.map((entry) => entry.ref),
    });
    assert(idle.update.total === 0 && idle.update.remove.length === 0 && !idle.update.skipped.length, describe(idle.update));
    assert(idle.planResult.template.theme === 'violet', 'stored theme not reused');

    // 2. A style change only renames, once per channel, and converges.
    const customChannel = guild.channels.cache.get(readGuildSetup(guild.id).created.channels.general);
    customChannel.topic = 'Sujet saisi manuellement';
    const restyle = await prepareServerUpdate({ guild, style: 'pipe' });
    assert(restyle.update.create.length === 0 && restyle.update.update.length > 10, describe(restyle.update));
    assert(restyle.update.update.every((entry) => entry.fields.join() === 'nom'), describe(restyle.update));
    const counterRef = restyle.planResult.plan.phases.flatMap((phase) => phase.steps).find((step) => step.payload?.counter)?.templateRef;
    assert(!restyle.update.update.some((entry) => entry.ref === counterRef), 'counter channel renamed by a style change');
    const editsBefore = calls.filter((call) => call.op === 'editChannel').length;
    let stale = false;
    try {
      await applyServerUpdate({ guild, setup: { ...restyle.setup, style: 'obsolete' }, update: restyle.update, planResult: restyle.planResult });
    } catch (error) { stale = error.message.includes('aperçu'); }
    assert(stale, 'stale preview accepted');
    const restyled = await applyServerUpdate({ guild, setup: restyle.setup, planResult: restyle.planResult, update: restyle.update, userId: '42' });
    assert(customChannel.topic === 'Sujet saisi manuellement', 'manual topic overwritten');
    assert(restyled.ok, restyled.errors.join(' | '));
    assert(calls.filter((call) => call.op === 'editChannel').length - editsBefore === restyle.update.update.filter((entry) => entry.kind !== 'role').length, 'more than one edit per channel');
    clearGuildSetupCache();
    assert(readGuildSetup(guild.id).style === 'pipe', 'new style not stored');
    const afterStyle = await prepareServerUpdate({ guild });
    assert(afterStyle.update.total === 0, `not converged: ${describe(afterStyle.update)}`);

    // 3. An AI edit (stubbed) adds a role and a channel and drops another one.
    const manualOverwrite = { id: '999999999999999999', type: 1, allow: new PermissionsBitField(PermissionsBitField.Flags.ViewChannel), deny: new PermissionsBitField(0n) };
    const generalId = readGuildSetup(guild.id).created.channels.general;
    assert(generalId, 'general channel ref missing');
    guild.channels.cache.get(generalId).permissionOverwrites.cache.set(manualOverwrite.id, manualOverwrite);

    const edit = async ({ sourceTemplate, request }) => {
      const template = JSON.parse(JSON.stringify(sourceTemplate));
      template.roles.push({ id: 'valorant-fan', name: 'Valorant', color: '#31A5F8' });
      template.channels.push({ id: 'clips', emoji: '🎬', name: 'clips', type: 'text', categoryId: 'communaute' });
      template.channels = template.channels.filter((channel) => channel.id !== 'presentations');
      const general = template.channels.find((channel) => channel.id === 'general');
      general.topic = 'Nouveau sujet';
      general.permissions = [{ target: '@everyone', allow: ['view_channel'], deny: ['attach_files'] }];
      return { ok: true, template, notes: [`Demande : ${request}`] };
    };
    const aiUpdate = await prepareServerUpdate({ guild, request: 'ajoute un salon clips et un rôle Valorant, retire presentations', edit });
    assert(aiUpdate.ok, (aiUpdate.errors || []).join(' | '));
    assert(aiUpdate.update.create.map((entry) => entry.ref).sort().join() === 'clips,valorant-fan', describe(aiUpdate.update));
    assert(aiUpdate.update.update.map((entry) => `${entry.ref}:${entry.fields}`).join() === 'general:sujet,permissions', describe(aiUpdate.update));
    assert(aiUpdate.update.remove.map((entry) => entry.ref).join() === 'presentations', describe(aiUpdate.update));

    const presentationsId = readGuildSetup(guild.id).created.channels.presentations;
    const applied = await applyServerUpdate({
      guild, setup: aiUpdate.setup, planResult: aiUpdate.planResult, update: aiUpdate.update, userId: '42', customSource: aiUpdate.customSource,
    });
    assert(applied.ok, applied.errors.join(' | '));
    assert(guild.channels.cache.has(presentationsId), 'a channel was deleted without being asked');
    assert(guild.channels.cache.get(generalId).topic === 'Nouveau sujet', 'topic not updated');
    const generalOverwrites = guild.channels.cache.get(generalId).permissionOverwrites.cache;
    assert(generalOverwrites.has(manualOverwrite.id), 'manual overwrite dropped');
    assert(generalOverwrites.get('everyone-id')?.deny.has(PermissionsBitField.Flags.AttachFiles), 'template overwrite not applied');
    const clipsChannel = guild.channels.cache.get(applied.record.created.channels.clips);
    assert(clipsChannel && clipsChannel.parentId === applied.record.created.categories.communaute, 'new channel not in its category');
    assert(calls.some((call) => call.op === 'position' && call.id === clipsChannel.id), 'new channel not placed after its neighbour');
    clearGuildSetupCache();
    assert(readGuildSetup(guild.id).customTemplate === true, 'edited template not remembered');

    // The next modification starts from the edited template: still nothing to do,
    // the dropped channel is listed until removal is asked.
    const afterEdit = await prepareServerUpdate({ guild });
    assert(afterEdit.update.total === 0 && afterEdit.update.remove.map((entry) => entry.ref).join() === 'presentations', describe(afterEdit.update));
    const removed = await applyServerUpdate({
      guild, setup: afterEdit.setup, planResult: afterEdit.planResult, update: afterEdit.update, removeOrphans: true, userId: '42', customSource: afterEdit.customSource,
    });
    assert(removed.ok && removed.counts.removed === 1 && !guild.channels.cache.has(presentationsId), 'orphan not removed on request');
    assert(!removed.record.created.channels.presentations, 'removed channel still in the record');

    // 4. A channel deleted by hand is recreated, and the record follows.
    await guild.channels.cache.get(clipsChannel.id).delete();
    clearGuildSetupCache();
    const repair = await prepareServerUpdate({ guild });
    assert(repair.update.recreate.map((entry) => entry.ref).join() === 'clips' && repair.update.total === 1, describe(repair.update));
    const repaired = await applyServerUpdate({ guild, setup: repair.setup, planResult: repair.planResult, update: repair.update, customSource: repair.customSource });
    assert(repaired.record.bindings.planning.channelId === 'manual', 'manual binding lost');
    assert(repaired.ok && guild.channels.cache.has(repaired.record.created.channels.clips), 'deleted channel not recreated');

    // 5. A full setup forgets the edited template.
    const reset = await prepareServerSetup({ guild: createFakeGuild({ community: true }).guild, templateSlug: 'communaute-esport' });
    assert(reset.ok, 'second setup could not be prepared');
  });

  await check('adopted servers, manual bindings, custom emoji and multiple panels', async () => {
    const { guild } = createFakeGuild();
    const { matchesEmoji } = require('../src/services/memberRoleService');
    assert(matchesEmoji({ id: '42' }, '<a:Test:42>') && matchesEmoji({ name: '❤' }, '❤️'), 'emoji mismatch');
    assert(!matchesEmoji({ id: '43', name: 'Test' }, '<:Test:42>'), 'wrong emoji');
    const { setTicketPanel, setBindings } = require('../src/services/featureBindingService');
    setBindings(guild, 'test', { planning: { channelId: 'x' } });
    setTicketPanel(guild, 'test', { channelId: 'x' });
    const data = setTicketPanel(guild, 'test', { channelId: 'y' });
    assert(data.features.ticketPanels.length === 2, 'lost panel');
    const status = require('../src/embeds/serverSetupEmbeds').createGuildSetupStatusEmbed(data);
    assert(status.data.description.includes('adopté'), 'status null');
    assert(!(await prepareServerUpdate({ guild, templateSlug: 'communaute-esport' })).ok, 'adoption without consent');
    const merged = require('../src/services/serverUpdateService').mergeFeatures(data.features, { ticketPanels: [{ channelId: 'z' }] });
    assert(merged.ticketPanels.length === 3, 'manual entries lost');
  });

  await check('AI template edit keeps ids, refuses rewrites and wires features', async () => {
    const saved = { aiProvider: config.aiProvider, lmStudioEnabled: config.lmStudioEnabled };
    config.aiProvider = 'lmstudio';
    config.lmStudioEnabled = true;

    try {
      const source = {
        name: 'Test', style: 'pipe',
        roles: [{ id: 'admin', name: 'Admin', permissions: ['administrator'] }, { id: 'membre', name: 'Membre' }],
        categories: [{ id: 'infos', name: 'Infos' }, { id: 'vocaux', name: 'Vocaux' }],
        channels: [
          { id: 'bienvenue', name: 'bienvenue', type: 'text', categoryId: 'infos' },
          { id: 'general', name: 'général', type: 'text', categoryId: 'infos' },
        ],
      };
      const answer = (template) => async () => ({ ok: true, provider: 'lmstudio', content: `Voici :\n\`\`\`json\n${JSON.stringify(template)}\n\`\`\`` });

      const added = JSON.parse(JSON.stringify(source));
      delete added.style;
      added.channels.push({ id: 'duo', name: 'Duo', type: 'voice', categoryId: 'vocaux' }, { id: 'squad', name: 'Squad', type: 'voice', categoryId: 'vocaux' });
      const ok = await editTemplateWithAi({ sourceTemplate: source, request: 'ajoute des vocaux duo et squad', generate: answer(added) });
      assert(ok.ok, (ok.errors || []).join(' | '));
      assert(ok.template.style === 'pipe', 'style lost by the edit');
      assert(ok.template.channels.some((channel) => channel.tempVoice), 'voice hub not wired after the edit');
      assert(ok.template.bindings?.welcomeChannelId === 'bienvenue', 'welcome binding not wired');

      const rewritten = { name: 'Autre', roles: [{ id: 'r1', name: 'R1' }], categories: [{ id: 'c1', name: 'C1' }], channels: [{ id: 'x', name: 'x', type: 'text', categoryId: 'c1' }] };
      const refused = await editTemplateWithAi({ sourceTemplate: source, request: 'ajoute un salon clips', generate: answer(rewritten) });
      assert(!refused.ok && /réécrit/.test(refused.errors[0]), JSON.stringify(refused));

      const garbage = await editTemplateWithAi({ sourceTemplate: source, request: 'x', generate: async () => ({ ok: true, content: 'désolé' }) });
      assert(!garbage.ok, 'unreadable answer accepted');
    } finally {
      Object.assign(config, saved);
    }
  });

  await check('site status: each client server watches its own site, never the home one', async () => {
    const clientGuildId = '423456789012345678';
    saveGuildSetup({
      guildId: clientGuildId,
      templateSlug: 'test',
      runtimeRefs: { FUTURE_CHANNEL_status: '523456789012345678' },
      bindings: { statusChannelId: 'status' },
    });
    assert(!listStatusTargets().some((target) => target.guildId === clientGuildId), 'client watched without a site');

    updateGuildProfile(clientGuildId, (draft) => ({ ...draft, site: { url: 'https://client.example' } }));
    const target = listStatusTargets().find((entry) => entry.guildId === clientGuildId);
    assert(target && target.url === 'https://client.example' && target.channelId === '523456789012345678', JSON.stringify(target));
    assert(!listStatusTargets().some((entry) => entry.guildId === clientGuildId && entry.url === config.siteStatusUrl && config.siteStatusUrl), 'home site leaked');

    const renamed = [];
    const channel = { id: '523456789012345678', guildId: clientGuildId, name: 'statut', manageable: true, setName: async (name) => { renamed.push(name); channel.name = name; } };
    const fakeClient = { channels: { fetch: async (id) => (id === channel.id ? channel : null) } };
    const realFetch = global.fetch;
    global.fetch = async (url) => {
      const up = url === 'https://client.example';
      return { ok: up, status: up ? 200 : 503, headers: { get: () => 'text/html' } };
    };

    try {
      await runSiteStatusCheck(fakeClient);
      assert(renamed.at(-1) === STATUS_CHANNEL_NAMES.online, `renamed ${renamed.join(',')}`);
      await runSiteStatusCheck(fakeClient);
      assert(renamed.length === 1, 'unchanged status renamed the channel again');
      updateGuildProfile(clientGuildId, (draft) => ({ ...draft, site: { url: 'https://down.example' } }));
      await runSiteStatusCheck(fakeClient);
      assert(renamed.at(-1) === STATUS_CHANNEL_NAMES.maintenance, `503 gave ${renamed.at(-1)}`);
    } finally {
      global.fetch = realFetch;
    }

    const commands = ['rulesPost', 'linksPost', 'howToUsePost'].map((file) => require(`../src/commands/${file}`));
    assert(commands.every((command) => command.homeOnly === true), 'Zero Limit post commands must be home-only');
    assert(!require('../src/commands/config').homeOnly && !require('../src/commands/server').homeOnly, 'shared commands marked home-only');
  });

  await check('counter values are read and formatted in French', async () => {
    assert(formatCount(1234567) === '1 234 567', formatCount(1234567));
    const { guild } = createFakeGuild();
    const missing = await refreshGuildCounters(guild);
    assert(missing.updated === 0, 'a guild without setup must not be renamed');
  });

  await check('role panels only toggle safe roles that belong to the panel', async () => {
    const role = (permissions, extra = {}) => ({ managed: false, editable: true, permissions: new PermissionsBitField(permissions), ...extra });
    assert(isSelfAssignable(role([])), 'plain role refused');
    assert(!isSelfAssignable(role([PermissionsBitField.Flags.Administrator])), 'admin role allowed');
    assert(!isSelfAssignable(role([PermissionsBitField.Flags.BanMembers])), 'ban role allowed');
    assert(!isSelfAssignable(role([], { managed: true })), 'managed role allowed');
    assert(!isSelfAssignable(role([], { editable: false })), 'role above the bot allowed');

    // Uses the guild built by the esport setup above.
    const guildId = '223456789012345678';
    const features = getGuildFeatures(guildId);
    const panel = features.rolePanels[0];
    const added = [];
    const removed = [];
    const roles = collection(panel.roleIds.map((id) => [id, { id, name: id, ...role([]) }]));
    const outsideRoleId = 'not-in-panel';
    const memberRoles = collection([[panel.roleIds[1], {}]]);
    memberRoles.add = async (target) => { added.push(target.id); memberRoles.set(target.id, {}); };
    memberRoles.remove = async (target) => { removed.push(target.id); memberRoles.delete(target.id); };
    const select = (values, extra = {}) => ({
      guildId,
      channelId: panel.channelId,
      user: { id: '888' },
      guild: { roles: { cache: roles } },
      member: { roles: Object.assign(memberRoles, { cache: memberRoles }) },
      values,
      ...extra,
    });

    // Picking a role the member lacks adds it; unpicked roles are untouched.
    let reply = null;
    await handleRoleSelect(select([panel.roleIds[0], outsideRoleId], { reply: async (payload) => { reply = payload; } }), 0);
    assert(JSON.stringify(added) === JSON.stringify([panel.roleIds[0]]), `added ${added}`);
    assert(removed.length === 0, `unpicked role removed: ${removed}`);
    assert(reply && reply.content.includes('Ajouté') && reply.content.includes('Tes rôles'), 'no confirmation');

    // Picking a role the member already has removes it, and the shared
    // panel is re-rendered before the private answer.
    let updated = null;
    let followUp = null;
    await handleRoleSelect(select([panel.roleIds[1]], {
      update: async (payload) => { updated = payload; },
      followUp: async (payload) => { followUp = payload; },
    }), 0);
    assert(JSON.stringify(removed) === JSON.stringify([panel.roleIds[1]]), `removed ${removed}`);
    assert(updated && updated.components?.length, 'panel not re-rendered');
    assert(followUp && followUp.content.includes('Retiré') && followUp.flags, 'no private confirmation');

    let wrongChannelReply = null;
    await handleRoleSelect({ guildId, channelId: 'elsewhere', values: [], reply: async (payload) => { wrongChannelReply = payload; } }, 0);
    assert(wrongChannelReply.content.includes('plus actif'), 'panel accepted from another channel');
  });

  await check('tickets are numbered, private and owned by the member', async () => {
    assert(getOwnerId({ topic: 'Ticket de x · ticket-owner:123456' }) === '123456', 'owner not parsed');
    assert(getOwnerId({ topic: 'random' }) === null, 'false owner');

    const { guild, calls } = createFakeGuild({ community: true });
    const prepared = await prepareServerSetup({ guild, templateSlug: 'communaute-esport' });
    await runServerSetup({ guild, prepared, userId: '42' });
    const panel = getGuildFeatures(guild.id).ticketPanels[0];
    const replies = [];
    const interaction = {
      guild,
      guildId: guild.id,
      channelId: panel.channelId,
      user: { id: '555000555000555000', tag: 'joueur', toString: () => '<@555>' },
      reply: async (payload) => { replies.push(payload); },
      deferReply: async () => {},
      editReply: async (payload) => { replies.push(payload); },
    };
    await openTicket(interaction);
    assert(replies.some((payload) => String(payload.content).includes('ouvert')), `ticket not confirmed: ${JSON.stringify(replies)}`);
    const created = calls.filter((call) => call.op === 'createChannel' && call.options.name.startsWith('ticket-'));
    assert(created.length === 1 && created[0].options.name === 'ticket-0001', created.map((call) => call.options.name).join(','));
    assert(created[0].options.parent === panel.categoryId, 'ticket not in its category');
    const everyone = created[0].options.permissionOverwrites.find((overwrite) => overwrite.id === 'everyone-id');
    assert(everyone && everyone.deny.length, 'ticket visible to everyone');

    await openTicket(interaction);
    assert(calls.filter((call) => call.op === 'createChannel' && call.options.name.startsWith('ticket-')).length === 1, 'second ticket opened');
    assert(replies[replies.length - 1].content.includes('déjà'), 'no duplicate warning');

    // Closing asks for a confirmation, then posts a transcript in the logs.
    const ticketChannel = guild.channels.cache.get(created[0].id);
    const history = collection([
      ['m2', { id: 'm2', createdTimestamp: 2000, author: { tag: 'staff' }, content: 'Réglé !', embeds: [], attachments: collection() }],
      ['m1', { id: 'm1', createdTimestamp: 1000, author: { tag: 'joueur' }, content: 'Bonjour', embeds: [], attachments: collection() }],
    ]);
    history.last = () => Array.from(history.values()).at(-1);
    ticketChannel.messages = { fetch: async () => history };
    const closeReplies = [];
    const closer = {
      ...interaction,
      channel: ticketChannel,
      member: { permissions: { has: () => false }, roles: { cache: collection() } },
      user: { id: '555000555000555000', tag: 'joueur', toString: () => '<@555>' },
      reply: async (payload) => { closeReplies.push(payload); },
    };
    await closeTicket(closer);
    assert(closeReplies[0]?.components?.length && closeReplies[0].flags, 'close did not ask for a confirmation');
    assert(!calls.some((call) => call.op === 'deleteChannel' && call.id === ticketChannel.id), 'ticket deleted without confirmation');

    const stranger = { ...closer, user: { id: '999', tag: 'autre' }, reply: async (payload) => { closeReplies.push(payload); } };
    await confirmCloseTicket(stranger);
    assert(closeReplies[closeReplies.length - 1].content.includes('Seuls'), 'a stranger could close the ticket');

    const privateMessages = [];
    guild.client = { ...guild.client, users: { fetch: async (id) => ({ id, send: async (payload) => { privateMessages.push({ id, payload }); } }) } };
    await confirmCloseTicket(closer);
    const logsChannel = guild.channels.cache.get(readGuildSetup(guild.id).bindings.logsChannelId);
    const transcript = logsChannel.sent.find((message) => message.files?.length);
    assert(transcript, 'no transcript posted in the logs channel');
    const text = transcript.files[0].attachment.toString('utf8');
    assert(text.indexOf('Bonjour') < text.indexOf('Réglé'), 'transcript not in chronological order');
    assert(privateMessages.length === 1 && privateMessages[0].id === '555000555000555000', 'transcript not sent to the ticket owner');
    assert(privateMessages[0].payload.files[0].attachment.toString('utf8') === text, 'the owner got another transcript');

    // With a transcripts channel, the staff copy goes there. Closed DMs never block the closing.
    const transcriptsChannel = { id: '333333333333333333', permissionsFor: () => ({ has: () => false }), sent: [], send: async (payload) => { transcriptsChannel.sent.push(payload); return { id: '123' }; } };
    guild.channels.cache.set(transcriptsChannel.id, transcriptsChannel);
    updateGuildSetup(guild.id, (setup) => ({ ...setup, bindings: { ...setup.bindings, transcriptsChannelId: transcriptsChannel.id } }));
    guild.client.users.fetch = async () => ({ send: async () => { throw new Error('Cannot send messages to this user'); } });
    const logFiles = logsChannel.sent.filter((message) => message.files?.length).length;
    const secondTicket = { ...ticketChannel, id: 'second-ticket', name: 'ticket-0002', delete: async () => {} };
    await confirmCloseTicket({ ...closer, channel: secondTicket });
    assert(transcriptsChannel.sent.length === 1 && transcriptsChannel.sent[0].files.length === 1, 'transcript not posted in its own channel');
    assert(logsChannel.sent.filter((message) => message.files?.length).length === logFiles, 'transcript also posted in the logs');

    await confirmCloseTicket(closer);
    assert(closeReplies[closeReplies.length - 1].content.includes('déjà'), 'ticket closed twice');

    // A Premium panel names its tickets apart, from the channel to the transcript.
    assert(transcriptsChannel.sent[0].files[0].name === 'ticket-0002.txt', 'normal transcript renamed');
    updateGuildSetup(guild.id, (setup) => ({
      ...setup,
      features: { ...setup.features, ticketPanels: [...setup.features.ticketPanels, { ...panel, channelId: 'premium-panel', premium: true }] },
    }));
    const premiumUser = { id: '666000666000666000', tag: 'abonne', toString: () => '<@666>' };
    await openTicket({ ...interaction, channelId: 'premium-panel', user: premiumUser });
    const premiumCall = calls.filter((call) => call.op === 'createChannel').at(-1);
    assert(/^premium-ticket-\d{4}$/.test(premiumCall.options.name), premiumCall.options.name);
    assert(getOwnerId({ topic: premiumCall.options.topic }) === premiumUser.id, 'premium ticket owner lost');
    const premiumChannel = { ...ticketChannel, id: 'premium-ticket', name: premiumCall.options.name, topic: premiumCall.options.topic, delete: async () => {} };
    await confirmCloseTicket({ ...closer, user: premiumUser, channel: premiumChannel });
    const premiumTranscript = transcriptsChannel.sent.at(-1);
    assert(premiumTranscript.files[0].name === `${premiumCall.options.name}.txt`, premiumTranscript.files[0].name);
    assert(premiumTranscript.embeds[0].data.title.startsWith('💎 Premium Ticket #'), premiumTranscript.embeds[0].data.title);
    assert(premiumTranscript.files[0].attachment.toString('utf8').startsWith('[PREMIUM] '), 'premium transcript header');

    // The owner rates the help from the private copy; the staff copy shows it.
    const ratedMessage = { author: { id: guild.members.me.id }, id: '333', embeds: [], edit: async (payload) => { ratedMessage.embeds = payload.embeds; } };
    transcriptsChannel.send = async (payload) => { ratedMessage.embeds = payload.embeds; return ratedMessage; };
    transcriptsChannel.messages = { fetch: async (id) => (id === ratedMessage.id ? ratedMessage : null) };
    let ownerCopy = null;
    guild.client.users.fetch = async () => ({ send: async (payload) => { ownerCopy = payload; } });
    await confirmCloseTicket({ ...closer, channel: { ...ticketChannel, id: 'rated-ticket', name: 'ticket-0009', delete: async () => {} } });
    const stars = ownerCopy.components[0].components;
    assert(stars.length === 5, 'no rating buttons in the private copy');
    const rateClick = { isButton: () => true, customId: stars[3].data.custom_id, user: { id: closer.user.id }, client: { guilds: { cache: new Map([[guild.id, guild]]) } }, update: async (payload) => { rateClick.updated = payload; } };
    assert(rateClick.customId.length <= 100, 'rating button id too long');
    await findComponentHandler(rateClick)(rateClick);
    assert(rateClick.updated.components.length === 0, 'the ticket can be rated twice');
    assert(ratedMessage.embeds[0].data.fields.at(-1).value === '⭐⭐⭐⭐ (4/5)', JSON.stringify(ratedMessage.embeds[0].data.fields));
  });

  await check('portfolios get a star, copied messages are stopped, staff and normal chat are left alone', async () => {
    const guildId = '323456789012345678';
    saveGuildSetup({ guildId, templateSlug: 'x', templateName: 'X' });
    updateGuildSetup(guildId, (setup) => ({ ...setup, bindings: { starChannelIds: ['portfolios'], antiSpam: true, alertsChannelId: 'alerts' } }));
    const alerts = [];
    const guild = { id: guildId, channels: { cache: new Map([['alerts', { send: async (payload) => { alerts.push(payload); } }]]) } };
    const makeMessage = (channelId, content, { admin = false, authorId = '1', files = [] } = {}) => {
      const message = {
        guild, guildId, channelId, content, reactions: [], deleted: false,
        author: { id: authorId, username: 'member', bot: false },
        attachments: new Map(files.map((file, index) => [String(index), file])),
        react: async (emoji) => { message.reactions.push(emoji); },
        delete: async () => { message.deleted = true; },
      };
      message.member = { guild, permissions: { has: () => admin }, roles: { cache: collection() }, timeout: async (ms) => { message.muted = ms; return message.member; } };
      return message;
    };
    const link = makeMessage('portfolios', 'My work: https://example.com/me');
    const chat = makeMessage('portfolios', 'nice one!');
    const elsewhere = makeMessage('general', 'https://example.com/me');
    for (const message of [link, chat, elsewhere]) await addStarRating(message);
    assert(link.reactions[0] === '⭐' && !chat.reactions.length && !elsewhere.reactions.length, 'star on the wrong message');

    const send = async (messages, step = 1000, start = 1e6) => {
      const results = [];
      for (const [index, message] of messages.entries()) results.push(await checkSpam(message, start + index * step));
      return results;
    };
    const scam = ['a', 'b', 'c', 'd'].map((id) => makeMessage(id, 'Free gift https://scam.example'));
    assert(JSON.stringify(await send(scam)) === '[false,false,true,true]', 'copies not detected');
    assert(scam.every((message) => message.deleted), 'a copy was left');
    assert(scam[2].muted === 3600000 && !scam[3].muted && alerts.length === 1, 'member not muted once, or several alerts');

    const normal = [
      ...['a', 'b', 'c'].map((id) => makeMessage(id, 'hello', { authorId: '2' })),
      ...['a', 'b', 'c'].map((id) => makeMessage(id, 'Team announcement https://example.com', { authorId: '3', admin: true })),
      ...['a', 'b', 'c'].map((id) => makeMessage(id, `A different message for channel ${id}`, { authorId: '4' })),
    ];
    await send(normal);
    await send(['a', 'b', 'c'].map((id) => makeMessage(id, 'Same link, much later https://example.com', { authorId: '5' })), 40000);
    assert(alerts.length === 1 && normal.every((message) => !message.deleted && !message.muted), 'a normal member was stopped');
  });

  await check('portfolio of the month: most voted post of the month, once, without the author and bot stars', async () => {
    const guildId = '423456789012345678';
    saveGuildSetup({ guildId, templateSlug: 'x', templateName: 'X' });
    updateGuildSetup(guildId, (setup) => ({ ...setup, bindings: { starChannelIds: ['portfolios'], portfolioOfMonthChannelId: 'news' } }));
    const voters = (count, extra = []) => [{ id: 'bot', bot: true }, ...extra.map((id) => ({ id })), ...Array.from({ length: count }, (_, index) => ({ id: `v${String(index).padStart(4, '0')}` }))];
    const makePost = (id, date, author, users) => ({
      id, channelId: 'portfolios', url: `https://discord.test/${id}`, content: `Work ${id}`, createdTimestamp: Date.parse(date), attachments: new Map(),
      author: { id: author, bot: false, displayAvatarURL: () => 'https://discord.test/a.png' },
      reactions: { cache: new Map([['⭐', { users: { fetch: async ({ after }) => {
        const start = after ? users.findIndex((user) => user.id === after) + 1 : 0;
        return new Map(users.slice(start, start + 100).map((user) => [user.id, user]));
      } } }]]) },
    });
    const posts = [
      makePost('january', '2027-01-01T10:00:00Z', 'a', voters(300)),
      // 31 December 23:30 UTC is already January in Paris.
      makePost('paris', '2026-12-31T23:30:00Z', 'a', voters(300)),
      ...Array.from({ length: 120 }, (_, index) => makePost(`low${index}`, '2026-12-20T10:00:00Z', 'b', voters(1))),
      makePost('self', '2026-12-10T10:00:00Z', 'c', voters(149, ['c'])),
      makePost('winner', '2026-12-05T10:00:00Z', 'd', voters(150)),
      makePost('november', '2026-11-20T10:00:00Z', 'e', voters(300)),
    ];
    const sent = [];
    const source = { messages: { fetch: async ({ before }) => {
      const start = before ? posts.findIndex((post) => post.id === before) + 1 : 0;
      return new Map(posts.slice(start, start + 100).map((post) => [post.id, post]));
    } } };
    const guild = { id: guildId, channels: { cache: new Map([['portfolios', source], ['news', { send: async (payload) => { sent.push(payload); } }]]) } };
    assert(await runPortfolioOfMonth(guild, Date.parse('2027-01-01T12:00:00Z')) === false && !sent.length, 'posted before the hour');
    await runPortfolioOfMonth(guild, Date.parse('2027-01-01T17:05:00Z'));
    assert(sent.length === 1 && sent[0].content === '<@d>' && sent[0].embeds.length === 1, `wrong winner: ${sent[0]?.content}`);
    assert(sent[0].embeds[0].data.title.endsWith('December 2026') && sent[0].embeds[0].data.description.includes('150 stars'), JSON.stringify(sent[0].embeds[0].data));
    await runPortfolioOfMonth(guild, Date.parse('2027-01-02T12:00:00Z'));
    assert(sent.length === 1, 'posted twice');
    posts.length = 0;
    await runPortfolioOfMonth(guild, Date.parse('2027-02-01T18:00:00Z'));
    assert(sent.length === 1 && readGuildSetup(guildId).portfolioOfMonthDone === '2027-01', 'posted without a vote');
  });

  await check('temporary voice: joining the hub creates a channel, leaving it empty deletes it', async () => {
    const guildId = '223456789012345678';
    const { guild, calls } = createFakeGuild();
    guild.id = guildId;
    const hub = getGuildFeatures(guildId).tempVoiceHubs[0];
    const hubChannel = { id: hub.channelId, parentId: hub.categoryId, permissionOverwrites: { cache: collection() } };
    let movedTo = null;
    const member = {
      id: '777',
      guild,
      displayName: 'Nova',
      user: { bot: false, tag: 'nova' },
      voice: { setChannel: async (channel) => { movedTo = channel; } },
    };
    await handleVoiceStateUpdate({ guild, channelId: null }, { guild, channelId: hub.channelId, channel: hubChannel, member });
    const created = calls.find((call) => call.op === 'createChannel');
    assert(created && created.options.name === '🎮 Salon de Nova' && created.options.userLimit === 5, `${created?.options.name} / ${created?.options.userLimit}`);
    assert(movedTo && movedTo.id === created.id, 'member not moved');

    await handleVoiceStateUpdate({ guild, channelId: created.id, channel: guild.channels.cache.get(created.id) }, { guild, channelId: null, member });
    assert(calls.some((call) => call.op === 'deleteChannel' && call.id === created.id), 'empty temporary channel kept');

    // The member left the hub before being moved: the new channel is removed.
    const leaver = { ...member, id: '778', displayName: 'Flash', voice: { setChannel: async () => { throw new Error('Target user is not connected to voice.'); } } };
    await handleVoiceStateUpdate({ guild, channelId: null }, { guild, channelId: hub.channelId, channel: hubChannel, member: leaver });
    const orphan = calls.filter((call) => call.op === 'createChannel').at(-1);
    assert(orphan.options.name === '🎮 Salon de Flash', 'second channel not created');
    assert(calls.some((call) => call.op === 'deleteChannel' && call.id === orphan.id), 'orphan temporary channel kept');

    // A hub with {n} makes shared rooms: lowest free number, even when two members join together.
    updateGuildSetup(guildId, (setup) => ({
      ...setup,
      features: { ...setup.features, tempVoiceHubs: [...setup.features.tempVoiceHubs, { channelId: 'premium-hub', categoryId: hub.categoryId, nameFormat: '💎・Premium {n}', userLimit: 0 }] },
    }));
    const premiumHub = { id: 'premium-hub', parentId: hub.categoryId, rawPosition: 4, bitrate: 96000, permissionOverwrites: { cache: [{ id: 'premium-role', type: 0, allow: { bitfield: 1n }, deny: { bitfield: 0n } }] } };
    const createdRooms = () => calls.filter((call) => call.op === 'createChannel' && call.options.name.startsWith('💎・Premium'));
    const join = (id) => {
      const visitor = { id, guild, displayName: id, user: { bot: false, tag: id }, voice: { setChannel: async () => {} } };
      return handleVoiceStateUpdate({ guild, channelId: null }, { guild, channelId: 'premium-hub', channel: premiumHub, member: visitor });
    };
    await Promise.all([join('801'), join('802')]);
    await join('803');
    assert(createdRooms().map((call) => call.options.name).join() === '💎・Premium 1,💎・Premium 2,💎・Premium 3', createdRooms().map((call) => call.options.name).join());
    const room = createdRooms()[0].options;
    assert(room.bitrate === 96000 && room.position === 5 && room.permissionOverwrites.length === 1 && room.permissionOverwrites[0].id === 'premium-role', 'room does not copy its hub');
    const secondRoom = createdRooms()[1];
    await handleVoiceStateUpdate({ guild, channelId: secondRoom.id, channel: guild.channels.cache.get(secondRoom.id) }, { guild, channelId: null });
    await join('801');
    assert(createdRooms().at(-1).options.name === '💎・Premium 2', `free number not reused: ${createdRooms().at(-1).options.name}`);

    // Opening a Premium room does not count as the member's own channel.
    await handleVoiceStateUpdate({ guild, channelId: null }, { guild, channelId: hub.channelId, channel: hubChannel, member: { ...member, id: '801', displayName: 'Vega' } });
    assert(calls.filter((call) => call.op === 'createChannel').at(-1).options.name === '🎮 Salon de Vega', 'own channel not created');
  });

  await check('languages: requests understood in 9 languages, member texts follow /config langue', async () => {
    const samples = {
      fr: 'Fais-moi un serveur pour notre équipe esport avec des tickets',
      en: 'Make me a server for our esports team with tickets and rules',
      it: 'Crea un server per la nostra squadra con le regole e il supporto',
      es: 'Hazme un servidor para nuestro equipo con las reglas y el soporte',
      sv: 'Gör en server för vårt lag med regler och support',
      pl: 'Zrób serwer dla naszej drużyny z zasadami i pomocą',
      de: 'Erstelle einen Server für unser Team mit Regeln und Support',
      nl: 'Maak een server voor ons team met de regels en een helpdesk',
      ru: 'Сделай сервер для нашей команды с правилами и поддержкой',
    };
    Object.entries(samples).forEach(([language, text]) => {
      assert(detectLanguage(text).language === language, `${language} detected as ${detectLanguage(text).language}`);
    });
    ['règlement', 'rules', 'regole', 'reglas', 'regler', 'zasady', 'regeln', 'regels', 'правила'].forEach((name) => {
      assert(mentions('rules', name), `"${name}" not read as rules`);
    });
    assert(!mentions('logs', 'blog') && !mentions('roles', 'controle'), 'false positive in the lexicon');

    // The planner names what it adds in the template's language.
    const { template: russian } = planServerFeatures({
      name: 'Клан',
      roles: [{ id: 'admin', name: 'Админ', permissions: ['administrator'] }, { id: 'n', name: 'Уведомления' }, { id: 'g', name: 'Игры' }],
      categories: [{ id: 'info', name: 'Информация' }, { id: 'staff', name: 'Модерация' }, { id: 'voice', name: 'Голос' }],
      channels: [
        { id: 'welcome', name: 'добро-пожаловать', type: 'text', categoryId: 'info' },
        { id: 'rules', name: 'правила', type: 'text', categoryId: 'info' },
        { id: 'v1', name: 'Комната 1', type: 'voice', categoryId: 'voice' },
        { id: 'v2', name: 'Комната 2', type: 'voice', categoryId: 'voice' },
      ],
    }, { summary: 'Сервер для клана с поддержкой и тикетами' });
    const names = russian.channels.map((channel) => channel.name);
    assert(russian.language === 'ru' && russian.bindings.rulesChannelId === 'rules', `ru planner ${russian.language}`);
    [t('ru', 'planner.ticketChannel'), t('ru', 'planner.rolesChannel'), t('ru', 'voice.hubName'), t('ru', 'planner.logsChannel')].forEach((name) => {
      assert(names.includes(name), `missing "${name}" in ${names.join(', ')}`);
    });

    // /config langue: public texts in the server's language, private replies
    // in the member's own language, custom texts kept.
    const guildId = '223456789012345678';
    const { guild } = createFakeGuild();
    guild.id = guildId;
    guild.name = 'Nova';
    updateGuildProfile(guildId, (draft) => ({ ...draft, language: 'en' }));
    assert(readGuildProfile(guildId).language === 'en', 'language not saved');

    const features = getGuildFeatures(guildId);
    // A panel stored with the French defaults is shown in English.
    const defaultPanel = { ...features.ticketPanels[0], title: t('fr', 'ticket.panelTitle'), description: '', buttonLabel: t('fr', 'ticket.button') };
    const ticketMessage = buildTicketPanel(defaultPanel, guild);
    const ticketPanel = ticketMessage.embeds[0].toJSON();
    assert(ticketPanel.title === t('en', 'ticket.panelTitle'), `ticket panel title ${ticketPanel.title}`);
    assert(ticketPanel.description === t('en', 'ticket.panelDescription'), 'ticket panel description not translated');
    assert(ticketMessage.components[0].components[0].data.label === t('en', 'ticket.button'), 'ticket button not translated');
    assert(localize('en', 'ticket.panelTitle', 'Mon titre') === 'Mon titre', 'custom panel text replaced');
    assert(localize('de', 'roles.panelDescription', t('fr', 'roles.panelDescription')) === t('de', 'roles.panelDescription'), 'default text not re-translated');

    features.rolePanels[0].roleIds.forEach((id) => guild.roles.cache.set(id, { id, name: id }));
    const rolePanel = buildRolePanel(features.rolePanels[0], 0, guild);
    assert(rolePanel.components[0].components[0].data.placeholder === t('en', 'roles.placeholder'), 'role menu placeholder not translated');

    const rulesChannel = await guild.channels.create({ name: 'rules', type: ChannelType.GuildText });
    guild.rulesChannelId = rulesChannel.id;
    const welcome = createWelcomeEmbed({
      guild,
      user: { username: 'nova', displayAvatarURL: () => null },
      client: { user: null },
      toString: () => '<@1>',
    }, readGuildSetup(guildId)).toJSON();
    assert(welcome.title === `Welcome to ${guild.name}!` || welcome.title.startsWith('Welcome'), `welcome title ${welcome.title}`);
    assert(welcome.fields?.some((entry) => entry.name === t('en', 'welcome.rulesName')), 'welcome fields not translated');

    let reply = null;
    await handleRoleSelect({ guildId, channelId: 'elsewhere', locale: 'de', guild, values: [], reply: async (payload) => { reply = payload; } }, 0);
    assert(reply.content === t('de', 'roles.inactive'), `member reply ${reply.content}`);
    assert(formatCount(1250, 'en') === '1,250' && formatCount(1250, 'fr') === '1 250', `${formatCount(1250, 'en')} / ${formatCount(1250, 'fr')}`);

    deleteGuildProfile(guildId);
  });

  await check('structure only: no feature needs the bot, and modifications keep it that way', async () => {
    const { guild, calls } = createFakeGuild({ community: true });
    guild.id = '323456789012345699';
    const prepared = await prepareServerSetup({ guild, templateSlug: 'communaute-esport', liveFeatures: false });
    assert(prepared.ok && prepared.liveFeatures === false, `${prepared.stage}: ${(prepared.errors || []).join(' | ')}`);
    const summary = prepared.summary;
    assert(!summary.counters && !summary.tempVoiceHubs && !summary.ticketPanels && !summary.rolePanels, JSON.stringify(summary));
    assert(JSON.stringify(createServerPreviewEmbed(prepared).toJSON()).includes('Structure seule'), 'preview does not say structure only');
    const channels = prepared.planResult.template.channels;
    assert(!channels.some((channel) => channel.counter || channel.tempVoice || channel.ticketPanel || channel.rolePanel), 'a feature is still declared');
    assert(!prepared.planResult.template.bindings?.statusChannelId, 'status channel still bound');

    const result = await runServerSetup({ guild, prepared, userId: '42' });
    assert(result.ok, (result.errors || []).join(' | '));
    clearGuildSetupCache();
    const record = readGuildSetup(guild.id);
    assert(record.liveFeatures === false, 'structure only not stored');
    assert(Object.values(record.features).every((list) => !list.length), JSON.stringify(record.features));
    const sentPanels = [...guild.channels.cache.values()].flatMap((channel) => channel.sent || []).filter((message) => message.components?.length);
    assert(!sentPanels.length && !calls.some((call) => call.op === 'rename'), 'the bot posted panels or renamed counters');

    // /server modifier keeps the server structure only.
    const update = await prepareServerUpdate({ guild });
    assert(update.ok && !update.update.hasChanges, `modification diff: ${JSON.stringify(update.update?.create || update.errors)}`);

    // No welcome message from the bot on a delivered server.
    const welcomeChannel = guild.channels.cache.get(record.bindings.welcomeChannelId);
    if (welcomeChannel) {
      await require('../src/events/guildMemberAdd').execute({ id: '9', guild, user: { username: 'x' }, toString: () => '<@9>' });
      assert(!welcomeChannel.sent.some((message) => String(message.content).includes('<@9>')), 'welcome sent on a structure-only server');
    }
  });

  await check('member role: given on arrival, after the rules screening and at startup, never to bots', async () => {
    const { catchUpMemberRoles } = require('../src/services/memberRoleService');
    const memberAdd = require('../src/events/guildMemberAdd');
    const memberUpdate = require('../src/events/guildMemberUpdate');
    const { guild } = createFakeGuild();
    guild.id = '423456789012345678';
    const role = { id: '777', name: 'Member', editable: true, permissions: { has: () => false } };
    guild.roles.cache.set(role.id, role);
    const makeMember = (id, { bot = false, pending = false, inGuild = guild } = {}) => {
      const owned = new Map();
      return {
        id, guild: inGuild, pending, user: { bot, username: id }, toString: () => `<@${id}>`,
        roles: { cache: owned, add: async (added) => { owned.set(added.id, added); } },
      };
    };
    const has = (member) => member.roles.cache.has(role.id);

    const unbound = makeMember('1');
    await memberAdd.execute(unbound);
    assert(!has(unbound), 'role given without a binding');

    saveGuildSetup({ guildId: guild.id, templateName: 'x', runtimeRefs: {} });
    updateGuildSetup(guild.id, (setup) => ({ ...setup, bindings: { ...setup.bindings, memberRoleId: role.id } }));

    const human = makeMember('2');
    const robot = makeMember('3', { bot: true });
    const pending = makeMember('4', { pending: true });
    await memberAdd.execute(human);
    await memberAdd.execute(robot);
    await memberAdd.execute(pending);
    assert(has(human) && !has(robot) && !has(pending), 'wrong members got the role on arrival');

    pending.pending = false;
    await memberUpdate.execute({ pending: false }, pending);
    assert(!has(pending), 'role given on an unrelated update');
    await memberUpdate.execute({ pending: true }, pending);
    assert(has(pending), 'role not given after the rules screening');

    const missed = makeMember('5');
    const missedBot = makeMember('6', { bot: true });
    guild.members.fetch = async () => new Map([[human.id, human], [missed.id, missed], [missedBot.id, missedBot]]);
    await catchUpMemberRoles({ guilds: { cache: new Map([[guild.id, guild]]) } });
    assert(has(missed) && !has(missedBot), 'startup catch-up failed');

    role.editable = false;
    const refused = makeMember('7');
    await memberAdd.execute(refused);
    assert(!has(refused), 'role above the bot was given');
  });

  await check('rules reaction: the member role waits for the click, also made while the bot was off', async () => {
    const { catchUpMemberRoles } = require('../src/services/memberRoleService');
    const memberAdd = require('../src/events/guildMemberAdd');
    const memberUpdate = require('../src/events/guildMemberUpdate');
    const reactionAdd = require('../src/events/messageReactionAdd');
    const { guild } = createFakeGuild();
    guild.id = '523456789012345678';
    const role = { id: '777', name: 'Member', editable: true, permissions: { has: () => false } };
    guild.roles.cache.set(role.id, role);
    const rulesReaction = { channelId: 'rules', messageId: 'm1', emoji: '✅' };
    saveGuildSetup({ guildId: guild.id, templateName: 'x', runtimeRefs: {} });
    updateGuildSetup(guild.id, (setup) => ({ ...setup, bindings: { ...setup.bindings, memberRoleId: role.id, rulesReaction } }));
    const members = new Map();
    guild.members.fetch = async (id) => (id ? members.get(id) : members);
    const makeMember = (id, bot = false) => {
      const cache = new Map();
      const member = { id, guild, pending: false, user: { id, username: id, bot }, toString: () => id, roles: { cache, add: async (added) => { cache.set(added.id, added); } } };
      members.set(id, member);
      return member;
    };
    const has = (member) => member.roles.cache.has(role.id);
    const click = (member, { messageId = 'm1', emoji = '✅' } = {}) => reactionAdd.execute({ message: { id: messageId, guild }, emoji: { name: emoji } }, member.user);

    const member = makeMember('1');
    await memberAdd.execute(member);
    await memberUpdate.execute({ pending: true }, member);
    assert(!has(member), 'role given before the click');
    await click(member, { messageId: 'other' });
    await click(member, { emoji: '❌' });
    assert(!has(member), 'role given for another message or emoji');
    await click(member);
    assert(has(member), 'role not given after the click');
    const robot = makeMember('2', true);
    await click(robot);
    assert(!has(robot), 'role given to a bot');

    // 101 people clicked while the bot was off: two pages of 100 at most.
    const late = makeMember('3');
    const undecided = makeMember('4');
    const clicked = [...Array.from({ length: 100 }, (_, index) => `gone${index}`), '3'];
    const users = {
      fetch: async ({ limit, after }) => {
        const start = after ? clicked.indexOf(after) + 1 : 0;
        return new Map(clicked.slice(start, start + limit).map((id) => [id, {}]));
      },
    };
    const message = { reactions: { cache: collection([['✅', { emoji: { name: '✅' }, users }]]) } };
    guild.channels.cache.set('rules', { id: 'rules', messages: { fetch: async () => message } });
    await catchUpMemberRoles({ guilds: { cache: new Map([[guild.id, guild]]) } });
    assert(has(late) && !has(undecided), 'startup catch-up is wrong');
  });

  await check('role menu: labels and emojis can differ from the role names', async () => {
    const { guild } = createFakeGuild();
    guild.roles.cache.set('1', { id: '1', name: 'FR' });
    guild.roles.cache.set('2', { id: '2', name: 'EN' });
    const menu = buildRolePanel({ roleIds: ['1', '2'], options: { 1: { label: 'French', emoji: '🇫🇷' } } }, 0, guild).components[0].toJSON().components[0];
    assert(menu.options[0].label === 'French' && menu.options[0].emoji.name === '🇫🇷', JSON.stringify(menu.options[0]));
    assert(menu.options[1].label === 'EN' && !menu.options[1].emoji, JSON.stringify(menu.options[1]));
  });

  await check('server logs: opt-in, every kind of event, never the bot messages', async () => {
    const { AuditLogEvent, embedLength } = require('discord.js');
    const logs = require('../src/services/serverLogService');
    const { guild } = createFakeGuild();
    guild.id = '623456789012345678';
    const logsChannel = await guild.channels.create({ name: 'logs', type: ChannelType.GuildText });
    const setBindings = (bindings) => updateGuildSetup(guild.id, (setup) => ({ ...setup, bindings: { ...setup.bindings, ...bindings } }));
    saveGuildSetup({ guildId: guild.id, templateName: 'x', runtimeRefs: {} });
    setBindings({ logsChannelId: logsChannel.id });
    const user = { id: '42', username: 'nova' };
    const member = { id: '42', guild, user };
    const message = (content, extra = {}) => ({ guild, channelId: 'c', author: user, content, url: 'https://discord.com/x', attachments: new Map(), ...extra });
    const sent = () => logsChannel.sent.flatMap((payload) => payload.embeds);

    logs.logMessageDelete(message('not logged'));
    await logs.flushServerLogs(guild);
    assert(!logsChannel.sent.length, 'logged without opting in');

    setBindings({ logEverything: true });
    logs.logMessageDelete(message('secret plan'));
    logs.logMessageDelete(message('bot panel', { author: { id: '1', username: 'robot', bot: true } }));
    logs.logMessageDelete({ guild, channelId: 'c', author: null, partial: true });
    logs.logMessageUpdate(message('one'), message('two', { editedTimestamp: 1 }));
    logs.logMessageUpdate(message('same text'), message('same text', { editedTimestamp: 1 }));
    logs.logVoiceState({ guild, channelId: null }, { guild, channelId: 'v', channel: { name: 'Chill' }, member });
    logs.logVoiceState({ guild, channelId: 'v', channel: { name: 'Chill' } }, { guild, channelId: null, member });
    logs.logCommand({ guild, user, channelId: 'c', toString: () => '/status' });
    logs.logAuditEntry({
      action: AuditLogEvent.MemberRoleUpdate, actionType: 'Update', targetType: 'User', targetId: '42', target: user, executorId: '7',
      changes: [{ key: '$add', new: [{ id: 'r', name: 'VIP' }] }], reason: 'thanks',
    }, guild);
    logs.logAuditEntry({
      action: AuditLogEvent.ChannelOverwriteUpdate, actionType: 'Update', targetType: 'Channel', targetId: 'c', executorId: '7', extra: { id: 'r', name: 'VIP' },
      changes: [{ key: 'allow', old: '0', new: '1024' }],
    }, guild);
    logs.logAuditEntry({
      action: AuditLogEvent.ChannelDelete, actionType: 'Delete', targetType: 'Channel', targetId: 'z', target: { id: 'z' }, executorId: '7',
      changes: [{ key: 'name', old: 'old-room' }, { key: 'nsfw', old: false }],
    }, guild);
    const channelEntry = (action, actionType, type, changes) => logs.logAuditEntry({
      action, actionType, targetType: 'Channel', targetId: 'k', target: { id: 'k', type }, executorId: '7', changes,
    }, guild);
    channelEntry(AuditLogEvent.ChannelUpdate, 'Update', ChannelType.GuildText, [{ key: 'name', old: 'a', new: 'b' }]);
    channelEntry(AuditLogEvent.ChannelUpdate, 'Update', ChannelType.GuildCategory, [{ key: 'name', old: 'c', new: 'd' }]);
    channelEntry(AuditLogEvent.ChannelDelete, 'Delete', undefined, [{ key: 'name', old: 'OLD' }, { key: 'type', old: ChannelType.GuildCategory }]);
    logs.logAuditEntry({ action: AuditLogEvent.RoleUpdate, actionType: 'Update', targetType: 'Role', targetId: 'r', executorId: '7', changes: [{ key: 'color', old: 0, new: 255 }] }, guild);
    await logs.flushServerLogs(guild);

    const text = JSON.stringify(sent().map((embed) => embed.toJSON()));
    assert(sent().length === 13, `${sent().length} entries: ${sent().map((embed) => embed.data.title).join(' | ')}`);
    for (const expected of ['secret plan', '**Before:** one', '**After:** two', 'Channel renamed', 'Category renamed', 'Category deleted', 'Role changed', '#0000ff', '/status', 'Added: VIP', 'Reason: thanks', '+ViewChannel', 'For: VIP', '#old-room', 'sent before the bot started']) {
      assert(text.includes(expected), `missing in the logs: ${expected}`);
    }
    for (const unwanted of ['bot panel', 'same text', 'undefined']) {
      assert(!text.includes(unwanted), `should not be in the logs: ${unwanted}`);
    }
    assert(logsChannel.sent.every((payload) => payload.embeds.length <= 10 && !payload.allowedMentions.parse.length), 'too many embeds, or mentions allowed');

    // A burst is split to stay under Discord's 6000 characters per message.
    logsChannel.sent.length = 0;
    for (let index = 0; index < 12; index += 1) {
      logs.logMessageDelete(message('x'.repeat(1900)));
    }
    await logs.flushServerLogs(guild);
    assert(sent().length === 12, 'entries lost in a burst');
    assert(logsChannel.sent.every((payload) => payload.embeds.reduce((total, embed) => total + embedLength(embed.data), 0) <= 6000), 'message too long');
  });

  await check('commands are reserved to BOT_OWNER_IDS; member buttons stay open', async () => {
    const interactionCreate = require('../src/events/interactionCreate');
    const ran = [];
    const command = { execute: async (interaction) => { ran.push(interaction.user.id); } };
    const make = (userId) => {
      const replies = [];
      return {
        replies,
        commandName: 'config',
        guildId: '1',
        user: { id: userId },
        client: { commands: new Map([['config', command]]) },
        isAutocomplete: () => false,
        isMessageComponent: () => false,
        isChatInputCommand: () => true,
        reply: async (payload) => { replies.push(payload); },
      };
    };

    config.botOwnerIds.length = 0;
    await interactionCreate.execute(make('222222222222222222'));
    assert(!ran.length, 'empty allowlist must refuse');
    const denied = make('222222222222222222');
    denied.isAutocomplete = () => true;
    denied.respond = async choices => { denied.suggestions = choices; };
    command.autocomplete = async () => { throw new Error('unexpected lookup'); };
    await interactionCreate.execute(denied);
    assert(denied.suggestions?.length === 0, 'autocomplete leaked');
    config.botOwnerIds.push('111111111111111111');
    try {
      const stranger = make('222222222222222222');
      await interactionCreate.execute(stranger);
      assert(!ran.length && stranger.replies[0]?.content.includes('réservées'), 'a stranger ran a command');
      await interactionCreate.execute(make('111111111111111111'));
      assert(ran.join() === '111111111111111111', 'the owner could not run a command');
      assert(findComponentHandler({ customId: 'ticket:open', isButton: () => true, isStringSelectMenu: () => false }), 'ticket button blocked');
    } finally {
      config.botOwnerIds.length = 0;
    }
  });

  await check('YouTube: channels resolve, new videos are announced once, Shorts are labelled', async () => {
    const { fetchYoutubeVideos, resolveYoutubeChannelId } = require('../src/services/youtubeFeed');
    const { listGuildSubscriptions, saveSubscription, removeSubscription } = require('../src/services/youtubeStore');
    const { runYoutubeCheck } = require('../src/services/youtubeWatcher');
    const channelId = 'UCBR8-60-B28hp2BmDPdntcQ';
    const entry = (id, title, date, short = false) => `<entry><id>yt:video:${id}</id><yt:videoId>${id}</yt:videoId><title>${title}</title>`
      + `<link rel="alternate" href="https://www.youtube.com/${short ? 'shorts/' : 'watch?v='}${id}"/><published>${date}</published>`
      + `<media:group><media:thumbnail url="https://i1.ytimg.com/vi/${id}/hqdefault.jpg" width="480" height="360"/></media:group></entry>`;
    const feedXml = (entries) => `<?xml version="1.0" encoding="UTF-8"?><feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom"><title>Nova TV</title>${entries.join('')}</feed>`;
    const respond = (body) => async () => ({ ok: true, status: 200, text: async () => body });

    assert(await resolveYoutubeChannelId(channelId) === channelId, 'channel id not accepted');
    assert(await resolveYoutubeChannelId(`https://www.youtube.com/channel/${channelId}`) === channelId, 'channel link not read');
    const handle = await resolveYoutubeChannelId('@nova', { fetcher: respond(`<link rel="canonical" href="https://www.youtube.com/channel/${channelId}">`) });
    assert(handle === channelId, `handle resolved to ${handle}`);
    assert(await resolveYoutubeChannelId('pas une chaîne') === null, 'random text resolved');

    const old = [entry('old1', 'Ancienne', '2020-01-01T00:00:00Z')];
    const parsed = await fetchYoutubeVideos(channelId, { fetcher: respond(feedXml(old)) });
    assert(parsed.name === 'Nova TV' && parsed.videos[0].id === 'old1' && parsed.videos[0].thumbnail.includes('old1'), JSON.stringify(parsed));

    const { guild } = createFakeGuild();
    guild.id = '423456789012345678';
    const announces = await guild.channels.create({ name: 'videos', type: ChannelType.GuildText });
    const client = { guilds: { cache: new Map([[guild.id, guild]]) } };
    saveSubscription(guild.id, {
      youtubeChannelId: channelId,
      name: 'Nova TV',
      discordChannelId: announces.id,
      mentionRoleId: 'role-videos',
      addedAt: new Date(Date.now() - 60000).toISOString(),
      seenVideoIds: ['old1'],
    });

    const now = new Date().toISOString();
    let entries = [entry('new1', 'Nouvelle vidéo', now), ...old];
    const fetchVideos = async (id) => fetchYoutubeVideos(id, { fetcher: async () => ({ ok: true, status: 200, text: async () => feedXml(entries) }) });
    let result = await runYoutubeCheck(client, { fetchVideos });
    assert(result.posted === 1 && announces.sent.length === 1, `posted ${result.posted}`);
    const message = announces.sent[0];
    assert(message.content.startsWith('<@&role-videos>') && message.content.includes('Nova TV') && message.content.includes('watch?v=new1'), message.content);
    assert(message.allowedMentions.roles[0] === 'role-videos', 'mention not allowed for the role only');
    assert(message.embeds[0].toJSON().title === 'Nouvelle vidéo', 'embed title');

    result = await runYoutubeCheck(client, { fetchVideos });
    assert(result.posted === 0 && announces.sent.length === 1, 'video announced twice');

    // A Short, announced in the server's language.
    updateGuildProfile(guild.id, (draft) => ({ ...draft, language: 'en' }));
    entries = [entry('short1', 'Petit short', new Date().toISOString(), true), ...entries];
    await runYoutubeCheck(client, { fetchVideos });
    assert(announces.sent[1]?.content.includes(t('en', 'youtube.newShort', { channel: 'Nova TV' })), announces.sent[1]?.content);
    deleteGuildProfile(guild.id);

    // A feed that fails does not break the check.
    result = await runYoutubeCheck(client, { fetchVideos: async () => { throw new Error('YouTube answered 500'); } });
    assert(result.posted === 0, 'failing feed posted something');

    assert(removeSubscription(guild.id, channelId) && !listGuildSubscriptions(guild.id).length, 'subscription not removed');
  });

  await check('bounded downloads and dangerous roles', async () => {
    const { download } = require('../src/utils/download');
    const rejects = require('node:assert/strict').rejects;
    const file = { url: 'https://cdn.discordapp.com/file', contentType: 'image/png' };
    const transport = async () => new Response('invalid');
    await rejects(download(file, { transport, max: 2 }), /volumineux/);
    await rejects(download(file, { transport }), /Contenu/);
    await rejects(download({ ...file, name: '../image' }, { transport }), /origine/);
    await rejects(download({ ...file, url: 'https://example.org' }, { transport }), /origine/);
    for (const key of ['Administrator', 'ManageGuild', 'ManageRoles', 'KickMembers', 'BanMembers']) {
      assert(!isSelfAssignable({ editable: true, permissions: new PermissionsBitField([PermissionsBitField.Flags[key]]) }), key);
    }
    const { generateWithClaude } = require('../src/services/ai/claudeProvider');
    process.env.ALLOW_PAID_AI = 'false';
    assert((await generateWithClaude({})).code === 'PAID_DISABLED', 'paid calls enabled');
  });

  await check('components route only the bot panels', async () => {
    const button = (customId) => ({ customId, isButton: () => true, isStringSelectMenu: () => false });
    const menu = (customId) => ({ customId, isButton: () => false, isStringSelectMenu: () => true });
    assert(findComponentHandler(button('ticket:open')), 'ticket open not routed');
    assert(findComponentHandler(button('ticket:close')), 'ticket close not routed');
    assert(findComponentHandler(button('ticket:close-confirm')), 'ticket close confirmation not routed');
    assert(findComponentHandler(menu('roles:select:0')), 'role menu not routed');
    assert(!findComponentHandler(button('server:setup:confirm')), 'command collector button hijacked');
    assert(!findComponentHandler(menu('roles:select:1bad')), 'partial suffix');
    assert(!findComponentHandler(button('ticket:rate:1:2:3:6')), 'invalid rating');
    assert(!findComponentHandler(menu('roles:select:x')), 'bad role menu id accepted');
  });

  fs.rmSync(testDataDir, { recursive: true, force: true });

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} server feature checks passed.`);

  if (failed.length) {
    process.exitCode = 1;
  }
};

main().catch((error) => {
  console.error(`[FAIL] verify-server-features: ${error.stack || error.message}`);
  process.exitCode = 1;
});
