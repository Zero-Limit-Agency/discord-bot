/*
 * Template layout helpers, applied before normalization. They let a template
 * describe a big server in a few lines:
 *
 *  - naming styles: categories and channels give a plain `name` plus an
 *    `emoji`; the style decides how both are combined ("🎮 | Jeux",
 *    "✦ • INFOS • ✦", "┌💬┊général"...). Names without an `emoji` field are
 *    left untouched, so older templates keep their exact names.
 *  - poles: one block of channels repeated for every game or team
 *    ("Pôle Fortnite", "Pôle CS2"...).
 *  - series: `"count": 5` turns one channel into "Duo 1" ... "Duo 5".
 *  - separators: `{ "type": "separator" }` becomes a locked voice channel
 *    used as a visual divider.
 *  - counters: `{ "type": "counter", "counter": "members" }` becomes a locked
 *    voice channel whose name the bot keeps up to date ("👥 Membres : 571").
 */

const { applyColorTheme } = require('./colorThemes');
const { t } = require('../i18n');

const DEFAULT_STYLE = 'zla';
const DEFAULT_SEPARATOR_NAME = '━━━━━━━━━━━━━━';
const COUNTER_KINDS = ['members', 'boosts', 'voice', 'online'];
const DEFAULT_COUNTER_NAMES = {
  members: '👥 Membres : {count}',
  boosts: '💎 Boosts : {count}',
  voice: '🔊 En vocal : {count}',
  online: '🟢 En ligne : {count}',
};
const NAME_LIMIT = 100;
const MAX_SERIES = 50;
const MAX_POLES = 15;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanString = (value) => (typeof value === 'string' ? value.trim() : '');
const clipName = (value) => (value.length > NAME_LIMIT ? value.slice(0, NAME_LIMIT) : value);
const withEmoji = (emoji, text) => (emoji ? `${emoji} ${text}` : text);

/*
 * Category formats. `emoji` may be empty.
 */
const categoryFormats = {
  zla: ({ emoji, name }) => `╭・${withEmoji(emoji, name.toUpperCase())}`,
  pipe: ({ emoji, name }) => (emoji ? `${emoji} | ${name}` : name),
  point: ({ emoji, name }) => (emoji ? `${emoji} • ${name}` : name),
  fleche: ({ emoji, name }) => (emoji ? `${emoji} → ${name}` : `→ ${name}`),
  tiret: ({ emoji, name }) => (emoji ? `${emoji} — ${name}` : name),
  tirets: ({ emoji, name }) => `—— ${withEmoji(emoji, name)} ——`,
  crochet: ({ emoji, name }) => `──┤ ${withEmoji(emoji, name)} ├──`,
  etoiles: ({ name }) => `✦ • ${name.toUpperCase()} • ✦`,
  arc: ({ name }) => `╭──╯ ${name.toUpperCase()} ╰──╮`,
  miroir: ({ emoji, name }) => (emoji ? `${emoji} ${name.toUpperCase()} ${emoji}` : name.toUpperCase()),
  barre: ({ emoji, name }) => (emoji ? `${emoji}▬ ${name} ▬` : `▬ ${name} ▬`),
  crochets: ({ emoji, name }) => (emoji ? `「${emoji}」${name.toUpperCase()}` : name.toUpperCase()),
  majuscules: ({ emoji, name }) => withEmoji(emoji, name.toUpperCase()),
  simple: ({ emoji, name }) => withEmoji(emoji, name),
};

/*
 * Channel formats. Text channel names cannot contain spaces on Discord
 * (they become "-"), so every format has a compact text variant.
 */
