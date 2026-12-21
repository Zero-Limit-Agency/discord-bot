const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zl-store-'));
process.env.DATA_DIR = root;
const storage = require('../src/services/store');
const remote = require('../src/services/store/supabase');
const { inventory, transfer } = require('./importData');

async function check() {
  const { parseArgs } = require('./liveSetup');
  const args = ['--guild', '10000000000000001', '--template', 'fictif', '--reset'];
  assert.equal(parseArgs(args).check, true);
  assert.throws(() => parseArgs([...args, '--apply']), /confirm/);
  assert.equal(parseArgs([...args, '--apply', '--confirm', args[1]]).check, false);
  const rows = new Map();
  const objects = new Map();
  const transport = async (url, { method, body }) => {
    if (url.includes('/object/')) {
      if (method === 'GET') return new Response(objects.get(url));
      objects.set(url, body);
      return new Response('{}');
    }
    if (url.endsWith('read')) return Response.json([...rows.values()]);
    const { g, k, v, expected } = JSON.parse(body);
    const id = g + '/' + k;
    const version = rows.get(id)?.revision ?? 0;
    if (version !== expected) return new Response('', { status: 409 });
    rows.set(id, { guild_id: g, domain: k, payload: v, revision: version + 1 });
    return Response.json(version + 1);
  };
  const make = () => remote('https://example.supabase.co', 'test', transport);
  const a = '100001', b = '100002';
  for (const id of [a,b]) {
    storage.put(id, 'guild-setups', { guildId: id, bindings: { staffRoleIds: [id] }, features: { ticketPanels: [{ channelId: id }] } });
    storage.put(id, 'guild-profiles', { branding: { name: id } });
    storage.put(id, 'maintenance', { guildId: id, channels: [{ id }] });
    storage.saveGrouped('temp-voice', id, { [id]: { room: id } });
    storage.saveGrouped('youtube-subscriptions', id, { [id]: [{ name: id }] });
    storage.saveBanner(id, id + '.png', Buffer.from(id));
  }
  assert.equal(storage.banner(a, b + '.png'), null);
  const drafts = require('../src/services/draftTemplateStore');
  const templates = require('../src/services/discordTemplateService');
  drafts.inGuild(a, () => drafts.saveDraftTemplate({ name: 'Isolated' }));
  assert(drafts.inGuild(a, () => templates.listTemplates().some(entry => entry.slug === 'isolated')));
  assert(!drafts.inGuild(b, () => templates.listTemplates().some(entry => entry.slug === 'isolated')));
  const raw = { guildId: a, custom: 'preserved', branding: { extra: 'preserved' } };
  storage.put(a, 'guild-profiles', raw);
  require('../src/services/guildProfileStore').updateGuildProfile(a, draft => ({ ...draft, language: 'fr' }));
  assert.equal(storage.get(a, 'guild-profiles').custom, 'preserved');
  assert.equal(storage.get(a, 'guild-profiles').branding.extra, 'preserved');
  const items = inventory(root);
  const { disable } = require('../src/services/directCommands');
  disable(a, 'tickets', { id: a });
  assert.equal(storage.get(a, 'guild-setups').features.ticketPanels.length, 0);
  assert.equal(storage.get(b, 'guild-setups').features.ticketPanels.length, 1);
  assert.deepEqual(storage.get(a, 'guild-setups').bindings.staffRoleIds, [a]);
  assert.equal(items.length, 12);
  const bot = make(), pc = make();
  await transfer(items, bot);
  assert.equal(rows.size, 0);
  await transfer(items, bot, true);
  await pc.refresh();
  for (const { id, domain, value } of items) {
    assert.deepEqual(pc.get(id, domain), value);
    assert.notDeepEqual(pc.get(id === a ? b : a, domain), value);
  }
  const plan = await transfer([...items, { id: a, domain: 'guild-templates', value: {} }]
    .map(item => item.id === a && item.domain === 'maintenance' ? { ...item, value: { channels: [] } } : item), pc, true);
  assert.equal(plan.at(-1).action, 'suspendu');
  assert.equal(rows.size, 12);
  assert.equal(pc.get(a, 'maintenance').channels[0].id, a);
  pc.put(a, 'guild-profiles', { name: 'new' });
  await pc.flush();
  bot.put(a, 'guild-profiles', { name: 'stale' });
  await assert.rejects(bot.flush(), /409/);
  assert.equal(rows.get(a + '/guild-profiles').payload.name, 'new');
  console.log('Store isolation, simulation, import conflicts and stale writes passed.');
}
check().finally(() => fs.rmSync(root, { recursive: true, force: true }));
