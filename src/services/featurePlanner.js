/*
 * Deterministic feature planner for generated templates (/build).
 *
 * An AI can describe channels and roles, but the bot's live features only
 * work when the template says which channel or role powers them. This pass
 * reads the structure and wires what a long-term server needs:
 *   - bindings: welcome, rules and logs channels, staff roles
 *   - a ticket panel in the support channel
 *   - a "create a voice channel" hub when the server has voice rooms
 *   - a role menu for notification / game roles
 *   - a private staff logs channel when there is a staff area
 * Everything the template already declares is kept. Nothing here calls a
 * provider or Discord; the result goes through the normal validation.
 */

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asArray = (value) => (Array.isArray(value) ? value : []);
const fold = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const refOf = (item) => item?.id || item?.key || null;
const textOf = (item) => fold(`${item?.id || ''} ${item?.key || ''} ${item?.name || ''}`);

const PATTERNS = {
  welcome: /(bienvenue|welcome|arrivee|arrivals?|accueil)/,
  rules: /(regle|reglement|rules|charte)/,
  logs: /(^|[\s-])(logs?|journal|audit|mod-?log)([\s-]|$)/,
  support: /(ticket|support|aide|help|sav|contact|assistance)/,
  roles: /(^|[\s-])(roles?|autoroles?|choix-?des-?roles|choisis)([\s-]|$)/,
  hub: /(creer|create|cree-ton|join-?to-?create|nouveau-?vocal|\+|➕)/,
  afk: /(afk|inactif)/,
  staffCategory: /(staff|moderation|admin|equipe|direction|gestion|management)/,
  staffRole: /(owner|fondat|founder|admin|modo|moderat|staff|gerant|manager|direction|support|helper|responsable)/,
  optInRole: /(notif|ping|alerte|alert|annonce|news|evenement|event|live|stream|giveaway|fps|moba|battle|royale|jeu|jeux|game|gaming|valorant|fortnite|minecraft|league|lol|cs2|apex|rocket|fifa|fc2|overwatch|gta|rp|🔔|🎮)/,
};

const STAFF_PERMISSIONS = ['manage_messages', 'manage_channels', 'manage_roles', 'kick_members', 'ban_members', 'moderate_members', 'manage_nicknames', 'administrator'];
const MAX_ROLE_MENU = 25;

const isText = (channel) => ['text', 'announcement', undefined, null, ''].includes(channel?.type);
const isVoice = (channel) => channel?.type === 'voice' || channel?.type === 'stage';
const hasFeature = (channels, key) => channels.some((channel) => isPlainObject(channel) && channel[key]);

const rolePermissions = (role) => asArray(role?.permissions).map((permission) => fold(permission));

const isStaffRole = (role) => rolePermissions(role).some((permission) => STAFF_PERMISSIONS.includes(permission))
  || PATTERNS.staffRole.test(textOf(role));

const isOptInRole = (role) => !isStaffRole(role)
  && rolePermissions(role).every((permission) => !STAFF_PERMISSIONS.includes(permission))
  && PATTERNS.optInRole.test(textOf(role));

const uniqueId = (base, used) => {
  let id = base;
  let index = 2;
  while (used.has(id)) {
    id = `${base}-${index}`;
    index += 1;
  }
  used.add(id);
  return id;
};

const findChannel = (channels, pattern, predicate = isText) => channels
  .find((channel) => isPlainObject(channel) && predicate(channel) && pattern.test(textOf(channel))) || null;

