/*
 * Template layout helpers, applied before normalization:
 *  - naming styles: channels and categories can give a plain `name` plus an
 *    `emoji`; the style decides how both are combined ("🏆 | Tournois",
 *    "┌💬┊général", ...). Names that already contain their decoration (no
 *    `emoji` field) are left untouched.
 *  - separators: `{ "type": "separator" }` becomes a locked voice channel
 *    used as a visual divider.
 *  - counters: `{ "type": "counter", "counter": "members" }` becomes a locked
 *    voice channel whose name the bot keeps up to date ("👥 Membres : 571").
 */

const DEFAULT_STYLE = 'zla';
const DEFAULT_SEPARATOR_NAME = '━━━━━━━━━━━━━━';
const COUNTER_KINDS = ['members', 'boosts'];
const DEFAULT_COUNTER_NAMES = {
  members: '👥 Membres : {count}',
  boosts: '💎 Boosts : {count}',
};
const NAME_LIMIT = 100;

// Text channel names cannot contain spaces on Discord, so every style has a
// compact variant for text-like channels.
const namingStyles = {
  zla: {
    label: 'Zero Limit (╭・CATÉGORIE / 💬・salon)',
    category: ({ emoji, name }) => (emoji ? `╭・${emoji} ${name.toUpperCase()}` : `╭・${name.toUpperCase()}`),
    voice: ({ emoji, name }) => `${emoji} ${name}`,
    text: ({ emoji, name }) => `${emoji}・${name}`,
  },
  pipe: {
    label: 'Barre (🎮 | Catégorie / 💬│salon)',
    category: ({ emoji, name }) => `${emoji} | ${name}`,
    voice: ({ emoji, name }) => `${emoji} | ${name}`,
    text: ({ emoji, name }) => `${emoji}│${name}`,
  },
  tiret: {
    label: 'Tiret (📢 — Catégorie)',
    category: ({ emoji, name }) => `${emoji} — ${name}`,
    voice: ({ emoji, name }) => `${emoji} — ${name}`,
    text: ({ emoji, name }) => `${emoji}—${name}`,
  },
  encadre: {
    label: 'Encadré (🔧 CATÉGORIE 🔧 / 📝┃salon)',
    category: ({ emoji, name }) => `${emoji} ${name.toUpperCase()} ${emoji}`,
    voice: ({ emoji, name }) => `${emoji}┃${name}`,
    text: ({ emoji, name }) => `${emoji}┃${name}`,
  },
  barre: {
    label: 'Bandeau (😊▬ Catégorie ▬)',
    category: ({ emoji, name }) => `${emoji}▬ ${name} ▬`,
    voice: ({ emoji, name }) => `${emoji}▬ ${name}`,
    text: ({ emoji, name }) => `${emoji}▬${name}`,
  },
  fleche: {
    label: 'Flèche (🧭 → Catégorie)',
    category: ({ emoji, name }) => `${emoji} → ${name}`,
    voice: ({ emoji, name }) => `${emoji} → ${name}`,
    text: ({ emoji, name }) => `${emoji}→${name}`,
  },
  crochets: {
    label: 'Crochets (「💬」salon)',
    category: ({ emoji, name }) => `「${emoji}」${name.toUpperCase()}`,
    voice: ({ emoji, name }) => `「${emoji}」${name}`,
    text: ({ emoji, name }) => `「${emoji}」${name}`,
  },
  arbre: {
    label: 'Arbre (┌💬┊salon ├ └)',
    category: ({ emoji, name }) => `${emoji} ${name.toUpperCase()}`,
    voice: ({ emoji, name, branch }) => `${branch}${emoji} ┊ ${name}`,
    text: ({ emoji, name, branch }) => `${branch}${emoji}┊${name}`,
  },
  simple: {
    label: 'Simple (emoji + nom)',
    category: ({ emoji, name }) => `${emoji} ${name}`,
    voice: ({ emoji, name }) => `${emoji} ${name}`,
    text: ({ emoji, name }) => `${emoji}-${name}`,
  },
};

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanString = (value) => (typeof value === 'string' ? value.trim() : '');
const clipName = (value) => (value.length > NAME_LIMIT ? value.slice(0, NAME_LIMIT) : value);

const voiceLikeTypes = new Set(['voice', 'stage', 'separator', 'counter']);

const normalizeStyleName = (value) => {
  const style = cleanString(value).toLowerCase();
  return Object.prototype.hasOwnProperty.call(namingStyles, style) ? style : null;
};

const listNamingStyles = () => Object.entries(namingStyles).map(([value, style]) => ({ value, label: style.label }));

const treeBranch = (position, total) => {
  if (total <= 1) {
    return '└';
  }

  if (position === 0) {
    return '┌';
  }

  return position === total - 1 ? '└' : '├';
};

