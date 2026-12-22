const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { parseArgs } = require('node:util');
const config = require('../src/config');
const files = require('../src/services/store/files');
const supabase = require('../src/services/store/supabase');
const { homeSettings } = require('../src/services/store');

function inventory(folder, homeId = '') {
  if (!folder || !fs.statSync(folder).isDirectory()) throw new Error('Dossier --from requis.');
  const source = files(folder);
  const items = [];
  function add(id, domain, value) {
    if (!/^[0-9]{5,25}$/.test(id) || !value || typeof value !== 'object'
      || (value.guildId && value.guildId !== id) || (domain === 'maintenance' && !Array.isArray(value.channels))
      || (domain === 'youtube-subscriptions') !== Array.isArray(value)) {
      throw new Error('Données invalides ou serveur incohérent dans ' + domain);
    }
    if (items.some(row => row.id === id && row.domain === domain)) throw new Error('Doublon dans ' + domain);
    items.push({ id, domain, value });
  }
  for (const kind of ['guild-setups','guild-profiles','guild-templates','maintenance']) {
    for (const file of source.list(kind).filter(f => f.endsWith('.json'))) {
      add(file.slice(0,-5), kind, source.read(kind + '/' + file));
    }
  }
  for (const kind of ['temp-voice','youtube-subscriptions']) {
    const data = source.read(kind + '.json', null);
    if (!data) continue;
    const groups = kind === 'temp-voice' ? data : data.guilds;
    for (const [id, value] of Object.entries(groups)) add(id, kind, value);
  }
  for (const kind of ['welcome-banners', 'logos']) {
    for (const file of source.list(kind)) {
      if (!/^[0-9]+\.(jpg|jpeg|png|gif|webp)$/.test(file)) throw new Error('Image non reconnue.');
      const bytes = fs.readFileSync(source.image(kind, file));
      if (bytes.length > 8388608) throw new Error('Image trop grande.');
      add(file.split('.')[0], kind, { file, bytes });
    }
  }
  const posts = source.read('social-posts.json', null);
  if (posts && !homeId) throw new Error('GUILD_ID requis pour les réseaux historiques.');
  if (homeId) add(homeId, 'home', homeSettings());
  if (posts) add(homeId, 'social-posts', posts);
  return items;
}

async function transfer(items, target, apply = false) {
  if (apply && !target) throw new Error('Accès Supabase requis.');
  await target?.refresh();
  const plan = items.map(({ id, domain, value }) => {
    const otherHome = domain === 'home' && target?.ids('home').some(other => other !== id);
    const action = !target ? 'local' : otherHome ? 'conflit' : !target.has(id, domain) ? 'ajout'
      : isDeepStrictEqual(target.get(id, domain), value) ? 'identique' : 'conflit';
    return { id, domain, action };
  });
  const conflicts = new Set(plan.filter(row => row.action === 'conflit').map(row => row.id));
  for (const row of plan) {
    if (row.action === 'ajout' && conflicts.has(row.id)) row.action = 'suspendu';
    console.log(row.id, row.domain, row.action);
  }
  if (apply) {
    for (const [i, row] of plan.entries()) {
      if (row.action !== 'ajout') continue;
      target.put(row.id, row.domain, items[i].value, 'import', true);
      await target.flush();
    }
  }
  return plan;
}

if (require.main === module) {
  const { values } = parseArgs({ options: { from: { type: 'string' }, apply: { type: 'boolean' } } });
  const { SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
  const target = url || key ? supabase(url, key) : null;
  console.log(values.apply ? 'Import sans remplacement' : 'Simulation sans écriture');
  transfer(inventory(values.from && path.resolve(values.from), config.guildId), target, values.apply)
    .then(plan => { if (plan.some(row => row.action === 'conflit')) process.exitCode = 2; })
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { inventory, transfer };