const channelFormats = {
  zla: { text: ({ emoji, name }) => `${emoji}・${name}`, voice: ({ emoji, name }) => `${emoji} ${name}` },
  point: { text: ({ emoji, name }) => `${emoji}•${name}`, voice: ({ emoji, name }) => `${emoji} • ${name}` },
  pipe: { text: ({ emoji, name }) => `${emoji}│${name}`, voice: ({ emoji, name }) => `${emoji} | ${name}` },
  barre: { text: ({ emoji, name }) => `│${emoji}•${name}`, voice: ({ emoji, name }) => `| ${emoji} • ${name}` },
  crochets: { text: ({ emoji, name }) => `「${emoji}」${name}`, voice: ({ emoji, name }) => `「${emoji}」${name}` },
  fleche: { text: ({ emoji, name }) => `${emoji}→${name}`, voice: ({ emoji, name }) => `${emoji} → ${name}` },
  tiret: { text: ({ emoji, name }) => `${emoji}—${name}`, voice: ({ emoji, name }) => `${emoji} — ${name}` },
  encadre: { text: ({ emoji, name }) => `${emoji}┃${name}`, voice: ({ emoji, name }) => `${emoji}┃${name}` },
  arbre: {
    text: ({ emoji, name, branch }) => `${branch}${emoji}┊${name}`,
    voice: ({ emoji, name, branch }) => `${branch}${emoji} ┊ ${name}`,
  },
  simple: { text: ({ emoji, name }) => `${emoji}-${name}`, voice: ({ emoji, name }) => `${emoji} ${name}` },
};

/*
 * Presets offered by /server setup (style option) and the `style` field.
 */
const namingStyles = {
  zla: { label: 'Zero Limit — ╭・CATÉGORIE / 💬・salon', category: 'zla', channel: 'zla' },
  pipe: { label: 'Barre — 🎮 | Catégorie / 💬 | salon', category: 'pipe', channel: 'pipe' },
  point: { label: 'Point — 📣 → Espace / 🎁 • salon', category: 'fleche', channel: 'point' },
  etoiles: { label: 'Étoiles — ✦ • CATÉGORIE • ✦ / 📜 | salon', category: 'etoiles', channel: 'pipe' },
  arc: { label: 'Arc — ╭──╯ CATÉGORIE ╰──╮ / | 📜 • salon', category: 'arc', channel: 'barre' },
  pole: { label: 'Pôles — —— Catégorie —— / 「📢」salon', category: 'tirets', channel: 'crochets' },
  crochet: { label: 'Crochet — ──┤ Catégorie ├── / | 📜 • salon', category: 'crochet', channel: 'barre' },
  crochets: { label: 'Crochets — 「💬」salon', category: 'majuscules', channel: 'crochets' },
  arbre: { label: 'Arbre — ┌ ├ └ 💬 ┊ salon', category: 'majuscules', channel: 'arbre' },
  miroir: { label: 'Miroir — 🔧 CATÉGORIE 🔧 / 📝┃salon', category: 'miroir', channel: 'encadre' },
  bandeau: { label: 'Bandeau — 😊▬ Catégorie ▬ / 💬 — salon', category: 'barre', channel: 'tiret' },
  simple: { label: 'Simple — emoji + nom', category: 'simple', channel: 'simple' },
};

const voiceLikeTypes = new Set(['voice', 'stage']);

const normalizeKey = (value, collection) => {
  const key = cleanString(value).toLowerCase();
  return Object.prototype.hasOwnProperty.call(collection, key) ? key : null;
};

const normalizeStyleName = (value) => normalizeKey(value, namingStyles);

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

const romanNumerals = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X',
  'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'];
const superscriptDigits = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];

const formatNumber = (value, numbering) => {
  switch (numbering) {
    case 'roman':
      return romanNumerals[value - 1] || String(value);
    case 'superscript':
      return String(value).split('').map((digit) => superscriptDigits[Number(digit)]).join('');
    case 'padded':
      return String(value).padStart(2, '0');
    default:
      return String(value);
  }
};

