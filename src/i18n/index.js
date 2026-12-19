const { readGuildProfile } = require('../services/guildProfileStore');
const MESSAGES = require('./messages');
const {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  LANGUAGE_CODES,
  detectLanguage,
  fold,
  languageFromLocale,
  normalizeLanguage,
} = require('./languages');

/**
 * A member-facing text in a language, with {placeholders} filled.
 * Falls back to French, then to the key itself.
 */
const t = (language, key, values = {}) => {
  const text = MESSAGES[normalizeLanguage(language) || DEFAULT_LANGUAGE]?.[key] ?? MESSAGES[DEFAULT_LANGUAGE][key] ?? key;
  return text.replace(/\{(\w+)\}/g, (match, name) => (values[name] === undefined || values[name] === null ? match : String(values[name])));
};

// Older defaults the bot stored before it spoke several languages.
const LEGACY_DEFAULTS = {
  'roles.panelDescription': ['Sélectionne les rôles que tu veux dans le menu ci-dessous. Retire-les de la même façon.'],
};

/**
 * A stored text that may be a default: empty or equal to the default of any
 * language (or an older default) -> the default in `language`, so
 * /config langue re-translates panels already posted. A custom text is kept.
 */
const localize = (language, key, value) => {
  const text = typeof value === 'string' ? value.trim() : '';
  const isDefault = !text
    || LANGUAGE_CODES.some((code) => MESSAGES[code]?.[key] === text)
    || (LEGACY_DEFAULTS[key] || []).includes(text);
  return isDefault ? t(language, key) : text;
};

/**
 * The language of everything the bot posts publicly in a server:
 * /config langue (or the language of the template it was built from) ->
 * the server's Discord locale -> French.
 */
const resolveGuildLanguage = (guild) => {
  const profile = guild?.id ? readGuildProfile(guild.id) : null;

  if (normalizeLanguage(profile?.language)) {
    return normalizeLanguage(profile.language);
  }

  // A server the bot built before it spoke several languages was built in
  // French: keep it French instead of following a default "en-US" locale.
  // Required here: the setup store loads modules that use this one.
  const { readGuildSetup } = require('../services/guildSetupStore');
  const setup = guild?.id ? readGuildSetup(guild.id) : null;

  if (setup) {
    return normalizeLanguage(setup.language) || DEFAULT_LANGUAGE;
  }

  return languageFromLocale(guild?.preferredLocale) || DEFAULT_LANGUAGE;
};

/**
 * The language of a private (ephemeral) reply to a member: their own
 * Discord language when the bot speaks it, otherwise the server's.
 */
const resolveMemberLanguage = (interaction) => languageFromLocale(interaction?.locale)
  || resolveGuildLanguage(interaction?.guild);

const listLanguages = () => LANGUAGE_CODES.map((code) => ({ value: code, label: LANGUAGES[code].label }));

const languageName = (code) => LANGUAGES[normalizeLanguage(code)]?.english || LANGUAGES[DEFAULT_LANGUAGE].english;

/** The line an AI prompt carries so the server comes out in the right language. */
const languageInstruction = (code) => `Language: write every visible name, topic, description and message in ${languageName(code)}, the language of the request. Keep ids in lowercase kebab-case ASCII.`;

module.exports = {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  LANGUAGE_CODES,
  detectLanguage,
  fold,
  languageFromLocale,
  languageInstruction,
  languageName,
  listLanguages,
  localize,
  normalizeLanguage,
  resolveGuildLanguage,
  resolveMemberLanguage,
  t,
};
