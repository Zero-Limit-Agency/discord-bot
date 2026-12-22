const { ChannelType, OverwriteType, PermissionsBitField } = require('discord.js');
const logger = require('../utils/logger');
const { loadTemplate, prepareTemplate, readTemplateSource } = require('./discordTemplateService');
const { buildDiscordPayloadsFromLoaded } = require('./discordPayloadBuilder');
const { buildExecutionPlanFromPayloadResult } = require('./discordServerOrchestrator');
const { readGuildSetup, resolveTemplateBindings, updateGuildSetup } = require('./guildSetupStore');
const { deleteGuildTemplate, readGuildTemplate, saveGuildTemplate } = require('./guildTemplateStore');
const { seedGuildProfileFromTemplate } = require('./guildProfileStore');
const { collectSetupFeatures } = require('./serverFeatures');
const { syncFeaturePanels } = require('./featurePanels');
const { refreshGuildCounters } = require('./counterService');

/*
 * Modifies a server the bot already built, without starting over.
 *
 *   target template -> plan -> compare every planned role, category and
 *   channel with what exists (found through the setup record's template
 *   refs) -> preview -> apply only the differences -> save the record.
 *
 * Nothing is deleted unless the caller asks for it: objects that are no
 * longer in the template are listed. Objects the bot did not create
 * (tickets, temporary voice channels, manual channels) are never touched,
 * and their permission overwrites are kept.
 */

const ACTIONS = { role: 'create_role', category: 'create_category', channel: 'create_channel' };
const BUCKETS = { role: 'roles', category: 'categories', channel: 'channels' };
const COMMUNITY_ONLY = new Set([ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildStageVoice]);
const VOICE_LIKE = new Set([ChannelType.GuildVoice, ChannelType.GuildStageVoice]);

const asBigInt = (value) => {
  try {
    return BigInt(value?.bitfield ?? value ?? 0);
  } catch (error) {
    return 0n;
  }
};

const parseColor = (value) => {
  if (typeof value === 'number') return value;
  const match = /^#?([0-9a-f]{6})$/i.exec(String(value || '').trim());
  return match ? Number.parseInt(match[1], 16) : 0;
};

const liveRoleColor = (role) => Number(role?.colors?.primaryColor ?? role?.color ?? 0);
const isCommunity = (guild) => Array.isArray(guild?.features) && guild.features.includes('COMMUNITY');
const fallbackType = (type) => (type === ChannelType.GuildStageVoice ? ChannelType.GuildVoice : ChannelType.GuildText);
const textName = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, '-');

const effectiveType = (guild, type) => (COMMUNITY_ONLY.has(type) && !isCommunity(guild) ? fallbackType(type) : type);

const sameName = (live, desired, type) => (
  VOICE_LIKE.has(type) || type === ChannelType.GuildCategory
    ? live.name === desired
    : textName(live.name) === textName(desired)
);

const getSteps = (planResult) => (planResult?.plan?.phases || []).flatMap((phase) => phase.steps || []);

/**
 * Builds the execution plan of the target template (file, or a template
 * object such as an AI edit). Nothing touches Discord.
 */
const buildTargetPlan = ({ templateSlug = null, template = null, style = null, theme = null, liveFeatures = true }) => {
  const loaded = template
    ? prepareTemplate(template, { slug: templateSlug || 'modification', source: 'memory', style, theme, liveFeatures })
    : loadTemplate(templateSlug, { style, theme, liveFeatures });

  if (!loaded.ok) {
    return { ok: false, stage: 'template', errors: loaded.errors || [loaded.message], warnings: loaded.warnings || [] };
  }

  const payloads = buildDiscordPayloadsFromLoaded(loaded);

  if (!payloads.ok) {
    return { ok: false, stage: 'template', errors: payloads.errors || [payloads.message], warnings: payloads.warnings || [] };
  }

  const planResult = buildExecutionPlanFromPayloadResult(payloads);

  if (!planResult.ok || planResult.plan.status !== 'ready') {
    return {
      ok: false,
      stage: 'plan',
      errors: planResult.plan?.blockingErrors?.length ? planResult.plan.blockingErrors : (planResult.errors || ['Le plan n\'a pas pu être construit.']),
      warnings: planResult.plan?.warnings || [],
    };
  }

  return { ok: true, planResult, warnings: planResult.plan.warnings || [] };
};

