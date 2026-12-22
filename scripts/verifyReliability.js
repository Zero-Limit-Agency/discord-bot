/*
 * Offline checks: Supabase outages and incremental reads, stored logo, data
 * deletion of a server, private alerts to the owner. No network, no Discord.
 */
process.env.NODE_ENV = 'production';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zl-reliability-'));
process.env.DATA_DIR = root;
const config = require('../src/config');
const storage = require('../src/services/store');
const supabase = require('../src/services/store/supabase');
const fakeSupabase = require('./fakeSupabase');
const logger = require('../src/utils/logger');

const a = '100000000000000001';
const b = '100000000000000002';
const owner = '100000000000000009';
const png = Buffer.from('89504e470d0a1a0a00', 'hex');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = async (label, fn) => {
  try {
    await fn();
    results.push(true);
    console.log(`[PASS] ${label}`);
  } catch (error) {
    results.push(false);
    console.error(`[FAIL] ${label}: ${error.stack}`);
  }
};
const connect = (cloud, options) => supabase('https://example.supabase.co', 'test', cloud.transport, { delays: [5], ...options });

const main = async () => {
  await check('Supabase cut: every server stays readable and the change is saved afterwards', async () => {
    const cloud = fakeSupabase();
    const events = [];
    const bot = connect(cloud, { report: (event) => events.push(event) });
    bot.put(a, 'guild-setups', { n: 1 });
    bot.put(b, 'guild-setups', { n: 1 });
    await bot.flush();
    cloud.state.fault = () => { throw new Error('coupure'); };
    bot.put(a, 'guild-setups', { n: 2 });
    bot.put(a, 'guild-setups', { n: 3 });
    await assert.rejects(bot.flush(a, 30), { code: 'STORE_PENDING' });
    await bot.flush(b, 30);
    assert.equal(bot.get(a, 'guild-setups').n, 3);
    assert.equal(bot.get(b, 'guild-setups').n, 1);
    cloud.state.fault = null;
    await bot.flush();
    assert.equal(cloud.rows.get(`${a}/guild-setups`).payload.n, 3);
    assert(events.includes('retry') && events.includes('recovered') && !events.includes('refused'));
  });

  await check('a save whose answer was lost is not mistaken for a conflict', async () => {
    const cloud = fakeSupabase();
    const bot = connect(cloud);
    let lost = 0;
    cloud.state.fault = async (call, run) => {
      if (call.name === 'zl_bot_write' && lost === 0) {
        lost += 1;
        run();
        throw new Error('réponse perdue');
      }
    };
    bot.put(a, 'guild-setups', { n: 1 });
    await bot.flush();
    bot.put(a, 'guild-setups', { n: 2 });
    await bot.flush();
    assert.equal(cloud.rows.get(`${a}/guild-setups`).payload.n, 2);
  });

  await check('a refused save only concerns its document and shows the shared version', async () => {
    const cloud = fakeSupabase();
    const bot = connect(cloud);
    const pc = connect(cloud);
    bot.put(a, 'guild-profiles', { from: 'bot' });
    await bot.flush();
    await pc.refresh();
    pc.put(a, 'guild-profiles', { from: 'pc' });
    pc.put(b, 'guild-setups', { from: 'pc' });
    await pc.flush();
    bot.put(a, 'guild-profiles', { from: 'stale' });
    bot.put(b, 'maintenance', { channels: [] });
    await bot.flush(b);
    await assert.rejects(bot.flush(a), /409/);
    await bot.flush();
    assert.equal(bot.get(a, 'guild-profiles').from, 'pc');
    assert.equal(bot.get(b, 'guild-setups').from, 'pc');
    assert.equal(await bot.refresh(), true, 'a change read during a save must still be announced');
    bot.put(a, 'guild-profiles', { from: 'bot again' });
    await bot.flush();
    assert.equal(cloud.rows.get(`${a}/guild-profiles`).payload.from, 'bot again');
  });

  await check('refresh only downloads what changed', async () => {
    const cloud = fakeSupabase();
    const bot = connect(cloud);
    const pc = connect(cloud);
    bot.put(a, 'logos', { file: `${a}.png`, bytes: png });
    bot.put(b, 'guild-setups', { n: 1 });
    await bot.flush();
    await pc.refresh();
    assert(pc.get(a, 'logos').bytes.equals(png));
    cloud.state.calls.length = 0;
    assert.equal(await pc.refresh(), false);
    assert.equal(cloud.state.calls.length, 1);
    bot.put(b, 'guild-setups', { n: 2 });
    await bot.flush();
    let received = null;
    cloud.state.fault = async (call, run) => {
      if (call.name !== 'zl_bot_read') return null;
      const response = run();
      received = (await response.clone().json()).documents;
      return response;
    };
    assert.equal(await pc.refresh(), true);
    assert.deepEqual(received.map((row) => row.guild_id), [b]);
    assert.equal(pc.get(b, 'guild-setups').n, 2);
  });

  await check('erasing a server leaves nothing of it in Supabase, and nothing changes for the others', async () => {
    const cloud = fakeSupabase();
    const bot = connect(cloud);
    const pc = connect(cloud);
    for (const id of [a, b]) {
      bot.put(id, 'guild-setups', { n: id });
      bot.put(id, 'logos', { file: `${id}.png`, bytes: png });
    }
    await bot.flush();
    await pc.refresh();
    await bot.erase(a);
    assert.equal(cloud.objects.size, 1);
    assert([...cloud.rows.values()].filter((row) => row.guild_id === a).every((row) => row.payload === null));
    assert(cloud.state.calls.some((call) => call.name === 'zl_bot_forget'));
    await pc.refresh();
    assert.equal(pc.get(a, 'guild-setups'), null);
    assert.equal(pc.get(b, 'guild-setups').n, b);
    assert.deepEqual(pc.ids('guild-setups'), [b]);
  });

  await check('an uploaded logo is kept as a file and sent with the messages', async () => {
    const { saveGuildImage, isExpiringLink } = require('../src/services/guildImageStore');
    const { readGuildProfile, updateGuildProfile } = require('../src/services/guildProfileStore');
    const { resolveGuildLogo } = require('../src/services/guildBranding');
    const { createWelcomeMessage } = require('../src/embeds/welcomeEmbed');
    const upload = { url: 'https://cdn.discordapp.com/ephemeral-attachments/1/2/logo.png', name: 'logo.png', contentType: 'image/png', size: png.length };
    const guild = { id: a, name: 'Client', memberCount: 2, channels: { cache: new Map() }, iconURL: () => 'https://cdn.discordapp.com/icons/1/2.png' };
    const saved = await saveGuildImage('logos', a, upload, async () => new Response(png));
    assert.deepEqual(saved, { file: `${a}.png` });
    updateGuildProfile(a, (draft) => ({ ...draft, branding: { ...draft.branding, logoFile: saved.file } }));
    updateGuildProfile(a, (draft) => ({ ...draft, language: 'fr' }));
    assert.equal(readGuildProfile(a).branding.logoFile, saved.file);
    assert.equal(resolveGuildLogo(guild).url, 'attachment://server-logo.png');
    assert.deepEqual(resolveGuildLogo(guild, { canAttach: false }), { url: guild.iconURL(), files: [] });
    const member = { guild, client: {}, user: { username: 'x', displayAvatarURL: () => 'https://cdn.discordapp.com/a.png' }, toString: () => '<@1>' };
    for (const style of [undefined, 'carte']) {
      updateGuildProfile(a, (draft) => ({ ...draft, welcome: { style } }));
      const message = createWelcomeMessage(member);
      assert(JSON.stringify(message.embeds[0]).includes('attachment://server-logo.png'), style);
      assert(message.files.length === 1 && fs.existsSync(message.files[0].attachment), style);
      assert(!JSON.stringify(createWelcomeMessage(member, null, { canAttach: false }).embeds[0]).includes('attachment://'));
    }
    assert(isExpiringLink(upload.url) && !isExpiringLink(guild.iconURL()) && !isExpiringLink(null));
    assert((await saveGuildImage('logos', a, { ...upload, size: 3 * 1024 * 1024 })).error.includes('2 Mo'));
    // Same server, other format: the old file goes away.
    storage.saveImage('logos', a, `${a}.webp`, png);
    assert.equal(storage.image('logos', a, `${a}.png`), null);
  });

  await check('/server oublier: owner only, confirmation, protections, nothing left on disk', async () => {
    const { describeGuildData } = require('../src/services/guildDataService');
    const { inGuild, saveDraftTemplate } = require('../src/services/draftTemplateStore');
    const { createBuildJob, updateBuildJob } = require('../src/services/buildJobService');
    const { readGuildSetup } = require('../src/services/guildSetupStore');
    const { handleForget } = require('../src/commands/server/forget');
    for (const id of [a, b]) {
      for (const kind of ['guild-setups', 'guild-profiles', 'guild-templates']) storage.put(id, kind, { guildId: id });
      storage.put(id, 'maintenance', { guildId: id, channels: [] });
      storage.saveImage('welcome-banners', id, `${id}.png`, png);
      storage.saveGrouped('temp-voice', id, { [id]: { room: id } });
      storage.saveGrouped('youtube-subscriptions', id, { [id]: [{ name: id }] });
      inGuild(id, () => saveDraftTemplate({ name: 'Brouillon' }));
      createBuildJob({ runId: `run-${id}`, guildId: id, status: 'running' });
    }
    assert(readGuildSetup(a));
    const guilds = new Map([[a, { id: a, name: 'Client' }]]);
    const run = async (userId, choice, serveur = null) => {
      const seen = [];
      const reply = async (payload) => {
        seen.push(payload.content);
        return { resource: { message: { awaitMessageComponent: async () => {
          if (!choice) throw new Error('time');
          return { customId: `server-forget:${choice}`, user: { id: userId }, deferUpdate: async () => {}, update: reply };
        } } } };
      };
      await handleForget({ user: { id: userId }, guildId: a, client: { guilds: { cache: guilds } }, options: { getString: () => serveur }, reply, editReply: reply });
      return seen.at(-1);
    };
    config.botOwnerIds = [owner];
    assert((await run('1', 'confirm')).includes('propriétaire'));
    assert((await run(owner, 'confirm')).includes('création'));
    updateBuildJob(`run-${a}`, { status: 'completed' });
    updateBuildJob(`run-${b}`, { status: 'completed' });
    assert((await run(owner, 'confirm')).includes('maintenance'));
    storage.put(a, 'maintenance', null);
    config.guildId = a;
    assert((await run(owner, 'confirm')).includes('principal'));
    config.guildId = '';
    assert((await run(owner, 'cancel')).includes('Annulé') && (await run(owner)).includes('Temps écoulé'));
    assert((await run(owner, 'confirm', '../x')).includes('invalide'));
    assert.equal(describeGuildData(a).length, 9, describeGuildData(a).join());
    assert((await run(owner, 'confirm')).startsWith('✅'));
    assert.deepEqual(describeGuildData(a), []);
    assert.equal(readGuildSetup(a), null);
    const left = fs.readdirSync(root, { recursive: true }).map(String).filter((name) => name.includes(a));
    assert.deepEqual(left, []);
    assert(!fs.readFileSync(path.join(root, 'temp-voice.json'), 'utf8').includes(a));
    assert(!fs.readFileSync(path.join(root, 'youtube-subscriptions.json'), 'utf8').includes(a));
    assert.equal(describeGuildData(b).length, 9);
    // The bot left this server: an old maintenance backup no longer blocks.
    assert((await run(owner, 'confirm', b)).startsWith('✅'));
    assert.deepEqual(describeGuildData(b), []);
  });

  await check('owner alerts: private, grouped, not repeated, never a loop', async () => {
    const { PROBLEMS, createOwnerAlerts } = require('../src/services/ownerAlerts');
    const source = fs.readdirSync(path.join(__dirname, '../src'), { recursive: true }).map(String)
      .filter((name) => name.endsWith('.js') && !name.endsWith('ownerAlerts.js'))
      .map((name) => fs.readFileSync(path.join(__dirname, '../src', name), 'utf8')).join('\n');
    for (const text of Object.keys(PROBLEMS)) assert(source.includes(`'${text}'`), `no log says: ${text}`);

    const sent = [];
    let closed = false;
    const client = {
      guilds: { cache: new Map([[a, { name: 'Client' }]]) },
      users: { fetch: async (id) => ({ send: async (payload) => {
        if (closed) throw new Error('Cannot send messages to this user');
        sent.push({ id, ...payload });
      } }) },
    };
    logger.listen(createOwnerAlerts(client, { groupMs: 10, repeatMs: 100 }).onLog);
    logger.error('Ticket creation failed', { guildId: a, error: 'Missing Permissions' });
    logger.error('Ticket creation failed', { guildId: a, error: 'Missing Permissions' });
    logger.error('Failed to send welcome message', { guildId: b, error: 'panne @everyone' });
    logger.error('Member role could not be given', { guildId: a, error: 'Unknown Member' });
    logger.warn('Something unrelated', { guildId: a });
    await pause(40);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, owner);
    assert(sent[0].content.includes('**Client** · 🎫 Tickets') && sent[0].content.includes('il manque une permission'));
    assert(sent[0].content.includes(b) && !sent[0].content.includes('@everyone'));
    assert.equal(sent[0].content.split('\n').length, 3);
    await pause(100);
    closed = true;
    logger.error('Ticket creation failed', { guildId: a, error: 'x' });
    await pause(40);
    assert.equal(sent.length, 1);
    config.botOwnerIds = [];
    await pause(100);
    logger.error('Ticket creation failed', { guildId: a, error: 'x' });
    await pause(40);
    logger.listen(() => { throw new Error('listener bug'); });
    logger.info('still alive');
    logger.listen(null);
  });

  const passed = results.filter(Boolean).length;
  console.log(`${passed}/${results.length} reliability checks passed.`);
  if (passed !== results.length) process.exitCode = 1;
};

main().finally(() => fs.rmSync(root, { recursive: true, force: true }));
