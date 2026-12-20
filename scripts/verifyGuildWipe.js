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

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} server wipe checks passed.`);

  require('node:fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });

  if (failed.length) {
    process.exitCode = 1;
  }
};

main().catch((error) => {
  console.error(`[FAIL] verify-guild-wipe: ${error.stack || error.message}`);
  process.exitCode = 1;
});