/**
 * Where the next modification starts from: the server's own edited
 * template when there is one, otherwise the template file it was built from.
 */
const readCurrentSource = (guildId, setup = readGuildSetup(guildId)) => {
  if (setup?.customTemplate) {
    const custom = readGuildTemplate(guildId);

    if (custom) {
      return { template: custom, custom: true };
    }
  }

  const template = setup?.templateSlug ? readTemplateSource(setup.templateSlug) : null;
  return template ? { template, custom: false } : null;
};

const createContext = (guild, setup, refs) => {
  const everyoneId = guild.roles.everyone?.id || guild.id;
  const created = refs || {
    roles: { ...(setup?.created?.roles || {}) },
    categories: { ...(setup?.created?.categories || {}) },
    channels: { ...(setup?.created?.channels || {}) },
  };
  const liveOf = (kind, ref) => {
    const id = created[BUCKETS[kind]]?.[ref];
    const cache = kind === 'role' ? guild.roles.cache : guild.channels.cache;
    return id ? cache.get(id) || null : null;
  };
  const roleIdOf = (ref) => (ref === '@everyone' ? everyoneId : liveOf('role', ref)?.id || null);
  const managedRoleIds = () => new Set([everyoneId, ...Object.values(created.roles)]);

  return { created, everyoneId, liveOf, roleIdOf, managedRoleIds };
};

const describeOverwrites = (payloadOverwrites, roleIdOf) => (payloadOverwrites || []).map((overwrite) => ({
  roleRef: overwrite.roleRef,
  id: roleIdOf(overwrite.roleRef),
  allow: asBigInt(overwrite.allow),
  deny: asBigInt(overwrite.deny),
}));

const overwritesDiffer = (live, desired, managedRoleIds) => {
  if (desired.some((overwrite) => !overwrite.id)) {
    return true;
  }

  const liveManaged = new Map([...(live.permissionOverwrites?.cache?.values?.() || [])]
    .filter((overwrite) => managedRoleIds.has(overwrite.id))
    .map((overwrite) => [overwrite.id, overwrite]));

  if (liveManaged.size !== desired.length) {
    return true;
  }

  return desired.some((overwrite) => {
    const current = liveManaged.get(overwrite.id);
    return !current || asBigInt(current.allow) !== overwrite.allow || asBigInt(current.deny) !== overwrite.deny;
  });
};

const diffRole = (live, payload) => {
  const fields = [];
  if (live.name !== payload.name) fields.push('nom');
  if (liveRoleColor(live) !== parseColor(payload.color)) fields.push('couleur');
  if (Boolean(live.hoist) !== Boolean(payload.hoist)) fields.push('affiché à part');
  if (Boolean(live.mentionable) !== Boolean(payload.mentionable)) fields.push('mentionnable');
  if (asBigInt(live.permissions) !== asBigInt(payload.permissions)) fields.push('permissions');
  return fields;
};

const diffChannel = (guild, live, step, context, autoNamed) => {
  const { payload } = step;
  const kind = step.action === ACTIONS.category ? 'category' : 'channel';
  const type = kind === 'category' ? ChannelType.GuildCategory : effectiveType(guild, payload.type);
  const fields = [];

  if (live.type !== type) {
    return { fields, typeMismatch: true };
  }

  if (!autoNamed && !sameName(live, payload.name, type)) fields.push('nom');

  if (kind === 'channel') {
    if (!VOICE_LIKE.has(type) && (live.topic || '') !== (payload.topic || '')) fields.push('sujet');
    if (VOICE_LIKE.has(type) && (live.userLimit || 0) !== (payload.userLimit || 0)) fields.push('limite');
    const parentId = payload.parent ? context.liveOf('category', payload.parent)?.id || 'new' : null;
    if ((live.parentId || null) !== parentId) fields.push('catégorie');
  }

  if (overwritesDiffer(live, describeOverwrites(payload.permissionOverwrites, context.roleIdOf), context.managedRoleIds())) {
    fields.push('permissions');
  }

  return { fields, typeMismatch: false };
};

/**
 * Compares the target plan with the server. Read-only.
 */
