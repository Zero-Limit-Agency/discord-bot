const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

/*
 * Shared storage. Every document (one server + one domain) is kept in memory
 * and saved in the background:
 * - network cut or Supabase down: the change stays in memory, reads keep
 *   working for every server, and the save is retried until it goes through;
 * - refused save (someone else changed the document): only this document goes
 *   back to the shared version, and the next flush() of its server says so.
 * refresh() only asks for what changed since the last read.
 */

const RETRY_DELAYS_MS = [1000, 2000, 5000, 10000, 30000];
const FLUSH_TIMEOUT_MS = 15000;
const FAILURE_TTL_MS = 60000;
const BUCKET = 'zl-discord-private';
const IMAGES = ['welcome-banners', 'logos'];
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms).unref(); });

function supabase(url, key, transport = fetch, { delays = RETRY_DELAYS_MS, report = () => {} } = {}) {
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url) || !key) throw new Error('Configuration Supabase incomplète.');
  const objects = '/storage/v1/object/' + BUCKET;
  const confirmed = new Map(); // what the database holds
  const dirty = new Map(); // newer local values, not saved yet
  const revisions = new Map(); // revision each waiting change is based on
  const workers = new Map();
  const images = new Map();
  let failures = [];
  let cursor = 0;
  let unseen = false;

  async function request(route, data, method = 'POST') {
    const binary = Buffer.isBuffer(data);
    let response;
    try {
      response = await transport(url + route, {
        method, redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { apikey: key, Authorization: 'Bearer ' + key,
          ...(data === undefined ? {} : { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }),
          ...(binary ? { 'x-upsert': 'true' } : {}) },
        body: binary ? data : JSON.stringify(data),
      });
    } catch (error) {
      throw Object.assign(new Error('Supabase injoignable (' + error.message + ').'), { transient: true });
    }
    if (!response.ok) {
      const { status } = response;
      throw Object.assign(new Error('Supabase ' + status + (status === 409
        ? ' : ces réglages ont été modifiés ailleurs entre-temps, changement non enregistré.' : ' : lecture ou écriture refusée.')),
      { status, transient: status >= 500 || status === 429 || status === 408 });
    }
    return response;
  }
  const rpc = (fn, body) => request('/rest/v1/rpc/zl_bot_' + fn, body);

  const current = id => dirty.get(id) || confirmed.get(id);
  function pruneImages() {
    const used = new Set([...confirmed.values(), ...dirty.values()].map(row => row.payload?.object));
    for (const object of images.keys()) if (!used.has(object)) images.delete(object);
  }

  /** Reads what changed since the last call. */
  async function pull() {
    const { cursor: next, documents } = await (await rpc('read', { since: cursor })).json();
    for (const row of documents) {
      if (!IMAGES.includes(row.domain) || !row.payload) continue;
      const { object } = row.payload;
      if (!/^[0-9]+\/[a-f0-9-]+$/.test(object) || !object.startsWith(row.guild_id + '/')) throw new Error('Image invalide.');
      if (!images.has(object)) images.set(object, Buffer.from(await (await request(objects + '/' + object, undefined, 'GET')).arrayBuffer()));
    }
    for (const row of documents) {
      const id = row.guild_id + '/' + row.domain;
      if ((confirmed.get(id)?.revision || 0) >= row.revision) continue;
      confirmed.set(id, row);
      unseen = true;
    }
    cursor = Math.max(cursor, next);
    pruneImages();
  }

  /** Returns true when something changed since the last refresh, even if save() read it first. */
  async function refresh() {
    await pull();
    const changed = unseen;
    unseen = false;
    return changed;
  }

  async function save(id) {
    let attempt = 0;
    let sent = [];
    while (dirty.has(id)) {
      const change = dirty.get(id);
      const { guild_id: g, domain: k, payload: v } = change;
      const expected = revisions.get(id);
      const settle = payload => {
        const before = confirmed.get(id);
        const replaced = before?.payload?.object;
        // A refresh may already hold this version, or a newer one.
        if ((before?.revision || 0) <= expected) confirmed.set(id, { guild_id: g, domain: k, payload, revision: expected + 1 });
        revisions.set(id, expected + 1);
        if (dirty.get(id)?.payload === payload) dirty.delete(id);
        if (attempt) report('recovered', { guildId: g, domain: k });
        attempt = 0;
        sent = [];
        // Best effort: erase() removes whatever is left.
        if (before?.revision === expected && replaced && replaced !== payload?.object) request(objects + '/' + replaced, undefined, 'DELETE').catch(() => {});
      };
      try {
        if (change.bytes && !change.uploaded) {
          await request(objects + '/' + v.object, change.bytes);
          change.uploaded = true;
        }
        sent.push(v);
        await rpc('write', { g, k, v, expected, who: change.who });
        settle(v);
      } catch (error) {
        try {
          if (error.status === 409) {
            await pull();
            // The answer to an earlier attempt was lost, but it had been saved.
            const row = confirmed.get(id);
            const mine = attempt && row?.revision === expected + 1
              ? sent.findIndex(payload => isDeepStrictEqual(payload, row.payload)) : -1;
            if (mine >= 0) {
              settle(sent[mine]);
              continue;
            }
          }
        } catch (reading) {
          if (reading.transient) error = reading;
        }
        if (error.transient) {
          attempt += 1;
          report('retry', { guildId: g, domain: k, attempt, error: error.message });
          await wait(delays[Math.min(attempt, delays.length) - 1]);
          continue;
        }
        dirty.delete(id);
        failures.push({ guild: g, error, at: Date.now() });
        report('refused', { guildId: g, domain: k, error: error.message });
      }
    }
    revisions.delete(id);
    pruneImages();
  }
  function launch(id) {
    workers.set(id, save(id).then(() => {
      workers.delete(id);
      if (dirty.has(id)) {
        revisions.set(id, confirmed.get(id)?.revision || 0);
        launch(id);
      }
    }));
  }

  /** Waits for the saves (of one server, or all) and throws when one was refused. */
  async function flush(guild, limit = FLUSH_TIMEOUT_MS) {
    const deadline = Date.now() + limit;
    const running = () => [...workers].filter(([id]) => !guild || id.startsWith(guild + '/')).map(([, job]) => job);
    while (running().length) {
      let timer;
      const done = await Promise.race([
        Promise.all(running()).then(() => true),
        new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now()), false); }),
      ]);
      clearTimeout(timer);
      if (!done) {
        throw Object.assign(new Error('Supabase ne répond pas. Le changement est gardé en mémoire et sera enregistré dès son retour. Ne redémarre pas le bot avant.'),
          { code: 'STORE_PENDING' });
      }
    }
    failures = failures.filter(failure => Date.now() - failure.at < FAILURE_TTL_MS);
    const mine = failures.filter(failure => !guild || failure.guild === guild);
    failures = failures.filter(failure => !mine.includes(failure));
    if (mine.length) throw mine[0].error;
  }

  function put(g, k, data, who = 'bot', insertOnly = false) {
    if (!/^[0-9]{5,25}$/.test(g)) throw new Error('Serveur invalide.');
    const id = g + '/' + k;
    if (insertOnly && current(id)) throw new Error('Conflit de données, import refusé.');
    const bytes = data?.bytes;
    const payload = bytes ? { file: data.file, object: g + '/' + randomUUID() } : JSON.parse(JSON.stringify(data));
    if (isDeepStrictEqual(current(id)?.payload, payload)) return;
    if (bytes) images.set(payload.object, bytes);
    dirty.set(id, { guild_id: g, domain: k, payload, bytes, who });
    if (!workers.has(id)) {
      revisions.set(id, confirmed.get(id)?.revision || 0);
      launch(id);
    }
  }
  function get(g, k) {
    const value = current(g + '/' + k)?.payload;
    if (IMAGES.includes(k) && value) return { file: value.file, bytes: images.get(value.object) };
    return structuredClone(value);
  }
  const keys = () => new Set([...confirmed.keys(), ...dirty.keys()]);
  const ids = k => [...keys()].filter(id => id.endsWith('/' + k) && current(id).payload != null).map(id => id.split('/')[0]);

  // Journal of who did what: never blocks a command.
  const log = (g, who, op) => {
    rpc('log', { g, who, op }).catch(error => report('log', { guildId: g, error: error.message }));
  };

  /** Removes everything about one server, files and journal included. */
  async function erase(g) {
    if (!/^[0-9]{5,25}$/.test(g)) throw new Error('Serveur invalide.');
    // An empty document stays so that the other running copies see the removal.
    for (const id of keys()) if (id.startsWith(g + '/')) put(g, id.slice(g.length + 1), null, 'erase');
    await flush(g);
    const files = await (await request('/storage/v1/object/list/' + BUCKET, { prefix: g, limit: 1000 })).json();
    if (files.length) await request(objects, { prefixes: files.map(file => g + '/' + file.name) }, 'DELETE');
    await rpc('forget', { g });
  }

  return { get, put, refresh, flush, ids, log, erase, has: (g, k) => Boolean(current(g + '/' + k)) };
}
module.exports = supabase;