const lockConnectForEveryone = (permissions) => {
  const list = Array.isArray(permissions) ? [...permissions] : [];
  const everyone = list.findIndex((entry) => isPlainObject(entry) && cleanString(entry.target || entry.roleId).toLowerCase() === '@everyone');

  if (everyone === -1) {
    list.push({ target: '@everyone', allow: [], deny: ['connect'] });
    return list;
  }

  const entry = { ...list[everyone] };
  const deny = Array.isArray(entry.deny) ? entry.deny : [];
  entry.deny = deny.includes('connect') ? deny : [...deny, 'connect'];
  entry.allow = (Array.isArray(entry.allow) ? entry.allow : []).filter((permission) => permission !== 'connect');
  list[everyone] = entry;
  return list;
};

const fillPlaceholders = (value, item) => {
  if (typeof value !== 'string') {
    return value;
  }

  return value
    .replace(/\{name\}/g, item.name)
    .replace(/\{NAME\}/g, item.name.toUpperCase())
    .replace(/\{key\}/g, item.key)
    .replace(/\{emoji\}/g, item.emoji || '');
};

const slugify = (value) => cleanString(value)
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');

/**
 * Expands `poles` into categories and channels.
 *   "poles": {
 *     "items": [{ "name": "Fortnite", "emoji": "🎮" }, "CS2"],
 *     "category": { "name": "Pôle {name}", "emoji": "{emoji}", "permissions": [] },
 *     "channels": [{ "key": "annonces", "name": "annonces-{key}", "emoji": "📢", "type": "announcement" }]
 *   }
 */
const expandPoles = (template, warnings) => {
  const poles = template.poles;

  if (poles === undefined) {
    return template;
  }

  if (!isPlainObject(poles) || !Array.isArray(poles.items) || !Array.isArray(poles.channels)) {
    warnings.push('poles must be an object with "items" and "channels" arrays; it was ignored.');
    const { poles: _ignored, ...rest } = template;
    return rest;
  }

  const items = poles.items
    .map((item) => (typeof item === 'string' ? { name: item } : item))
    .filter((item) => isPlainObject(item) && cleanString(item.name))
    .slice(0, MAX_POLES)
    .map((item) => ({
      name: cleanString(item.name),
      emoji: cleanString(item.emoji),
      key: slugify(item.key || item.name) || 'pole',
    }));

  if (poles.items.length > MAX_POLES) {
    warnings.push(`poles.items was cut to ${MAX_POLES} entries.`);
  }

  const categoryTemplate = isPlainObject(poles.category) ? poles.category : {};
  const categories = Array.isArray(template.categories) ? [...template.categories] : [];
  const channels = Array.isArray(template.channels) ? [...template.channels] : [];

  items.forEach((item) => {
    const categoryId = `pole-${item.key}`;
    categories.push({
      ...categoryTemplate,
      id: categoryId,
      name: fillPlaceholders(cleanString(categoryTemplate.name) || 'Pôle {name}', item),
      emoji: fillPlaceholders(cleanString(categoryTemplate.emoji) || item.emoji, item) || '',
    });

    poles.channels.forEach((channel, index) => {
      if (!isPlainObject(channel)) {
        return;
      }

      const channelKey = slugify(channel.key || channel.id || channel.name) || `salon-${index + 1}`;
      channels.push({
        ...channel,
        id: `${channelKey}-${item.key}`,
        key: undefined,
        name: fillPlaceholders(cleanString(channel.name) || channelKey, item),
        topic: fillPlaceholders(channel.topic, item),
        categoryId,
      });
    });
  });

  const { poles: _expanded, ...rest } = template;
  return { ...rest, categories, channels };
};

/**
 * Expands `"count": N` into N numbered channels.
 */