const planServerUpdate = ({ guild, setup, planResult, baseline }) => {
  const prior = new Map(getSteps(baseline).map(step => [step.action + ':' + step.templateRef, step.payload]));
  function intentional(step, fields) {
    if (!baseline) return fields;
    const previous = prior.get(step.action + ':' + step.templateRef);
    if (!previous) return [];
    const keys = {
      nom: 'name', sujet: 'topic', limite: 'userLimit', catégorie: 'parent', couleur: 'color',
      'affiché à part': 'hoist', mentionnable: 'mentionable',
      permissions: step.action === ACTIONS.role ? 'permissions' : 'permissionOverwrites',
    };
    return fields.filter(field => !require('node:util').isDeepStrictEqual(previous[keys[field]], step.payload[keys[field]]));
  }
  const context = createContext(guild, setup);
  const steps = getSteps(planResult);
  const template = planResult.template || {};
  const statusRef = template.bindings?.statusChannelId || null;
  const changes = { create: [], recreate: [], update: [], remove: [], skipped: [], unchanged: 0 };
  const targetRefs = { roles: new Set(), categories: new Set(), channels: new Set() };
  const botTop = guild.members?.me?.roles?.highest?.position;

  steps.forEach((step) => {
    const kind = Object.keys(ACTIONS).find((key) => ACTIONS[key] === step.action);

    if (!kind) {
      return;
    }

    const ref = step.templateRef;
    targetRefs[BUCKETS[kind]].add(ref);
    const live = context.liveOf(kind, ref);
    const entry = { kind, ref, name: step.payload?.name || ref, step };

    if (!live) {
      (context.created[BUCKETS[kind]][ref] ? changes.recreate : changes.create).push(entry);
      return;
    }

    if (kind === 'role') {
      const fields = intentional(step, diffRole(live, step.payload));

      if (!fields.length) {
        changes.unchanged += 1;
      } else if (live.managed || live.editable === false || (Number.isFinite(botTop) && live.position >= botTop)) {
        changes.skipped.push({ ...entry, reason: 'rôle au-dessus de celui du bot' });
      } else {
        changes.update.push({ ...entry, id: live.id, from: live.name, fields });
      }

      return;
    }

    const autoNamed = Boolean(step.payload?.counter) || ref === statusRef;
    const diff = diffChannel(guild, live, step, context, autoNamed);
    const { typeMismatch } = diff;
    const fields = intentional(step, diff.fields);

    if (typeMismatch) {
      changes.skipped.push({ ...entry, reason: 'le type de salon a changé : supprime-le pour qu\'il soit recréé' });
    } else if (!fields.length) {
      changes.unchanged += 1;
    } else {
      changes.update.push({ ...entry, id: live.id, from: live.name, fields });
    }
  });

  Object.entries(BUCKETS).forEach(([kind, bucket]) => {
    Object.keys(context.created[bucket]).forEach((ref) => {
      const live = context.liveOf(kind, ref);

      if (!targetRefs[bucket].has(ref) && live) {
        changes.remove.push({ kind, ref, id: live.id, name: live.name });
      }
    });
  });

  const total = changes.create.length + changes.recreate.length + changes.update.length;
  return { ...changes, total, hasChanges: total > 0 || changes.remove.length > 0 };
};

const resolveOverwrites = (payloadOverwrites, context) => (payloadOverwrites || [])
  .map((overwrite) => ({
    id: context.roleIdOf(overwrite.roleRef),
    type: OverwriteType.Role,
    allow: new PermissionsBitField(asBigInt(overwrite.allow)),
    deny: new PermissionsBitField(asBigInt(overwrite.deny)),
  }))
  .filter((overwrite) => overwrite.id);

// Keeps what the template does not manage (members, roles made by hand).
const mergeOverwrites = (live, payloadOverwrites, context) => {
  const managed = new Set(resolveOverwrites(payloadOverwrites, context).map(o => o.id));
  const kept = [...(live.permissionOverwrites?.cache?.values?.() || [])]
    .filter((overwrite) => !managed.has(overwrite.id))
    .map((overwrite) => ({ id: overwrite.id, type: overwrite.type, allow: overwrite.allow, deny: overwrite.deny }));
  return [...kept, ...resolveOverwrites(payloadOverwrites, context)];
};

