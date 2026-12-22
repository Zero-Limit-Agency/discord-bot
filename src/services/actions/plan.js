const { createHash } = require('node:crypto');
const { ChannelType, EmbedBuilder, PermissionsBitField } = require('discord.js');
const config = require('../../config');
const store = require('../store');
const { EXPIRING_LINK_ERROR, isExpiringLink } = require('../guildImageStore');
const maintenance = require('../maintenanceService');
const { state } = require('./state');
const bindings = require('../featureBindingService');
const { isSelfAssignable } = require('../rolePanelService');
const { syncFeaturePanels } = require('../featurePanels');
const { prepareServerSetup, runServerSetup } = require('../serverSetupService');
const { prepareServerUpdate, applyServerUpdate } = require('../serverUpdateService');

const json = data => JSON.stringify(data, (_, v) => typeof v === 'bigint' ? String(v) : v, 2);
const digest = data => createHash('sha256').update(json(data)).digest('hex');
function check(condition, message) {
  if (!condition) throw new Error(message);
}
function pick(input, keys) {
  check(input && typeof input === 'object' && !Array.isArray(input), 'Objet JSON requis.');
  check(Object.keys(input).every(k => keys.split(' ').includes(k)), 'Champ inconnu dans le plan.');
  return { ...input };
}
function required(cache, id) {
  const item = cache.get(id);
  check(item, 'Référence absente de ce serveur — ' + id);
  return item;
}

function feature(guild, data) {
  const { name, channelId, ...options } = data;
  check(!Object.hasOwn(options, 'startNumber'), 'Le compteur existant est protégé.');
  const channel = required(guild.channels.cache, channelId);
  const role = id => required(guild.roles.cache, id);
  if (options.roleId) role(options.roleId);
  if (options.categoryId) required(guild.channels.cache, options.categoryId);
  if (options.transcriptsChannelId) required(guild.channels.cache, options.transcriptsChannelId);
  if (name === 'reglement') check(isSelfAssignable(role(options.roleId)) && options.messageId, 'Rôle ou message invalide.');
  if (name === 'reactions') check(Array.isArray(options.emojis) && options.emojis.length <= 10, 'Liste de réactions invalide.');
  if (name === 'publier') check(channel.type === ChannelType.GuildAnnouncement, 'Salon d’annonces requis.');
  if (name === 'tickets') {
    for (const id of options.staffRoleIds || []) check(role(id).id !== guild.id, 'Rôle public interdit.');
    if (options.transcriptsChannelId) check(require('../../utils/privateChannel')(guild, guild.channels.cache.get(options.transcriptsChannelId)), 'Archives publiques.');
  }
  if (name === 'logs') check(require('../../utils/privateChannel')(guild, channel), 'Salon de logs public.');
  const args = [guild, 'cli'];
  const settings = { channelId, ...options };
  const handlers = {
    bienvenue: () => bindings.setBindings(...args, { welcomeChannelId: channelId }),
    logs: () => bindings.setBindings(...args, { logsChannelId: channelId, ...(options.everything == null ? {} : { logEverything: options.everything }) }),
    reglement: () => bindings.setBindings(...args, { memberRoleId: options.roleId, rulesChannelId: channelId,
      rulesReaction: { channelId, messageId: options.messageId, emoji: options.emoji || '✅' } }),
    publier: () => bindings.setAutoPublish(...args, channelId, true),
    reactions: () => bindings.setAutoReactions(...args, channelId, options.emojis),
    compteur: () => bindings.setCounter(...args, { kind: 'members', format: 'Membres : {count}', ...settings }),
    vocal: () => bindings.setTempVoiceHub(...args, { nameFormat: 'Salon de {user}', ...settings }),
    planning: () => bindings.setPlanning(...args, { ...require('../guildSetupStore').getGuildBinding(guild.id, 'planning'), ...settings }),
    tickets: async () => {
      const current = bindings.setTicketPanel(...args, settings);
      check(current, 'Échec de configuration des tickets.');
      if (options.staffRoleIds) bindings.setBindings(...args, {
        staffRoleIds: [...new Set([...(current.bindings.staffRoleIds || []), ...options.staffRoleIds])],
      });
      await store.flush(guild.id);
      const panels = await syncFeaturePanels(guild, current.features);
      check(!panels.warnings.length, panels.warnings.join(' '));
      return current;
    },
  };
  check(Object.hasOwn(handlers, name), 'Fonction inconnue.');
  return handlers[name];
}

