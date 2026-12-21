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

function saveBanner(id, file, bytes) {
  if (!valid(id) || !file.startsWith(id + '.') || !/^[0-9]+\.(jpg|jpeg|webp|gif|png)$/.test(file)) throw new Error('Nom invalide.');
  if (remote) return put(id, 'welcome-banners', { file, bytes });
  disk().write('welcome-banners/' + file, bytes);
}

function banner(id, file) {
  if (!valid(id) || !file?.startsWith(id + '.') || !/^[0-9]+\.(jpg|jpeg|webp|gif|png)$/.test(file)) return null;
  if (!remote) return disk().banner(file);
  const stored = get(id, 'welcome-banners');
  return stored?.file === file ? stored.bytes : null;
}

function removeBanner(id) {
  if (!valid(id)) throw new Error('Serveur invalide.');
  if (remote) return put(id, 'welcome-banners', null);
  for (const file of disk().list('welcome-banners')) {
    if (banner(id, file)) disk().write('welcome-banners/' + file, null);
  }
}

function social(data) {
  if (!config.guildId) return { postedIds: [] };
  if (data) return remote ? put(config.guildId, 'social-posts', data) : disk().write('social-posts.json', data);
  return (remote ? get(config.guildId, 'social-posts') : disk().read('social-posts.json')) || { postedIds: [] };
}

async function refresh() {
  if (!remote || !await remote.refresh()) return;
  require('../guildSetupStore').clearGuildSetupCache();
  require('../guildProfileStore').clearGuildProfileCache();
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
  remote = supabase(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  await refresh();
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
  if (watch) setInterval(() => refresh().catch(error =>
    require('../../utils/logger').error('Synchronisation suspendue', { error: error.message })), 15000).unref();
}

const flush = async () => remote?.flush();
const log = async (id, who, op) => {
  if (remote) return remote.log(id, who, op);
  require('../../utils/logger').info('Action', { guildId: id, who, op });
};
module.exports = { get, put, ids, grouped, saveGrouped, saveBanner, banner, removeBanner, social,
  start, refresh, flush, log, homeSettings, as: (who, task) => actor.run(who, task) };