// Places a new channel right after the template channel that precedes it.
const placeAfterPrevious = async (guild, channel, step, steps, context, warnings) => {
  if (typeof channel?.setPosition !== 'function') {
    return;
  }

  const index = steps.indexOf(step);
  const sameKind = (other) => other.action === step.action
    && (step.action === ACTIONS.category || other.payload?.parent === step.payload?.parent);
  const previous = steps.slice(0, index).reverse()
    .filter(sameKind)
    .map((other) => context.liveOf(step.action === ACTIONS.category ? 'category' : 'channel', other.templateRef))
    .find((live) => live && live.id !== channel.id && VOICE_LIKE.has(live.type) === VOICE_LIKE.has(channel.type));

  if (previous && Number.isFinite(previous.position)) {
    await channel.setPosition(previous.position + 1).catch((error) => {
      warnings.push(`« ${channel.name} » n'a pas pu être placé : ${error.message}`);
    });
  }
};

/**
 * Applies a planned update. Returns the counts, the errors and the record.
 */
// A legacy record has no provenance. Keep it until an explicit edit removes it.
const currentSourceWasReplaced = (setup, slug) => setup.customTemplate && slug && slug !== setup.templateSlug;

const mergeFeatures = (saved = {}, proposed = {}) => {
  const merged = { ...saved };
  for (const [key, items] of Object.entries(proposed)) {
    const current = saved[key] || [];
    merged[key] = [...current, ...items.filter(item => !current.some(old => old.channelId === item.channelId))];
  }
  return merged;
};