async function prepare(guild, action, snapshot) {
  const { op, id, data = {} } = action;
  const channel = key => required(guild.channels.cache, key);
  const role = key => required(guild.roles.cache, key);
  const item = (run, before = null, after = data) => ({ op, id, before, after, run });
  if (op === 'feature') return item(feature(guild, data), snapshot.setup);
  if (op === 'profile') {
    const patch = pick(data, 'branding welcome language site');
    if (patch.branding) pick(patch.branding, 'name color logoUrl footer');
    for (const link of [patch.branding?.logoUrl, patch.welcome?.bannerUrl]) check(!isExpiringLink(link), EXPIRING_LINK_ERROR);
    if (patch.welcome) pick(patch.welcome, 'title message bannerUrl style enabled');
    if (patch.site) pick(patch.site, 'url');
    return item(() => require('../guildProfileStore').updateGuildProfile(guild.id, draft => {
      for (const [k,v] of Object.entries(patch)) draft[k] = typeof v === 'object' ? { ...draft[k], ...v } : v;
      if (patch.branding?.logoUrl) delete draft.branding.logoFile;
      if (patch.welcome?.bannerUrl) delete draft.welcome.bannerFile;
      return draft;
    }, 'cli'), snapshot.profile);
  }
  if (op === 'setup' || op === 'modify') {
    const setup = op === 'setup';
    check(!snapshot.maintenance && (!setup || !snapshot.setup), 'Configuration ou maintenance existante protégée.');
    const args = { ...pick(data, 'templateSlug theme style liveFeatures confirmed'), guild };
    const plan = setup ? await prepareServerSetup(args) : await prepareServerUpdate(args);
    check(plan.ok, plan.errors?.join(' ') || 'Préparation impossible.');
    return item(() => setup ? runServerSetup({ guild, prepared: plan, userId: 'cli' })
      : applyServerUpdate({ ...plan, guild, confirmed: args.confirmed === true, userId: 'cli' }),
    snapshot.setup, { template: plan.planResult.template, changes: plan.update, summary: plan.summary });
  }
  if (op === 'maintenance.on' || op === 'maintenance.off') {
    const enable = op.endsWith('.on');
    check(enable !== Boolean(snapshot.maintenance), 'État de maintenance incompatible.');
    return item(() => enable ? maintenance.enableMaintenance(guild, { message: data.message, userTag: 'cli' })
      : maintenance.disableMaintenance(guild, { restore: data.restore !== false, userTag: 'cli' }), snapshot.maintenance,
    { ...data, channels: enable ? maintenance.planMaintenance(guild).toHide.map(c => c.id) : snapshot.maintenance.channels.map(c => c.id) });
  }
  if (/^(role|channel|category)\.(create|edit|delete)$/.test(op)) {
    const [kind, verb] = op.split('.');
    const isRole = kind === 'role';
    const manager = isRole ? guild.roles : guild.channels;
    const patch = pick(data, isRole ? 'name color hoist mentionable permissions' : 'name topic parent type nsfw userLimit bitrate rateLimitPerUser');
    if (patch.parent) check(channel(patch.parent).type === ChannelType.GuildCategory, 'Catégorie attendue.');
    if (patch.permissions != null) patch.permissions = new PermissionsBitField(patch.permissions).bitfield;
    if (verb === 'create') {
      check(patch.name && !manager.cache.some(entry => entry.name === patch.name), 'Nom vide ou déjà utilisé.');
      if (!isRole) patch.type = kind === 'category' ? ChannelType.GuildCategory : patch.type ?? ChannelType.GuildText;
      return item(() => manager.create(patch), null, patch);
    }
    const target = required(manager.cache, id);
    check(isRole ? target.editable && !target.managed && id !== guild.id :
      target.manageable && (kind === 'category') === (target.type === ChannelType.GuildCategory), 'Objet non modifiable.');
    check(verb !== 'delete' || (!config.protectedGuildIds.includes(guild.id) && id !== snapshot.maintenance?.maintenanceChannelId), 'Suppression protégée.');
    const before = (isRole ? snapshot.roles : snapshot.channels).find(x => x.id === id);
    return item(() => verb === 'delete' ? target.delete('Zero Limit CLI') : target.edit(patch), before, verb === 'delete' ? null : patch);
  }
  if (op === 'permissions') {
    const target = channel(id);
    const before = snapshot.channels.find(c => c.id === id).permissions;
    const after = new Map(before.map(o => [o.id, o]));
    check(Array.isArray(data), 'Matrice attendue.');
    for (const row of data) {
      role(row.id);
      const old = after.get(row.id);
      const allow = new PermissionsBitField(row.allow ?? old?.allow ?? []).bitfield;
      const deny = new PermissionsBitField(row.deny ?? old?.deny ?? []).bitfield;
      check(!(allow & deny), 'Permission contradictoire.');
      after.set(row.id, { id: row.id, type: 0, allow, deny });
    }
    return item(() => target.permissionOverwrites.set([...after.values()]), before, [...after.values()]);
  }
  if (op === 'embed.post' || op === 'embed.edit') {
    if (op === 'embed.edit') check(/^[0-9]+$/.test(action.messageId), 'Identifiant du message obligatoire.');
    const target = channel(id);
    const message = op === 'embed.edit' ? await target.messages.fetch(action.messageId) : null;
    if (message) check(message.author.id === guild.members.me.id, 'Message étranger au bot.');
    const payload = { embeds: [new EmbedBuilder(data).toJSON()], allowedMentions: { parse: [] } };
    return item(() => message ? message.edit(payload) : target.send(payload), message?.embeds.map(e => e.toJSON()), payload);
  }
  if (op === 'welcome') {
    for (const entry of data.welcomeChannels || []) channel(entry.channel);
    return item(() => guild.editWelcomeScreen(data), snapshot.community.welcome);
  }
  if (op === 'onboarding') {
    for (const key of data.defaultChannels || []) channel(key);
    for (const prompt of data.prompts || []) for (const option of prompt.options) {
      for (const key of option.roles || []) check(isSelfAssignable(role(key)), 'Rôle interdit.');
      for (const key of option.channels || []) channel(key);
    }
    return item(() => guild.editOnboarding(data), snapshot.community.onboarding);
  }
  if (op === 'automod.create' || op === 'automod.edit') {
    const rule = op.endsWith('edit') ? required(guild.autoModerationRules.cache, id) : null;
    return item(() => rule ? rule.edit(data) : guild.autoModerationRules.create(data), rule?.toJSON());
  }
  throw new Error('Action inconnue — ' + op);
}

