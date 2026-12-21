/*
 * Offline checks for /server effacer (full server wipe). Fake guild only,
 * no Discord API calls.
 */
process.env.NODE_ENV = 'production';
process.env.DATA_DIR = require('node:path').join(require('node:os').tmpdir(), `zl-wipe-${process.pid}`);

const { ChannelType } = require('discord.js');
const config = require('../src/config');
const { confirmationMatches, executeGuildWipe, planGuildWipe } = require('../src/services/guildWipeService');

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

const makeGuild = ({ id = '555', community = false } = {}) => {
  const deleted = [];
  const created = [];
  const guild = { id, name: 'Zero Limit', deleted, created };
  const channel = (channelId, name, type = ChannelType.GuildText) => ({
    id: channelId,
    name,
    type,
    isThread: () => false,
    delete: async () => {
      if (community && (channelId === 'rules' || channelId === 'updates')) {
        throw new Error('Cannot delete a channel required for community servers');
      }
      deleted.push(name);
    },
  });
  const role = (roleId, name, extra = {}) => ({ id: roleId, name, managed: false, editable: true, position: 1, delete: async () => { deleted.push(`@${name}`); }, ...extra });

  const channels = [
    channel('cat', 'INFOS', ChannelType.GuildCategory),
    channel('cmd', 'commandes'),
    channel('gen', 'général'),
    channel('voc', 'Vocal', ChannelType.GuildVoice),
    channel('rules', 'règles'),
    channel('updates', 'mises-à-jour'),
  ];
  const everyone = role(id, '@everyone');
  const roles = [
    everyone,
    role('r1', 'Membre', { position: 2 }),
    role('r2', 'Staff', { position: 5 }),
    role('bot', 'Zero Limit Bot', { managed: true }),
    role('top', 'Fondateur', { editable: false, position: 9 }),
  ];

  guild.rulesChannelId = community ? 'rules' : null;
  guild.publicUpdatesChannelId = community ? 'updates' : null;
  guild.channels = {
    cache: new Map(channels.map((item) => [item.id, item])),
    create: async (options) => {
      const fresh = { id: 'fresh', name: options.name, messages: [], send: async (payload) => { fresh.messages.push(payload); } };
      created.push(fresh);
      return fresh;
    },
  };
  guild.roles = { everyone, cache: new Map(roles.map((item) => [item.id, item])) };
  return guild;
};