const applyServerUpdate = async ({
  confirmed = false,
  guild,
  setup,
  planResult,
  update,
  removeOrphans = false,
  userId = null,
  templateSlug = null,
  customSource = null,
  themeChanged = false,
  onProgress = null,
}) => {
  const context = createContext(guild, setup);
  const maintenance = require('./maintenanceService');
  await require('./store').refresh();
  if (!require('node:util').isDeepStrictEqual(readGuildSetup(guild.id), setup)) {
    throw new Error('Configuration modifiée depuis l’aperçu. Recommence la prévisualisation.');
  }
  const active = maintenance.readMaintenanceState(guild.id);
  if (!confirmed && (setup.adopted || active)) {
    throw new Error('Confirmation explicite requise.');
  }
  const steps = getSteps(planResult);
  const errors = [];
  const warnings = [];
  const counts = { created: 0, updated: 0, removed: 0 };
  const toCreate = new Map([...update.create, ...update.recreate].map((entry) => [`${entry.kind}:${entry.ref}`, entry]));
  const toUpdate = new Map(update.update.map((entry) => [`${entry.kind}:${entry.ref}`, entry]));
  const total = toCreate.size + toUpdate.size + (removeOrphans ? update.remove.length : 0);
  let done = 0;

  const progress = async (label) => {
    done += 1;
    if (typeof onProgress === 'function') {
      await onProgress({ stage: 'update', done, total, label });
    }
  };

  const reason = (ref) => `Modification du serveur : ${ref}`;

  for (const kind of ['role', 'category', 'channel']) {
    for (const step of steps.filter((entry) => entry.action === ACTIONS[kind])) {
      const key = `${kind}:${step.templateRef}`;
      const { payload } = step;

      try {
        if (toCreate.has(key)) {
          let createdObject;

          if (kind === 'role') {
            createdObject = await guild.roles.create({
              name: payload.name,
              colors: payload.color ? { primaryColor: payload.color } : undefined,
              hoist: payload.hoist,
              mentionable: payload.mentionable,
              permissions: new PermissionsBitField(asBigInt(payload.permissions)),
              reason: reason(step.templateRef),
            });
          } else {
            const type = kind === 'category' ? ChannelType.GuildCategory : effectiveType(guild, payload.type);
            const isVoice = VOICE_LIKE.has(type);
            createdObject = await require('./maintenanceService').createTemplateChannel(guild, {
              name: payload.counter ? String(payload.name).replace(/\{count\}/g, '0') : payload.name,
              type,
              topic: kind === 'channel' && !isVoice ? payload.topic : undefined,
              userLimit: isVoice ? payload.userLimit : undefined,
              parent: kind === 'channel' && payload.parent ? context.liveOf('category', payload.parent)?.id : undefined,
              permissionOverwrites: resolveOverwrites(payload.permissionOverwrites, context),
              reason: reason(step.templateRef),
            });
          }

          context.created[BUCKETS[kind]][step.templateRef] = createdObject.id;

          if (kind !== 'role') {
            await placeAfterPrevious(guild, createdObject, step, steps, context, warnings);
          }

          counts.created += 1;
          await progress(`Création : ${payload.name}`);
        } else if (toUpdate.has(key)) {
          const entry = toUpdate.get(key);
          const live = context.liveOf(kind, step.templateRef);

          if (kind === 'role') {
            const patch = { reason: reason(step.templateRef) };
            if (entry.fields.includes('nom')) patch.name = payload.name;
            if (entry.fields.includes('couleur')) patch.colors = { primaryColor: parseColor(payload.color) };
            if (entry.fields.includes('affiché à part')) patch.hoist = Boolean(payload.hoist);
            if (entry.fields.includes('mentionnable')) patch.mentionable = Boolean(payload.mentionable);
            if (entry.fields.includes('permissions')) patch.permissions = new PermissionsBitField(asBigInt(payload.permissions));
            await live.edit(patch);
          } else {
            // One edit per channel: Discord limits renames per channel.
            const changes = { reason: reason(step.templateRef) };
            if (entry.fields.includes('nom')) changes.name = payload.name;
            if (entry.fields.includes('sujet')) changes.topic = payload.topic || null;
            if (entry.fields.includes('limite')) changes.userLimit = payload.userLimit || 0;
            if (entry.fields.includes('catégorie')) {
              changes.parent = payload.parent ? context.liveOf('category', payload.parent)?.id || null : null;
              changes.lockPermissions = false;
            }
            if (entry.fields.includes('permissions')) {
              if (maintenance.readMaintenanceState(guild.id)) throw new Error('Permissions protégées pendant la maintenance.');
              changes.permissionOverwrites = mergeOverwrites(live, payload.permissionOverwrites, context);
            }
            await live.edit(changes);
          }

          counts.updated += 1;
          await progress(`Modification : ${payload.name}`);
        }
      } catch (error) {
        errors.push(`${payload?.name || step.templateRef} : ${error.message}`);
      }
    }
  }

  const removedRefs = [];

  if (removeOrphans) {
    const order = { channel: 0, category: 1, role: 2 };
    const orphans = [...update.remove].sort((left, right) => order[left.kind] - order[right.kind]);

    for (const orphan of orphans) {
      const live = context.liveOf(orphan.kind, orphan.ref);

      try {
        if (live) {
          await live.delete(`Modification du serveur : ${orphan.ref} n'est plus dans le modèle`);
        }

        removedRefs.push(orphan);
        counts.removed += 1;
        await progress(`Suppression : ${orphan.name}`);
      } catch (error) {
        errors.push(`${orphan.name} (suppression) : ${error.message}`);
      }
    }
  }

  removedRefs.forEach((orphan) => {
    delete context.created[BUCKETS[orphan.kind]][orphan.ref];
  });

  if (active && counts.created) await maintenance.hideNewChannels(guild, { backupOnly: true });

  const template = planResult.template;
  const record = updateGuildSetup(guild.id, (current) => ({
    ...current,
    templateSlug: templateSlug || current.templateSlug,
    templateName: template.name || current.templateName,
    style: template.style || current.style || null,
    theme: template.theme || current.theme || null,
    customTemplate: Boolean(customSource || (current.customTemplate && !currentSourceWasReplaced(current, templateSlug))),
    created: context.created,
    bindings: { ...resolveTemplateBindings(template, context.created), ...current.bindings },
    features: mergeFeatures(current.features, collectSetupFeatures(template, context.created)),
    updatedAt: new Date().toISOString(),
    updatedBy: userId,
  }));

  if (record && customSource) {
    saveGuildTemplate(guild.id, customSource);
  } else if (record && currentSourceWasReplaced(setup, templateSlug)) {
    deleteGuildTemplate(guild.id);
  }

  if (record) {
    await require('./store').flush(guild.id);
    seedGuildProfileFromTemplate(guild.id, template, userId, { overwriteColor: themeChanged });

    if (record.liveFeatures !== false) {
      const panels = await syncFeaturePanels(guild, record.features).catch((error) => ({ warnings: [error.message] }));
      warnings.push(...(panels.warnings || []));
      await refreshGuildCounters(guild).catch((error) => warnings.push(`Compteurs : ${error.message}`));
    }
  } else {
    errors.push('Le registre du serveur n\'a pas pu être mis à jour.');
  }

  logger.info('Server update finished', {
    guildId: guild.id,
    template: templateSlug || setup?.templateSlug,
    created: counts.created,
    updated: counts.updated,
    removed: counts.removed,
    errors: errors.length,
  });

  return { ok: errors.length === 0, counts, errors, warnings, record };
};

