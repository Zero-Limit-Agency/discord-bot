const config = require('../../config');
const files = require('./files');
const supabase = require('./supabase');
const { AsyncLocalStorage } = require('node:async_hooks');
const actor = new AsyncLocalStorage();
const homeKeys = ['staffRoleIds','socialFeeds','welcomeChannelId','welcomeLogoUrl','welcomeBannerUrl',
  'rulesBannerUrl','statusChannelId','socialsChannelId','siteStatusUrl'];
const homeSettings = () => Object.fromEntries(homeKeys.map(k => [k, config[k]]));
let remote;
const disk = () => files(config.dataDir);
const valid = id => /^[0-9]{1,25}$/.test(id);

function get(id, kind) {
  if (!valid(id)) return null;
  const data = remote ? remote.get(id, kind) ?? null : disk().read(kind + '/' + id + '.json', null);
  if (data !== null && (typeof data !== 'object' || (data.guildId && data.guildId !== id))) {
    throw new Error('Données invalides ou attribuées à un autre serveur.');
  }
  return data;
}

function put(id, kind, value) {
  if (!valid(id)) throw new Error('Serveur invalide.');
  if (remote) return remote.put(id, kind, value, actor.getStore());
  disk().write(kind + '/' + id + '.json', value);
}

function ids(kind) {
  return remote ? remote.ids(kind) : disk().list(kind).filter(f => /^[0-9]+\.json$/.test(f)).map(f => f.slice(0,-5));
}

function grouped(kind) {
  if (remote) return Object.fromEntries(ids(kind).map(id => [id, get(id, kind)]));
  const value = disk().read(kind + '.json', null);
  if (!value) return {};
  const data = kind === 'youtube-subscriptions' ? value.guilds : value;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Données illisibles.');
  return data;
}

function saveGrouped(kind, id, data) {
  if (!valid(id)) throw new Error('Serveur invalide.');
  if (remote) return put(id, kind, data[id] ?? null);
  const current = grouped(kind);
  if (data[id] === undefined) delete current[id];
  else current[id] = data[id];
  disk().write(kind + '.json', kind === 'youtube-subscriptions' ? { guilds: current } : current);
}

// Images kept for a server, one per kind: 'welcome-banners' and 'logos'.
const ownImage = (id, file) => valid(id) && Boolean(file?.startsWith(id + '.')) && /^[0-9]+\.(jpg|jpeg|webp|gif|png)$/.test(file);

function saveImage(kind, id, file, bytes) {
  if (!ownImage(id, file)) throw new Error('Nom invalide.');
  if (remote) return put(id, kind, { file, bytes });
  disk().write(kind + '/' + file, bytes);
  for (const other of disk().list(kind)) if (other !== file && ownImage(id, other)) disk().write(kind + '/' + other, null);
}

/** Path (files) or bytes (Supabase) of a stored image, or null. */
function image(kind, id, file) {
  if (!ownImage(id, file)) return null;
  if (!remote) return disk().image(kind, file);
  const stored = get(id, kind);
  return stored?.file === file ? stored.bytes || null : null;
}

/** Is anything stored under this kind (document or image) for this server? */
function holds(kind, id) {
  if (remote) return remote.get(id, kind) != null;
  return disk().list(kind).some(file => file.startsWith(id + '.'));
}

function removeImage(kind, id) {
  if (!valid(id)) throw new Error('Serveur invalide.');
  if (remote) return remote.has(id, kind) ? put(id, kind, null) : undefined;
  for (const file of disk().list(kind)) if (ownImage(id, file)) disk().write(kind + '/' + file, null);
}

function social(data) {
  if (!config.guildId) return { postedIds: [] };
  if (data) return remote ? put(config.guildId, 'social-posts', data) : disk().write('social-posts.json', data);
  return (remote ? get(config.guildId, 'social-posts') : disk().read('social-posts.json')) || { postedIds: [] };
}

let outage = false;
function report(event, meta) {
  const logger = require('../../utils/logger');
  if (event === 'retry' && meta.attempt >= 3 && !outage) {
    outage = true;
    logger.error('Shared storage unreachable', { error: meta.error });
  } else if (event === 'retry' && meta.attempt === 1) logger.warn('Shared storage save delayed', meta);
  else if (event === 'recovered') {
    outage = false;
    logger.info('Shared storage save completed', meta);
  } else if (event === 'refused') {
    // The cached value was not saved: read the shared one again.
    clearCaches();
    logger.error('Shared storage save refused', meta);
  } else if (event === 'log') logger.warn('Action could not be logged', meta);
}

