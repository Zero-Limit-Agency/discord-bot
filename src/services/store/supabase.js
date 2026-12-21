const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

function supabase(url, key, transport = fetch) {
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url) || !key) throw new Error('Configuration Supabase incomplète.');
  const bucket = '/storage/v1/object/zl-discord-private/';
  const rows = new Map();
  const banners = new Map();
  let pending = Promise.resolve();
  let failure;
  let generation = 0;

  async function request(route, data, method = 'POST') {
    const binary = Buffer.isBuffer(data);
    const response = await transport(url + route, {
      method, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
      body: binary ? data : JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Supabase ' + response.status + ' — écriture ou lecture refusée. Vérifier la révision.');
    return response;
  }
  const rpc = (fn, body) => request('/rest/v1/rpc/zl_bot_' + fn, body);
  async function flush() {
    await pending;
    if (failure) throw failure;
  }
  async function refresh() {
    await flush();
    const before = generation;
    const remote = await (await rpc('read', {})).json();
    const next = new Map();
    for (const row of remote) {
      const id = row.guild_id + '/' + row.domain;
      if (row.payload && row.domain === 'welcome-banners') {
        const { object } = row.payload;
        if (!object.startsWith(row.guild_id + '/') || !/^[0-9]+\/[a-f0-9-]+$/.test(object)) throw new Error('Bannière invalide.');
        if (!banners.has(object)) banners.set(object, Buffer.from(await (await request(bucket + object, undefined, 'GET')).arrayBuffer()));
      }
      next.set(id, row);
    }
    if (before !== generation) return false;
    rows.clear();
    for (const [id, row] of next) rows.set(id, row);
    generation++;
    return true;
  }
  function put(g, k, data, who = 'bot', insertOnly = false) {
    if (failure) throw failure;
    if (!/^[0-9]{5,25}$/.test(g)) throw new Error('Serveur invalide.');
    const id = g + '/' + k;
    const current = rows.get(id);
    if (insertOnly && current) throw new Error('Conflit de données, import refusé.');
    const bytes = data?.bytes;
    const v = bytes ? { file: data.file, object: g + '/' + randomUUID() } : JSON.parse(JSON.stringify(data));
    if (isDeepStrictEqual(current?.payload, v)) return;
    if (bytes) banners.set(v.object, bytes);
    const expected = current?.revision || 0;
    generation++;
    rows.set(id, { guild_id: g, domain: k, revision: expected + 1, payload: v });
    pending = pending.then(async () => {
      if (failure) return;
      if (bytes) await request(bucket + v.object, bytes);
      await rpc('write', { g, k, v, expected, who });
    }).catch(error => { failure = error; });
  }
  function get(g, k) {
    if (failure) throw failure;
    const value = rows.get(g + '/' + k)?.payload;
    if (k === 'welcome-banners' && value) return { file: value.file, bytes: banners.get(value.object) };
    return structuredClone(value);
  }
  function ids(k) {
    return [...rows.values()].filter(row => row.domain === k && row.payload != null).map(row => row.guild_id);
  }
  const log = (g, who, op) => rpc('log', { g, who, op });
  return { get, put, refresh, flush, ids, log, has: (g, k) => rows.has(g + '/' + k) };
}
module.exports = supabase;