async function run(guild, plan, options = {}) {
  check(plan.guildId === guild.id && plan.actions?.length && plan.actions.length <= 100, 'Plan vide, trop long ou mauvais serveur.');
  const snapshot = await state(guild);
  const steps = [];
  const matrices = new Set();
  for (const action of plan.actions) {
    if (/^(setup|modify|maintenance\.)/.test(action.op)) check(plan.actions.length === 1, 'Isoler cette action dans un plan.');
    if (action.op === 'permissions') {
      check(!matrices.has(action.id), 'Une seule matrice par salon.');
      matrices.add(action.id);
    }
    steps.push(await prepare(guild, action, snapshot));
  }
  const changes = steps.map(({ run, ...step }) => step);
  const deletions = steps.filter(s => s.op.endsWith('.delete')).map(s => s.id);
  if (steps[0].op === 'maintenance.off' && snapshot.maintenance.maintenanceChannelId) deletions.push(snapshot.maintenance.maintenanceChannelId);
  const revision = digest({ plan, changes, snapshot });
  const result = { guildId: guild.id, revision, changes, deletions, completed: [] };
  if (!options.apply) return result;
  check(config.discordTemplateExecutionEnabled, 'Exécution désactivée.');
  check(options.expect === revision, 'Simulation périmée ou manquante. Relancer la simulation.');
  check(!deletions.length || options.confirm === deletions.join(','), 'Confirmer toutes les suppressions dans l’ordre.');
  for (const step of steps) {
    try {
      await store.log(guild.id, 'cli', 'start.' + step.op);
      const outcome = await store.as('cli', step.run);
      await store.flush(guild.id);
      check(outcome && outcome.ok !== false && !outcome.errors?.length && outcome.setupSave?.ok !== false, 'Échec ou résultat partiel.');
      result.completed.push({ op: step.op, id: outcome.id || step.id, notes: outcome.notes || outcome.warnings });
      await store.log(guild.id, 'cli', 'done.' + step.op);
    } catch (error) {
      result.failure = { op: step.op, message: error.message };
      break;
    }
  }
  return result;
}
module.exports = { run, json };
