// Checks the heartbeat sent to status.zerolimit.agency, with a fake fetch (no network).
const assert = require('node:assert/strict');

process.env.STATUS_HEARTBEAT_SECRET = 'x'.repeat(40);
process.env.STATUS_HEARTBEAT_URL = 'https://example.test/api/status/heartbeat';
const calls = [];
global.fetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200 }; };

const { startStatusHeartbeat, stopStatusHeartbeat } = require('../src/services/statusHeartbeat');

(async () => {
  assert.equal(startStatusHeartbeat({ ws: { status: 5 } }), true);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 0, 'no beat while Discord is not connected');

  await stopStatusHeartbeat();
  calls.length = 0;
  startStatusHeartbeat({ ws: { status: 0 } });
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://example.test/api/status/heartbeat');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${'x'.repeat(40)}`);
  assert.equal(calls[0].init.body, '{}');

  await stopStatusHeartbeat();
  assert.equal(calls.at(-1).init.body, '{"state":"stopping"}');
  console.log('verify-status-heartbeat: OK');
  process.exit(0);
})().catch((error) => { console.error(error); process.exit(1); });
