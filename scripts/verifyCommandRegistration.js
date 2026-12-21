/*
 * Offline checks for slash command registration: which commands go global,
 * which stay on the home server, Discord limits, and the DM guard.
 * No Discord API calls.
 */
process.env.NODE_ENV = 'production';

const { InteractionContextType } = require('discord.js');
const { buildGuildCommandSet, buildRegistrationPlan, loadCommandModules } = require('../src/services/commandRegistry');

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

const walkOptions = (options = [], visit, depth = 0) => {
  options.forEach((option) => {
    visit(option, depth);
    walkOptions(option.options, visit, depth + 1);
  });
};

const main = async () => {
  const modules = loadCommandModules();
  const homeOnlyNames = modules.filter((command) => command.homeOnly).map((command) => command.data.name).sort();

  await check('direct commands, forms and private owner actions', async () => {
    const commands = Object.fromEntries(modules.map(m => [m.data.name, m.data.toJSON()]));
    for (const key of ['vocal','reglement','compteur','bienvenue','publier','reactions','logs','tickets']) {
      assert(commands[key].options.some(o => o.name === 'actif'), key);
    }
    assert(commands.maintenance && !commands.server.options.some(o => o.name === 'maintenance'), 'maintenance duplicated');
    assert(!commands.fonctions && !commands.config.options.length && !commands.announce.options.length, 'legacy options');
    const panel = require('../src/components/controlPanel');
    for (const key of ['look','profil','bienvenue','site','annonce','depot']) {
      const fields = panel.modal(key).toJSON().components;
      assert(fields.length && fields.length <= 5, 'modal invalid');
    }
    const replies = [];
    await panel.handle({ user: { id: 'guest' }, guildId: '100001', customId: 'zl:confirm', reply: data => replies.push(data) });
    assert(replies[0].content.includes('refusé'), 'unauthorized reset');
  });

  await check('guild mode registers every command on the home server', async () => {
    const plan = buildRegistrationPlan(modules, { global: false, guildId: '1' });
    assert(plan.global === null, 'guild mode must not touch global commands');
    assert(plan.guild.length === modules.length, `expected ${modules.length}, got ${plan.guild.length}`);
  });

  await check('global mode keeps Zero Limit content on the home server only', async () => {
    const plan = buildRegistrationPlan(modules, { global: true, guildId: '1' });
    const globalNames = plan.global.map((command) => command.name);
    const guildNames = plan.guild.map((command) => command.name).sort();
    assert(homeOnlyNames.length > 0, 'no home-only command found');
    assert(JSON.stringify(guildNames) === JSON.stringify(homeOnlyNames), `home server got ${guildNames}`);
    assert(!globalNames.some((name) => homeOnlyNames.includes(name)), 'a home-only command went global');
    assert(globalNames.includes('server') && globalNames.includes('youtube'), 'shared commands missing');
    assert(globalNames.length + guildNames.length === modules.length, 'a command was lost');
  });

  await check('global mode without GUILD_ID skips home-only commands instead of publishing them', async () => {
    const plan = buildRegistrationPlan(modules, { global: true, guildId: '' });
    assert(plan.guild === null && plan.skippedHomeOnly === homeOnlyNames.length, JSON.stringify({ guild: plan.guild, skipped: plan.skippedHomeOnly }));
  });

  await check('every command is limited to servers and respects Discord limits', async () => {
    const plan = buildRegistrationPlan(modules, { global: false, guildId: '1' });
    const names = new Set();

    plan.guild.forEach((command) => {
      assert(!names.has(command.name), `duplicate command /${command.name}`);
      names.add(command.name);
      assert(JSON.stringify(command.contexts) === JSON.stringify([InteractionContextType.Guild]), `/${command.name} usable outside servers`);
      assert(command.dm_permission === undefined, `/${command.name} still sends dm_permission`);
      assert(/^[-_\p{L}\p{N}]{1,32}$/u.test(command.name) && command.name === command.name.toLowerCase(), `bad name /${command.name}`);
      assert(command.description.length >= 1 && command.description.length <= 100, `/${command.name} description length`);
      assert((command.options || []).length <= 25, `/${command.name} has too many options`);
      assert(JSON.stringify(command).length < 8000, `/${command.name} is too large`);

      walkOptions(command.options, (option) => {
        assert(option.name.length <= 32 && option.name === option.name.toLowerCase(), `/${command.name} option ${option.name}`);
        assert(option.description.length >= 1 && option.description.length <= 100, `/${command.name} option ${option.name} description`);
        assert((option.choices || []).length <= 25, `/${command.name} option ${option.name} has too many choices`);
        assert((option.options || []).length <= 25, `/${command.name} option ${option.name} has too many sub-options`);
      });
    });
  });

  await check('a command used outside a server gets a clear refusal', async () => {
    const config = require('../src/config');
    const interactionCreate = require('../src/events/interactionCreate');
    const replies = [];
    let executed = false;
    const commands = new Map([['server', { execute: async () => { executed = true; } }]]);
    const ownerId = config.botOwnerIds[0] || '1';
    await interactionCreate.execute({
      isAutocomplete: () => false,
      isMessageComponent: () => false,
      isChatInputCommand: () => true,
      inGuild: () => false,
      commandName: 'server',
      guildId: null,
      user: { id: ownerId },
      client: { commands },
      reply: async (payload) => { replies.push(payload); },
    });
    assert(!executed, 'command ran in a DM');
    assert(replies.length === 1 && /serveur|propriétaire/.test(replies[0].content), JSON.stringify(replies));
  });

  await check('per-server set: home server gets everything, others only shared commands', async () => {
    const home = buildGuildCommandSet(modules, { isHome: true }).map((command) => command.name);
    const other = buildGuildCommandSet(modules, { isHome: false }).map((command) => command.name);
    assert(home.length === modules.length, `home has ${home.length}/${modules.length}`);
    assert(homeOnlyNames.every((name) => !other.includes(name)), `home-only leaked: ${other}`);
    assert(other.includes('server'), 'server missing on client servers');
  });

  await check('automatic sync registers on every server, skips when global commands exist', async () => {
    const config = require('../src/config');
    const previousHome = config.guildId;
    config.guildId = '100';
    const { syncAllGuildCommands } = require('../src/services/commandSync');
    const makeGuild = (id) => ({ id, name: `g${id}`, sets: [], commands: { set: async function set(list) { this.owner.sets.push(list); } } });
    const guilds = [makeGuild('100'), makeGuild('200')];
    guilds.forEach((guild) => { guild.commands.owner = guild; });
    const client = {
      commands: new Map(modules.map((command) => [command.data.name, command])),
      guilds: { cache: new Map(guilds.map((guild) => [guild.id, guild])) },
      application: { commands: { fetch: async () => new Map() } },
    };

    const results = await syncAllGuildCommands(client);
    assert(results.length === 2 && results.every((result) => result.ok), JSON.stringify(results));
    assert(guilds[0].sets[0].length === modules.length, 'home server incomplete');
    assert(guilds[1].sets[0].every((command) => !homeOnlyNames.includes(command.name)), 'home-only on client server');

    client.application.commands.fetch = async () => new Map([['1', {}]]);
    const skipped = await syncAllGuildCommands(client);
    assert(skipped.length === 0 && guilds[1].sets.length === 1, 'synced despite global commands');
    config.guildId = previousHome;
  });

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} command registration checks passed.`);

  if (failed.length) {
    process.exitCode = 1;
  }
};

main().catch((error) => {
  console.error(`[FAIL] verify-command-registration: ${error.stack || error.message}`);
  process.exitCode = 1;
});