const main = async () => {
  await check('confirmation must be the exact server name (case and spaces ignored)', async () => {
    const guild = makeGuild();
    assert(confirmationMatches(guild, '  zero limit '), 'name not accepted');
    assert(!confirmationMatches(guild, 'zero'), 'partial name accepted');
    assert(!confirmationMatches(guild, ''), 'empty accepted');
  });

  await check('plan keeps @everyone, bot roles, roles above the bot and community channels', async () => {
    const plan = planGuildWipe(makeGuild({ community: true }));
    assert(plan.ok, plan.errors.join());
    assert(plan.roles.map((role) => role.name).sort().join() === 'Membre,Staff', plan.roles.map((role) => role.name).join());
    assert(plan.skippedRoles.map((role) => role.name).sort().join() === 'Fondateur,Zero Limit Bot', 'skipped roles wrong');
    assert(plan.channels.length === 4 && plan.communityChannels.length === 2, 'community channels not set aside');
  });

  await check('roles option off keeps every role', async () => {
    const plan = planGuildWipe(makeGuild(), { includeRoles: false });
    assert(plan.roles.length === 0 && plan.channels.length === 6, 'roles planned anyway');
  });

  await check('protected servers are refused', async () => {
    const plan = planGuildWipe(makeGuild({ id: '777' }), { protectedGuildIds: ['777'] });
    assert(!plan.ok && /protégé/.test(plan.errors[0]), 'protected guild not refused');
  });

  await check('wipe deletes children, then categories, the command channel last, then recreates #général', async () => {
    const guild = makeGuild();
    const result = await executeGuildWipe(planGuildWipe(guild), { keepChannelId: 'cmd' });
    assert(result.ok, JSON.stringify(result.failedChannels));
    const channelOrder = guild.deleted.filter((name) => !name.startsWith('@'));
    assert(channelOrder.indexOf('INFOS') > channelOrder.indexOf('Vocal'), 'category deleted before its channels');
    assert(channelOrder[channelOrder.length - 1] === 'commandes', `command channel not last: ${channelOrder}`);
    assert(guild.deleted.includes('@Membre') && guild.deleted.includes('@Staff'), 'roles not deleted');
    assert(result.freshChannel?.name === 'général', 'no fresh channel');
  });

  await check('/server effacer: wrong name refuses, right name + button wipes and reports in #général', async () => {
    config.discordTemplateExecutionEnabled = true;
    config.botOwnerIds = ['42'];
    const server = require('../src/commands/server');
    const { PermissionFlagsBits } = require('discord.js');
    const allPerms = { has: () => true };

    const makeInteraction = (guild, typed, buttonId) => {
      const replies = [];
      const button = {
        customId: buttonId,
        user: { id: '42' },
        updates: [],
        update: async (payload) => { button.updates.push(payload); },
        editReply: async (payload) => { button.updates.push(payload); },
      };
      guild.members = { me: { permissions: allPerms } };
      return {
        replies,
        button,
        inGuild: () => true,
        guild,
        guildId: guild.id,
        channelId: 'cmd',
        user: { id: '42', tag: 'owner' },
        member: { permissions: { has: (flag) => flag === PermissionFlagsBits.Administrator || flag === PermissionFlagsBits.ManageGuild || true }, roles: { cache: new Map() }, guild },
        options: {
          getSubcommand: () => 'effacer',
          getString: (name) => (name === 'confirmation' ? typed : null),
          getBoolean: () => null,
        },
        reply: async (payload) => {
          replies.push(payload);
          return { resource: { message: { awaitMessageComponent: async () => button } } };
        },
        editReply: async (payload) => { replies.push(payload); },
      };
    };

    const wrongGuild = makeGuild();
    const wrong = makeInteraction(wrongGuild, 'autre nom', 'server-wipe:confirm');
    await server.execute(wrong);
    assert(/Confirmation incorrecte/.test(wrong.replies[0].content) && wrongGuild.deleted.length === 0, 'wrong name not refused');

    const cancelGuild = makeGuild();
    const cancel = makeInteraction(cancelGuild, 'Zero Limit', 'server-wipe:cancel');
    await server.execute(cancel);
    assert(cancelGuild.deleted.length === 0 && /annulé/.test(cancel.button.updates[0].content), 'cancel still deleted');

    const guild = makeGuild();
    const ok = makeInteraction(guild, 'Zero Limit', 'server-wipe:confirm');
    await server.execute(ok);
    assert(/définitive/.test(ok.replies[0].content), 'no warning before wipe');
    assert(guild.deleted.includes('commandes') && guild.deleted.includes('@Staff'), `not wiped: ${guild.deleted}`);
    const report = guild.created[0]?.messages[0]?.content || '';
    assert(/Effacement terminé/.test(report) && /\/server setup/.test(report), `report: ${report}`);
  });

  const { OverwriteType, PermissionFlagsBits: P } = require('discord.js');
  const { disableMaintenance, enableMaintenance, readMaintenanceState } = require('../src/services/maintenanceService');

  const makeMaintenanceGuild = () => {
    const guild = makeGuild({ id: '888', community: true });
    guild.members = { me: { id: 'botuser', permissions: { has: () => true } } };
    guild.roles.cache.get('r1').permissions = { has: () => false };
    guild.roles.cache.get('r2').permissions = { has: (flag) => flag === P.Administrator };
    const overwrite = (id, type, allow = 0n, deny = 0n) => ({ id, type, allow: { bitfield: allow }, deny: { bitfield: deny } });
    const initial = {
      cat: [overwrite('888', OverwriteType.Role, 0n, P.ViewChannel), overwrite('r2', OverwriteType.Role, P.ViewChannel)],
      gen: [overwrite('r1', OverwriteType.Role, P.ViewChannel), overwrite('top', OverwriteType.Role, P.ViewChannel), overwrite('u9', OverwriteType.Member, P.ViewChannel)],
    };
    for (const channel of guild.channels.cache.values()) {
      const list = initial[channel.id] || [];
      channel.sets = [];
      channel.permissionOverwrites = {
        cache: new Map(list.map((item) => [item.id, item])),
        set: async (next) => { channel.sets.push(next); },
      };
    }
    guild.channels.create = async (options) => {
      const fresh = { id: 'maint', name: options.name, options, messages: [], send: async (payload) => { fresh.messages.push(payload); }, delete: async () => { fresh.deleted = true; } };
      guild.channels.cache.set('maint', fresh);
      return fresh;
    };
    return guild;
  };

  await check('community snapshot, deleted role, fallback and selective exit', async () => {
    const guild = makeMaintenanceGuild();
    let form, screen;
    guild.fetchOnboarding = async () => ({ enabled: true, mode: 1, defaultChannels: ['gen', 'gone'],
      prompts: [{ title: 'Jeux', options: [{ channels: ['gen'], roles: ['r1', 'gone'] }] }] });
    guild.fetchWelcomeScreen = async () => ({ enabled: true, welcomeChannels: [{ channelId: 'gen' }] });
    guild.editOnboarding = async data => {
      if (data.enabled) throw Object.assign(new Error('threshold'), { status: 400 });
      form = data;
    };
    guild.editWelcomeScreen = async data => { screen = data; };
    await enableMaintenance(guild);
    assert(!form.enabled && !screen.enabled && readMaintenanceState('888').native.onboarding.enabled, 'capture');
    const off = await disableMaintenance(guild);
    assert(off.ok && screen.enabled && form.defaultChannels.length === 1 && form.prompts[0].options[0].roles.length === 1 && off.notes.join().includes('7 salons'), 'fallback');
    await enableMaintenance(guild);
    const count = guild.channels.cache.get('gen').sets.length;
    await disableMaintenance(guild, { restore: false });
    assert(!screen.enabled && guild.channels.cache.get('gen').sets.length === count && !readMaintenanceState('888'), 'selective exit');
  });

  await check('private backup failure leaves the guild untouched and protects legacy state', async () => {
    const guild = makeMaintenanceGuild();
    const config = require('../src/config');
    const before = config.botOwnerIds;
    config.botOwnerIds = ['100001'];
    try {
      guild.client = { users: { fetch: async () => ({ send: async () => { throw new Error('DM fermé'); } }) } };
      let rejected = false;
      try { await enableMaintenance(guild); } catch (error) { rejected = error.message === 'DM fermé'; }
      assert(rejected && !readMaintenanceState(guild.id) && !guild.channels.cache.get('gen').sets.length, 'backup bypass');
      require('../src/services/store').put(guild.id, 'maintenance', { guildId: guild.id, channels: [] });
      rejected = false;
      try { await disableMaintenance(guild); } catch (error) { rejected = error.message === 'DM fermé'; }
      assert(rejected && readMaintenanceState(guild.id), 'legacy state discarded');
      let sent = false;
      guild.client.users.fetch = async () => ({ send: async payload => { sent = Boolean(payload.files[0].attachment); } });
      await disableMaintenance(guild);
      assert(sent && !readMaintenanceState(guild.id), 'legacy backup missing');
    } finally { config.botOwnerIds = before; }
  });

  await check('permissions edited during maintenance stop restoration before the first write', async () => {
    const guild = makeMaintenanceGuild();
    await enableMaintenance(guild);
    guild.channels.cache.get('gen').permissionOverwrites.cache.clear();
    const result = await disableMaintenance(guild);
    assert(!result.ok && !result.restored && readMaintenanceState(guild.id), 'drift overwrote permissions');
    assert(guild.channels.cache.get('cat').sets.length === 1, 'partial opening');
    await disableMaintenance(guild, { restore: false });
  });

  await check('maintenance on hides channels for members, keeps high roles, community channels and the bot', async () => {
    const guild = makeMaintenanceGuild();
    const result = await enableMaintenance(guild, { message: 'Rebuild en cours' });
    assert(result.ok, JSON.stringify(result.failed));
    const gen = guild.channels.cache.get('gen').sets[0];
    const ids = gen.map((item) => item.id);
    assert(ids.includes('top') && !ids.includes('r1') && !ids.includes('u9'), `general overwrites: ${ids}`);
    const everyone = gen.find((item) => item.id === '888');
    assert(everyone && everyone.deny === P.ViewChannel, 'everyone not denied');
    assert(gen.find((item) => item.id === 'botuser')?.allow & P.ViewChannel, 'bot lost access');
    assert(guild.channels.cache.get('rules').sets.length === 0, 'community channel touched');
    assert(result.adminRoles.map((role) => role.name).join() === 'Staff', 'admin roles not reported');
    const maint = guild.channels.cache.get('maint');
    assert(maint.messages[0].embeds[0].data.description === 'Rebuild en cours', 'maintenance message missing');
    const everyoneInMaint = maint.options.permissionOverwrites.find((item) => item.id === '888');
    assert((everyoneInMaint.allow & P.ViewChannel) && (everyoneInMaint.deny & P.SendMessages), 'maintenance channel not read-only');
    assert(readMaintenanceState('888')?.maintenanceChannelId === 'maint', 'state not saved');
    const again = await enableMaintenance(guild);
    assert(again.errors, 'second activation accepted');
    await disableMaintenance(guild);
  });

  await check('wipe during maintenance keeps the maintenance channel and creates no #général', async () => {
    const guild = makeMaintenanceGuild();
    await enableMaintenance(guild);
    const plan = planGuildWipe(guild, { keepChannelIds: ['maint'] });
    assert(!plan.channels.some((channel) => channel.id === 'maint') && plan.keptChannels.length === 1, 'maintenance channel planned for deletion');
    const result = await executeGuildWipe(plan, { recreateChannel: false });
    assert(result.freshChannel === null, 'général recreated');
    await disableMaintenance(guild);
  });

  await check('maintenance off restores every saved permission exactly and removes the channel', async () => {
    const guild = makeMaintenanceGuild();
    await enableMaintenance(guild);
    guild.channels.cache.delete('voc');
    const result = await disableMaintenance(guild);
    assert(result.ok && result.missing === 1, JSON.stringify(result));
    const restored = guild.channels.cache.get('gen').sets[1];
    assert(restored.length === 3 && restored.find((item) => item.id === 'u9')?.allow === P.ViewChannel, `restored: ${JSON.stringify(restored, (k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
    assert(guild.channels.cache.get('maint').deleted, 'maintenance channel kept');
    assert(readMaintenanceState('888') === null, 'state not cleared');
    const again = await disableMaintenance(guild);
    assert(again.errors, 'off accepted without maintenance');
  });

  await check('/server maintenance on then off through the command', async () => {
    const server = require('../src/commands/server');
    const guild = makeMaintenanceGuild();
    const run = async (etat) => {
      const replies = [];
      await server.execute({
        inGuild: () => true,
        guild,
        guildId: guild.id,
        channelId: 'cmd',
        user: { id: '42', tag: 'owner' },
        member: { permissions: { has: () => true }, roles: { cache: new Map() }, guild },
        options: { getSubcommand: () => 'maintenance', getString: (name) => (name === 'etat' ? etat : null), getBoolean: () => null },
        reply: async (payload) => { replies.push(payload); },
        deferReply: async () => {},
        editReply: async (payload) => { replies.push(payload); },
      });
      return replies.map((reply) => reply.content).join('\n');
    };
    const on = await run('on');
    assert(/Maintenance activée/.test(on) && /Administrateur/.test(on), on);
    const off = await run('off');
    assert(/Maintenance terminée/.test(off), off);
  });

  await check('channels created during maintenance get hidden and are revealed with their own permissions', async () => {
    const { hideNewChannels } = require('../src/services/maintenanceService');
    const guild = makeMaintenanceGuild();
    await enableMaintenance(guild);
    const built = { id: 'new1', name: 'nouveau', isThread: () => false, sets: [] };
    built.permissionOverwrites = {
      cache: new Map([['r1', { id: 'r1', type: OverwriteType.Role, allow: { bitfield: P.ViewChannel }, deny: { bitfield: 0n } }]]),
      set: async (next) => { built.sets.push(next); },
    };
    guild.channels.cache.set('new1', built);
    const hidden = await hideNewChannels(guild);
    assert(hidden.hidden === 1 && built.sets[0].some((item) => item.id === '888'), 'new channel not hidden');
    await disableMaintenance(guild);
    assert(built.sets[1].length === 1 && built.sets[1][0].id === 'r1', 'new channel not restored');
  });

  await check('template channels start hidden with their target permissions saved', async () => {
    const guild = makeMaintenanceGuild();
    await enableMaintenance(guild);
    let request;
    guild.channels.create = async options => { request = options; return { id: 'new2', name: options.name }; };
    await require('../src/services/maintenanceService').createTemplateChannel(guild, {
      name: 'test', permissionOverwrites: [{ id: 'r1', type: OverwriteType.Role, allow: { bitfield: P.ViewChannel }, deny: { bitfield: 0n } }],
    });
    assert(request.permissionOverwrites.some(item => item.id === guild.roles.everyone.id && item.deny === P.ViewChannel), 'public at creation');
    assert(readMaintenanceState(guild.id).channels.find(item => item.id === 'new2').overwrites[0].id === 'r1', 'lost target');
    await disableMaintenance(guild);
  });

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} server wipe and maintenance checks passed.`);

  require('node:fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });

  if (failed.length) {
    process.exitCode = 1;
  }
};

main().catch((error) => {
  console.error(`[FAIL] verify-guild-wipe: ${error.stack || error.message}`);
  process.exitCode = 1;
});