const expandSeries = (channels, warnings) => {
  const result = [];

  channels.forEach((channel, index) => {
    if (!isPlainObject(channel) || channel.count === undefined) {
      result.push(channel);
      return;
    }

    const count = Number(channel.count);

    if (!Number.isInteger(count) || count < 1) {
      warnings.push(`channels[${index}].count must be a positive integer; the channel was kept once.`);
      const { count: _count, numbering: _numbering, ...single } = channel;
      result.push(single);
      return;
    }

    const safeCount = Math.min(count, MAX_SERIES);

    if (count > MAX_SERIES) {
      warnings.push(`channels[${index}].count was limited to ${MAX_SERIES}.`);
    }

    const baseId = cleanString(channel.id || channel.key) || `serie-${index + 1}`;
    const baseName = cleanString(channel.name) || baseId;
    const numbering = cleanString(channel.numbering).toLowerCase();
    const isVoiceLike = voiceLikeTypes.has(cleanString(channel.type).toLowerCase());
    const { count: _count, numbering: _numbering, key: _key, ...rest } = channel;

    for (let position = 1; position <= safeCount; position += 1) {
      const number = formatNumber(position, numbering);
      const joiner = numbering === 'superscript' ? '' : (isVoiceLike ? ' ' : '-');
      result.push({
        ...rest,
        id: `${baseId}-${position}`,
        name: `${baseName}${joiner}${number}`,
      });
    }
  });

  return result;
};

/**
 * Applies poles, series, separators, counters and naming styles. Returns a
 * new template; the input is not mutated. Unknown shapes are passed through
 * for the normalizer and validator to report.
 */
