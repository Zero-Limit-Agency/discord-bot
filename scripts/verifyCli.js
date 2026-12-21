const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zl-plan-'));
process.env.DATA_DIR = root;
const config = require('../src/config');
const { run } = require('../src/services/actions/plan');
config.discordTemplateExecutionEnabled = true;
config.protectedGuildIds = [];

async function check() {
  const calls = [];
  const c = { id: '22', name: 'Test', manageable: true, type: 0,
    delete: async () => { calls.push('delete'); return c; },
    edit: async patch => { calls.push(patch); throw new Error('refus'); },
    permissionOverwrites: { cache: new Map([['11', { id: '11', type: 0, allow: 1n, deny: 0n }]]),
      set: async entries => { calls.push(entries); return c; } },
  };
  const guild = { id: '100001', features: [], channels: { cache: new Map([[c.id, c]]) },
    roles: { cache: new Map([['11', { id: '11' }], ['12', { id: '12' }]]) },
    emojis: { cache: new Map() }, autoModerationRules: { fetch: async () => new Map() } };
  const plan = { guildId: guild.id, actions: [{ op: 'channel.delete', id: c.id }] };
  await assert.rejects(run(guild, { ...plan, guildId: '100002' }), /serveur/);
  const draft = await run(guild, plan);
  assert.deepEqual(draft.deletions, ['22']);
  const apply = { apply: true, expect: draft.revision };
  await assert.rejects(run(guild, plan, apply), /Confirmer/);
  c.name = 'Changement';
  await assert.rejects(run(guild, plan, { ...apply, confirm: '22' }), /périmée/);
  c.name = 'Test';
  assert.equal(calls.length, 0);
  await run(guild, plan, { ...apply, confirm: '22' });
  assert.deepEqual(calls, ['delete']);
  config.protectedGuildIds.push(guild.id);
  await assert.rejects(run(guild, plan), /protégée/);
  config.protectedGuildIds = [];
  plan.actions.unshift({ op: 'channel.edit', id: '22', data: { name: 'Nouveau' } });
  const result = await run(guild, plan, { apply: true, expect: (await run(guild, plan)).revision, confirm: '22' });
  assert.equal(result.failure.op, 'channel.edit');
  assert.equal(calls.length, 2);
  plan.actions = [{ op: 'permissions', id: '22', data: [{ id: '12', allow: ['ViewChannel'] }] }];
  await run(guild, plan, { apply: true, expect: (await run(guild, plan)).revision });
  assert.equal(calls.at(-1).length, 2);
  assert.equal(calls.at(-1)[0].allow, '1');
  console.log('CLI simulation, drift, deletion, failure and preservation passed.');
}
check().finally(() => fs.rmSync(root, { recursive: true, force: true }));