/**
 * Everything /server modifier needs before asking for confirmation:
 * the target (template file, the server's own template, or an AI edit of
 * it), its plan, the bot permission check and the diff. Read-only.
 */
const prepareServerUpdate = async ({
  confirmed = false,
  guild,
  templateSlug = null,
  style = null,
  theme = null,
  request = null,
  edit = null,
}) => {
  const setup = readGuildSetup(guild?.id);

  if (!setup) {
    return { ok: false, stage: 'setup', errors: ['Aucun serveur construit par le bot ici : lance d\'abord `/server setup`.'] };
  }

  if (setup.adopted && (!confirmed || !templateSlug)) {
    return { ok: false, stage: 'template', errors: ['Serveur adopté. Sélectionne un modèle et confirmer:oui pour ajouter sa structure.'] };
  }
  const source = readCurrentSource(guild.id, setup);
  if (!setup.adopted && (!source || (setup.customTemplate && !source.custom))) {
    return { ok: false, stage: 'template', errors: ['Modèle initial indisponible. Configuration conservée.'] };
  }
  const baseline = source && buildTargetPlan({
    templateSlug: setup.templateSlug, template: source.template,
    style: setup.style, theme: setup.theme, liveFeatures: setup.liveFeatures !== false,
  });
  if (baseline && !baseline.ok) return baseline;
  const slug = templateSlug || setup.templateSlug;
  let template = null;
  let customSource = null;
  let notes = [];

  if (request) {
    const current = templateSlug ? { template: readTemplateSource(templateSlug) } : readCurrentSource(guild.id, setup);

    if (!current?.template) {
      return { ok: false, stage: 'template', errors: ['Le modèle de départ de ce serveur est introuvable.'] };
    }

    // Required here to keep the module light for callers without AI.
    const editor = edit || require('./templateEditService').editTemplateWithAi;
    const edited = await editor({
      sourceTemplate: current.template,
      request,
      language: require('../i18n').resolveGuildLanguage(guild),
    });

    if (!edited.ok) {
      return { ok: false, stage: 'ai', errors: edited.errors };
    }

    template = edited.template;
    customSource = edited.template;
    notes = edited.notes || [];
  } else if (!templateSlug) {
    const current = readCurrentSource(guild.id, setup);

    if (current?.custom) {
      template = current.template;
      customSource = current.template;
    }
  }

  const target = buildTargetPlan({
    templateSlug: slug,
    template,
    style: style || setup.style || null,
    theme: theme || setup.theme || null,
    // A server delivered as structure only stays structure only.
    liveFeatures: setup.liveFeatures !== false,
  });

  if (!target.ok) {
    return target;
  }

  const { findMissingBotPermissions } = require('./serverSetupService');
  const botMember = guild.members?.me || await guild.members?.fetchMe?.().catch(() => null);
  const missing = findMissingBotPermissions(botMember, target.planResult);

  if (missing.length) {
    return { ok: false, stage: 'bot-permissions', errors: [`Il manque des permissions au bot : ${missing.join(', ')}.`] };
  }

  return {
    ok: true,
    setup,
    planResult: target.planResult,
    update: planServerUpdate({ guild, setup, planResult: target.planResult, baseline: baseline?.planResult }),
    notes,
    customSource,
    templateSlug: slug,
    themeChanged: Boolean(theme) && theme !== setup.theme,
    warnings: target.warnings,
    request,
  };
};

module.exports = {
  mergeFeatures,
  applyServerUpdate,
  buildTargetPlan,
  planServerUpdate,
  prepareServerUpdate,
  readCurrentSource,
};