const applyTemplateLayout = (template, options = {}) => {
  const warnings = [];

  if (!isPlainObject(template)) {
    return { template, warnings };
  }

  const requestedStyle = options.style ? normalizeStyleName(options.style) : null;

  if (options.style && !requestedStyle) {
    warnings.push(`Unknown naming style "${options.style}" was ignored.`);
  }

  if (template.style !== undefined && !normalizeStyleName(template.style)) {
    warnings.push(`Template style "${template.style}" is unknown; the default style is used.`);
  }

  const styleName = requestedStyle || normalizeStyleName(template.style) || DEFAULT_STYLE;
  const preset = namingStyles[styleName];
  // A style chosen at setup time overrides the template's own fine-tuning.
  const categoryFormatName = (!requestedStyle && normalizeKey(template.categoryStyle, categoryFormats)) || preset.category;
  const channelFormatName = (!requestedStyle && normalizeKey(template.channelStyle, channelFormats)) || preset.channel;
  const categoryFormat = categoryFormats[categoryFormatName];
  const channelFormat = channelFormats[channelFormatName];

  let result = expandPoles({ ...template }, warnings);
  result = { ...result, style: styleName };

  if (options.liveFeatures === false) {
    result.liveFeatures = false;
  }

  if (Array.isArray(result.categories)) {
    result.categories = result.categories.map((category) => {
      if (!isPlainObject(category)) {
        return category;
      }

      const emoji = cleanString(category.emoji);
      const name = cleanString(category.name);
      const { emoji: _emoji, ...rest } = category;

      // Only categories that opt in with an `emoji` field (even empty) are
      // restyled; older templates keep their exact names.
      if (category.emoji === undefined || !name) {
        return category.emoji === undefined ? category : rest;
      }

      return { ...rest, name: clipName(categoryFormat({ emoji, name })) };
    });
  }

  if (!Array.isArray(result.channels)) {
    return { template: result, warnings };
  }

  let channels = expandSeries(result.channels, warnings);

  // Structure only: the server must work once the bot is gone. Counters,
  // the site status channel and "create a voice channel" hubs need the bot,
  // so they are left out; ticket and role channels stay, without the bot's
  // panel (another bot such as DraftBot can be set up in them).
  if (options.liveFeatures === false || template.liveFeatures === false) {
    result.liveFeatures = false;
    const before = channels.length;
    channels = channels
      .filter((channel) => !isPlainObject(channel)
        || (!['counter', 'status'].includes(cleanString(channel.type).toLowerCase()) && !channel.tempVoice))
      .map((channel) => {
        if (!isPlainObject(channel)) {
          return channel;
        }

        const { ticketPanel: _ticket, rolePanel: _roles, tempVoice: _voice, counter: _counter, ...rest } = channel;
        return rest;
      });

    if (before !== channels.length) {
      warnings.push(`Structure only: ${before - channels.length} channel(s) that need the bot (counters, status, voice hubs) were left out.`);
    }

    if (isPlainObject(result.bindings) && result.bindings.statusChannelId) {
      const { statusChannelId: _status, ...bindings } = result.bindings;
      result.bindings = bindings;
    }
  }

  // Positions inside each category, used by the tree style.
  const siblingsByCategory = new Map();
  channels.forEach((channel, index) => {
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
  let statusChannelId = null;

  result.channels = channels.map((channel, index) => {
    if (!isPlainObject(channel)) {
      return channel;
    }

    const type = cleanString(channel.type).toLowerCase();
    const { emoji: _emoji, ...withoutEmoji } = channel;

    if (type === 'separator') {
      separatorCount += 1;
      return {
        ...withoutEmoji,
        id: cleanString(channel.id || channel.key) || `separator-${separatorCount}`,
        name: clipName(cleanString(channel.name) || DEFAULT_SEPARATOR_NAME),
        type: 'voice',
        separator: true,
        permissions: lockConnectForEveryone(channel.permissions),
      };
    }

    if (type === 'status') {
      // Site status indicator: the site status monitor renames it
      // (🟢 online / 🟠 maintenance / 🔴 offline).
      const id = cleanString(channel.id || channel.key) || 'site-status';
      statusChannelId = statusChannelId || id;
      return {
        ...withoutEmoji,
        id,
        name: clipName(cleanString(channel.name) || '⚪・site-status'),
        type: 'voice',
        permissions: lockConnectForEveryone(channel.permissions),
      };
    }

    if (type === 'counter') {
      counterCount += 1;
      const requestedKind = cleanString(channel.counter).toLowerCase() || 'members';

      if (!COUNTER_KINDS.includes(requestedKind)) {
        warnings.push(`channels[${index}].counter "${channel.counter}" is unknown; use one of: ${COUNTER_KINDS.join(', ')}.`);
      }

      const kind = COUNTER_KINDS.includes(requestedKind) ? requestedKind : 'members';
      // Default names follow the template's language ("👥 Members: {count}").
      let name = cleanString(channel.name)
        || (template.language ? t(template.language, `counter.${kind}`) : DEFAULT_COUNTER_NAMES[kind]);

      if (!name.includes('{count}')) {
        name = `${name} {count}`;
      }

      const emoji = cleanString(channel.emoji);
      return {
        ...withoutEmoji,
        id: cleanString(channel.id || channel.key) || `counter-${kind}-${counterCount}`,
        name: clipName(emoji && !name.startsWith(emoji) ? `${emoji} ${name}` : name),
        type: 'voice',
        counter: kind,
        permissions: lockConnectForEveryone(channel.permissions),
      };
    }

    const emoji = cleanString(channel.emoji);
    const name = cleanString(channel.name);

    if (channel.emoji === undefined || !name) {
      return channel.emoji === undefined ? channel : withoutEmoji;
    }

    const categoryRef = cleanString(channel.categoryId || channel.category) || '__none__';
    const siblings = siblingsByCategory.get(categoryRef) || [index];
    const branch = treeBranch(siblings.indexOf(index), siblings.length);
    const format = voiceLikeTypes.has(type) ? channelFormat.voice : channelFormat.text;
    const styledName = emoji
      ? format({ emoji, name, branch })
      : `${channelFormatName === 'arbre' ? branch : ''}${name}`;

    return { ...withoutEmoji, name: clipName(styledName) };
  });

  if (statusChannelId) {
    const bindings = isPlainObject(result.bindings) ? result.bindings : {};

    if (!bindings.statusChannelId) {
      result.bindings = { ...bindings, statusChannelId };
    }
  }

  const themed = applyColorTheme(result, options.theme);
  warnings.push(...themed.warnings);

  return { template: themed.template, warnings };
};

module.exports = {
  COUNTER_KINDS,
  DEFAULT_STYLE,
  applyTemplateLayout,
  categoryFormats,
  channelFormats,
  formatNumber,
  listNamingStyles,
  namingStyles,
  normalizeStyleName,
};
