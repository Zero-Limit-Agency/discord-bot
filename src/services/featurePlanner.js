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

const { mentions } = require('../i18n/lexicon');
const { detectLanguage, normalizeLanguage, t } = require('../i18n');

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asArray = (value) => (Array.isArray(value) ? value : []);
const refOf = (item) => item?.id || item?.key || null;
const textOf = (item) => `${item?.id || ''} ${item?.key || ''} ${item?.name || ''}`;

// Names are recognized in the 9 languages of the lexicon ("règles",
// "regole", "zasady", "правила"...).
const is = (concept) => ({ test: (text) => mentions(concept, text) });
const PATTERNS = {
  welcome: is('welcome'),
  rules: is('rules'),
  logs: is('logs'),
  support: is('support'),
  roles: is('roles'),
  hub: { test: (text) => mentions('hub', text) || /(cree-ton|nouveau-?vocal|join-?to-?create)/.test(text) },
  afk: is('afk'),
  staffCategory: { test: (text) => mentions('staff', text) || /(equipe|équipe)/i.test(text) },
  staffRole: { test: (text) => mentions('staff', text) || mentions('owner', text) || /(gerant|gérant|manager|helper|responsable|support)/i.test(text) },
  optInRole: { test: (text) => mentions('notification', text) || mentions('game', text) },
};

const STAFF_PERMISSIONS = ['manage_messages', 'manage_channels', 'manage_roles', 'kick_members', 'ban_members', 'moderate_members', 'manage_nicknames', 'administrator'];
const MAX_ROLE_MENU = 25;

const isText = (channel) => ['text', 'announcement', undefined, null, ''].includes(channel?.type);
const isVoice = (channel) => channel?.type === 'voice' || channel?.type === 'stage';
const hasFeature = (channels, key) => channels.some((channel) => isPlainObject(channel) && channel[key]);

const rolePermissions = (role) => asArray(role?.permissions).map((permission) => String(permission || '').toLowerCase());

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
  const brief = [normalizedBrief?.summary, normalizedBrief?.rawText, normalizedBrief?.prompt, template.description]
    .filter((value) => typeof value === 'string').join(' ');
  const firstCategoryId = refOf(categories[0]);
  // What the planner adds is named in the server's language.
  const language = normalizeLanguage(template.language)
    || normalizeLanguage(normalizedBrief?.language)
    || detectLanguage(brief).language;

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
      name: t(language, 'planner.logsChannel'),
      type: 'text',
      categoryId: refOf(staffCategory),
      topic: t(language, 'planner.logsTopic'),
      permissions: [
        { target: '@everyone', allow: [], deny: ['view_channel'] },
        ...bindings.staffRoleIds.map((roleId) => ({ target: roleId, allow: ['view_channel', 'read_message_history'], deny: ['send_messages'] })),
      ],
    };
    channels.push(logs);
    notes.push(`Salon #${logs.name} privé ajouté pour les transcriptions de tickets.`);
  }

  if (!bindings.logsChannelId && logs) {
    bindings.logsChannelId = refOf(logs);
  }

  // Ticket panel in the support channel.
  if (!hasFeature(channels, 'ticketPanel')) {
    let support = findChannel(channels, PATTERNS.support);

    if (!support && (mentions('support', brief) || /(service client|aide aux membres)/i.test(brief))) {
      const supportCategory = categories.find((category) => PATTERNS.support.test(textOf(category)));
      support = {
        id: uniqueId('ouvrir-un-ticket', usedIds),
        name: t(language, 'planner.ticketChannel'),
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
        name: t(language, 'voice.hubName'),
        type: 'voice',
        categoryId: voiceRooms[0].categoryId || firstCategoryId,
        tempVoice: { name: t(language, 'voice.channelName', { user: '{user}' }) },
      };
      channels.splice(channels.indexOf(voiceRooms[0]), 0, created);
      notes.push(`Salon « ${created.name} » ajouté : chaque membre peut ouvrir son propre vocal.`);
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
          name: t(language, 'planner.rolesChannel'),
          type: 'text',
          categoryId: welcome?.categoryId || rules?.categoryId || firstCategoryId,
          permissions: [{ target: '@everyone', allow: ['view_channel', 'read_message_history'], deny: ['send_messages'] }],
        };
        const anchor = rules || welcome;
        channels.splice(anchor ? channels.indexOf(anchor) + 1 : channels.length, 0, rolesChannel);
      }

      rolesChannel.rolePanel = {
        title: t(language, 'roles.panelTitle'),
        description: t(language, 'roles.panelDescription'),
        roles: optIn.map(refOf),
      };
      notes.push(`Menu de rôles dans #${rolesChannel.name} (${optIn.length} rôles).`);
    }
  }

  return {
    template: {
      ...template,
      language,
      channels,
      ...(Object.keys(bindings).length ? { bindings } : {}),
    },
    notes,
  };
};

module.exports = { planServerFeatures };