function clearCaches() {
  require('../guildSetupStore').clearGuildSetupCache();
  require('../guildProfileStore').clearGuildProfileCache();
}

async function refresh() {
  if (!remote || !await remote.refresh()) return;
  clearCaches();
  const home = ids('home');
  if (home.length > 1) throw new Error('Plusieurs serveurs maison. Vérifie les imports.');
  config.guildId = home[0] || '';
  const settings = get(config.guildId, 'home');
  for (const k of homeKeys) config[k] = settings?.[k] ?? (['staffRoleIds','socialFeeds'].includes(k) ? [] : '');
}

async function start(watch = false) {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL && !SUPABASE_SERVICE_ROLE_KEY) return;
  const previousHome = config.guildId;
  remote = supabase(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, undefined, { report });
  // A short outage at boot must not keep the bot offline.
  for (let attempt = 1; ; attempt += 1) {
    try {
      await refresh();
      break;
    } catch (error) {
      if (!watch || !error.transient || attempt >= 8) throw error;
      require('../../utils/logger').warn('Shared storage unreachable at startup, retrying', { attempt, error: error.message });
      await new Promise(resolve => setTimeout(resolve, Math.min(attempt * 2000, 10000)));
    }
  }
  for (const kind of ['guild-setups','guild-profiles','maintenance','guild-templates']) {
    for (const name of disk().list(kind)) {
      if (/^[0-9]+\.json$/.test(name) && !remote.has(name.slice(0,-5), kind)) {
        throw new Error('Import manquant. Données locales conservées, démarrage suspendu.');
      }
    }
  }
  if (previousHome && config.guildId !== previousHome) throw new Error('Serveur maison non importé ou différent.');
  for (const kind of ['temp-voice', 'youtube-subscriptions']) {
    const local = disk().read(kind + '.json', {});
    for (const id of Object.keys(kind === 'temp-voice' ? local : local.guilds || {})) {
      if (!remote.has(id, kind)) throw new Error('Import manquant pour ' + kind);
    }
  }
  if (watch) {
    let failed = 0;
    setInterval(() => refresh().then(() => { failed = 0; }, error => {
      failed += 1;
      const logger = require('../../utils/logger');
      if (failed === 1) logger.warn('Shared storage refresh delayed', { error: error.message });
      if (failed === 4) logger.error('Shared storage unreachable', { error: error.message });
    }), 15000).unref();
  }
}

/** Removes everything stored about one server, here and in the shared storage. */
async function erase(id) {
  if (!/^[0-9]{5,25}$/.test(id)) throw new Error('Serveur invalide.');
  if (id === config.guildId) throw new Error('Les données du serveur principal ne se suppriment pas ici.');
  if (remote) await remote.erase(id);
  // Local files too: the copy from before the import may still be there.
  const local = disk();
  for (const kind of ['guild-setups', 'guild-profiles', 'guild-templates', 'maintenance']) local.write(kind + '/' + id + '.json', null);
  for (const kind of ['welcome-banners', 'logos']) {
    for (const file of local.list(kind)) if (file.startsWith(id + '.')) local.write(kind + '/' + file, null);
  }
  const voices = local.read('temp-voice.json', null);
  if (voices?.[id]) {
    delete voices[id];
    local.write('temp-voice.json', voices);
  }
  const youtube = local.read('youtube-subscriptions.json', null);
  if (youtube?.guilds?.[id]) {
    delete youtube.guilds[id];
    local.write('youtube-subscriptions.json', youtube);
  }
  clearCaches();
}

const flush = async guild => remote?.flush(guild);
const log = async (id, who, op) => {
  if (remote) return remote.log(id, who, op);
  require('../../utils/logger').info('Action', { guildId: id, who, op });
};
module.exports = { get, put, ids, grouped, saveGrouped, saveImage, image, removeImage, holds, social,
  start, refresh, flush, log, erase, homeSettings, as: (who, task) => actor.run(who, task) };