const lockConnectForEveryone = (permissions) => {
  const list = Array.isArray(permissions) ? [...permissions] : [];
  const everyone = list.findIndex((entry) => isPlainObject(entry) && cleanString(entry.roleId).toLowerCase() === '@everyone');

  if (everyone === -1) {
    list.push({ roleId: '@everyone', allow: [], deny: ['connect'] });
    return list;
  }

  const entry = { ...list[everyone] };
  const deny = Array.isArray(entry.deny) ? entry.deny : [];
  entry.deny = deny.includes('connect') ? deny : [...deny, 'connect'];
  entry.allow = (Array.isArray(entry.allow) ? entry.allow : []).filter((permission) => permission !== 'connect');
  list[everyone] = entry;
  return list;
};

/**
 * Applies naming styles, separators and counters. Returns a new template; the
 * input is not mutated. Unknown shapes are passed through for the normalizer
 * and validator to report.
 */
const applyTemplateLayout = (template, options = {}) => {
  const warnings = [];

  if (!isPlainObject(template)) {
    return { template, warnings };
  }

  const requestedStyle = options.style !== undefined && options.style !== null && options.style !== ''
    ? normalizeStyleName(options.style)
    : null;

  if (options.style && !requestedStyle) {
    warnings.push(`Unknown naming style "${options.style}" was ignored.`);
  }

  if (template.style !== undefined && !normalizeStyleName(template.style)) {
    warnings.push(`Template style "${template.style}" is unknown; the default style is used.`);
  }

  const styleName = requestedStyle || normalizeStyleName(template.style) || DEFAULT_STYLE;
  const style = namingStyles[styleName];
  const result = { ...template, style: styleName };

  if (Array.isArray(template.categories)) {
    result.categories = template.categories.map((category) => {
      if (!isPlainObject(category)) {
        return category;
      }

      const emoji = cleanString(category.emoji);
      const name = cleanString(category.name);

      if (!emoji || !name) {
        return category;
      }

      return { ...category, name: clipName(style.category({ emoji, name })) };
    });
  }

  if (!Array.isArray(template.channels)) {
    return { template: result, warnings };
  }

  // Positions inside each category, used by the tree style. Separators and
  // counters are part of the visual list, so they count too.
  const siblingsByCategory = new Map();
  template.channels.forEach((channel, index) => {
    if (!isPlainObject(channel)) {
      return;
    }

    const categoryRef = cleanString(channel.categoryId || channel.category) || '__none__';
    const siblings = siblingsByCategory.get(categoryRef) || [];
    siblings.push(index);
    siblingsByCategory.set(categoryRef, siblings);
  });

  let separatorCount = 0;
  let counterCount = 0;

  result.channels = template.channels.map((channel, index) => {
    if (!isPlainObject(channel)) {
      return channel;
    }

    const type = cleanString(channel.type).toLowerCase();

    if (type === 'separator') {
      separatorCount += 1;
      const { emoji: _emoji, ...rest } = channel;
      return {
        ...rest,
        id: cleanString(channel.id || channel.key) || `separator-${separatorCount}`,
        name: clipName(cleanString(channel.name) || DEFAULT_SEPARATOR_NAME),
        type: 'voice',
        separator: true,
        permissions: lockConnectForEveryone(channel.permissions),
      };
    }

    if (type === 'counter') {
      counterCount += 1;
      const kind = cleanString(channel.counter).toLowerCase() || 'members';

      if (!COUNTER_KINDS.includes(kind)) {
        warnings.push(`channels[${index}].counter "${channel.counter}" is unknown; use one of: ${COUNTER_KINDS.join(', ')}.`);
      }

      const safeKind = COUNTER_KINDS.includes(kind) ? kind : 'members';
      let name = cleanString(channel.name) || DEFAULT_COUNTER_NAMES[safeKind];

      if (!name.includes('{count}')) {
        name = `${name} {count}`;
      }

      return {
        ...channel,
        id: cleanString(channel.id || channel.key) || `counter-${safeKind}-${counterCount}`,
        name: clipName(name),
        type: 'voice',
        counter: safeKind,
        permissions: lockConnectForEveryone(channel.permissions),
      };
    }

    const emoji = cleanString(channel.emoji);
    const name = cleanString(channel.name);

    if (!emoji || !name) {
      return channel;
    }

    const categoryRef = cleanString(channel.categoryId || channel.category) || '__none__';
    const siblings = siblingsByCategory.get(categoryRef) || [index];
    const branch = treeBranch(siblings.indexOf(index), siblings.length);
    const format = voiceLikeTypes.has(type) ? style.voice : style.text;

    return { ...channel, name: clipName(format({ emoji, name, branch })) };
  });

  return { template: result, warnings };
};

module.exports = {
  COUNTER_KINDS,
  DEFAULT_STYLE,
  applyTemplateLayout,
  listNamingStyles,
  namingStyles,
  normalizeStyleName,
};