const planServerFeatures = (template, normalizedBrief = null) => {
  if (!isPlainObject(template)) {
    return { template, notes: [] };
  }

  const notes = [];
  const roles = asArray(template.roles).filter(isPlainObject);
  const categories = asArray(template.categories).filter(isPlainObject);
  const channels = asArray(template.channels).map((channel) => (isPlainObject(channel) ? { ...channel } : channel));
  const bindings = isPlainObject(template.bindings) ? { ...template.bindings } : {};
  const usedIds = new Set([...roles, ...categories, ...channels].map(refOf).filter(Boolean));
  const brief = fold([normalizedBrief?.summary, normalizedBrief?.rawText, normalizedBrief?.prompt, template.description]
    .filter((value) => typeof value === 'string').join(' '));
  const firstCategoryId = refOf(categories[0]);

  // Bindings: who powers welcome, rules, logs and staff permissions.
  const staffRoles = roles.filter(isStaffRole);
  const welcome = findChannel(channels, PATTERNS.welcome);
  const rules = findChannel(channels, PATTERNS.rules);

  if (!bindings.welcomeChannelId && welcome) {
    bindings.welcomeChannelId = refOf(welcome);
    notes.push(`Message de bienvenue branché sur #${welcome.name}.`);
  }

  if (!bindings.rulesChannelId && rules) {
    bindings.rulesChannelId = refOf(rules);
  }

  if (!asArray(bindings.staffRoleIds).length && staffRoles.length) {
    bindings.staffRoleIds = staffRoles.map(refOf).filter(Boolean);
    notes.push(`Rôles staff reconnus : ${staffRoles.map((role) => role.name).join(', ')}.`);
  }

  // Private logs channel for ticket transcripts, in the staff area.
  let logs = findChannel(channels, PATTERNS.logs);
  const staffCategory = categories.find((category) => PATTERNS.staffCategory.test(textOf(category)));

  if (!logs && staffCategory && bindings.staffRoleIds?.length) {
    logs = {
      id: uniqueId('logs', usedIds),
      name: 'logs',
      type: 'text',
      categoryId: refOf(staffCategory),
      topic: 'Journal du bot : tickets ouverts et fermés, avec leur transcription.',
      permissions: [
        { target: '@everyone', allow: [], deny: ['view_channel'] },
        ...bindings.staffRoleIds.map((roleId) => ({ target: roleId, allow: ['view_channel', 'read_message_history'], deny: ['send_messages'] })),
      ],
    };
    channels.push(logs);
    notes.push('Salon #logs privé ajouté pour les transcriptions de tickets.');
  }

  if (!bindings.logsChannelId && logs) {
    bindings.logsChannelId = refOf(logs);
  }

  // Ticket panel in the support channel.
  if (!hasFeature(channels, 'ticketPanel')) {
    let support = findChannel(channels, PATTERNS.support);

    if (!support && /(ticket|support|sav|service client|aide aux membres)/.test(brief)) {
      const supportCategory = categories.find((category) => PATTERNS.support.test(textOf(category)));
      support = {
        id: uniqueId('ouvrir-un-ticket', usedIds),
        name: 'ouvrir-un-ticket',
        type: 'text',
        categoryId: refOf(supportCategory)
          || refOf(categories.find((category) => category !== staffCategory))
          || firstCategoryId,
      };
      channels.push(support);
    }

    if (support) {
      support.ticketPanel = true;
      const everyone = asArray(support.permissions).find((entry) => entry.target === '@everyone');

      // The panel channel is read-only: members talk inside their ticket.
      if (!everyone) {
        support.permissions = [...asArray(support.permissions), { target: '@everyone', allow: ['view_channel', 'read_message_history'], deny: ['send_messages'] }];
      }

      notes.push(`Panneau de tickets dans #${support.name}.`);
    }
  }

  // "Create a voice channel" hub when the server has voice rooms.
  if (!hasFeature(channels, 'tempVoice')) {
    const voiceRooms = channels.filter((channel) => isVoice(channel) && !PATTERNS.afk.test(textOf(channel)));
    const hub = voiceRooms.find((channel) => PATTERNS.hub.test(textOf(channel)));

    if (hub) {
      hub.tempVoice = true;
      notes.push(`Vocaux temporaires : #${hub.name} crée un salon par membre.`);
    } else if (voiceRooms.length >= 2) {
      const created = {
        id: uniqueId('creer-un-vocal', usedIds),
        name: '➕ Créer un vocal',
        type: 'voice',
        categoryId: voiceRooms[0].categoryId || firstCategoryId,
        tempVoice: true,
      };
      channels.splice(channels.indexOf(voiceRooms[0]), 0, created);
      notes.push('Salon « ➕ Créer un vocal » ajouté : chaque membre peut ouvrir son propre vocal.');
    }
  }

  // Role menu for opt-in roles (notifications, games).
  if (!hasFeature(channels, 'rolePanel')) {
    const optIn = roles.filter(isOptInRole).slice(0, MAX_ROLE_MENU);

    if (optIn.length >= 2) {
      let rolesChannel = findChannel(channels, PATTERNS.roles);

      if (!rolesChannel) {
        rolesChannel = {
          id: uniqueId('roles', usedIds),
          name: 'rôles',
          type: 'text',
          categoryId: welcome?.categoryId || rules?.categoryId || firstCategoryId,
          permissions: [{ target: '@everyone', allow: ['view_channel', 'read_message_history'], deny: ['send_messages'] }],
        };
        const anchor = rules || welcome;
        channels.splice(anchor ? channels.indexOf(anchor) + 1 : channels.length, 0, rolesChannel);
      }

      rolesChannel.rolePanel = {
        title: '🎭 Choisis tes rôles',
        description: 'Sélectionne tes jeux et tes notifications. Choisis un rôle à nouveau pour le retirer.',
        roles: optIn.map(refOf),
      };
      notes.push(`Menu de rôles dans #${rolesChannel.name} (${optIn.length} rôles).`);
    }
  }

  return {
    template: {
      ...template,
      channels,
      ...(Object.keys(bindings).length ? { bindings } : {}),
    },
    notes,
  };
};

module.exports = { planServerFeatures };
