/*
 * Languages the bot understands and speaks: requests to /build and
 * /server modifier can be written in any of them, and everything members
 * see (welcome, tickets, role menus, voice channels) follows the server's
 * language.
 */

const LANGUAGES = Object.freeze({
  fr: { label: 'Français', english: 'French', number: 'fr-FR' },
  en: { label: 'English', english: 'English', number: 'en-US' },
  it: { label: 'Italiano', english: 'Italian', number: 'it-IT' },
  es: { label: 'Español', english: 'Spanish', number: 'es-ES' },
  sv: { label: 'Svenska', english: 'Swedish', number: 'sv-SE' },
  pl: { label: 'Polski', english: 'Polish', number: 'pl-PL' },
  de: { label: 'Deutsch', english: 'German', number: 'de-DE' },
  nl: { label: 'Nederlands', english: 'Dutch', number: 'nl-NL' },
  ru: { label: 'Русский', english: 'Russian', number: 'ru-RU' },
});

const DEFAULT_LANGUAGE = 'fr';
const LANGUAGE_CODES = Object.keys(LANGUAGES);

/**
 * Folds a text for keyword matching: lowercase, no accents, and the few
 * letters Unicode does not decompose (ł, ß, ø, æ, ё).
 */
const fold = (value) => String(value || '')
  .toLowerCase()
  .replace(/ł/g, 'l')
  .replace(/ß/g, 'ss')
  .replace(/ø/g, 'o')
  .replace(/æ/g, 'ae')
  .replace(/ё/g, 'е')
  .replace(/й/g, 'и')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '');

const ALIASES = {
  francais: 'fr', french: 'fr', anglais: 'en', english: 'en', italien: 'it', italiano: 'it', italian: 'it',
  espagnol: 'es', espanol: 'es', spanish: 'es', suedois: 'sv', svenska: 'sv', swedish: 'sv',
  polonais: 'pl', polski: 'pl', polish: 'pl', allemand: 'de', deutsch: 'de', german: 'de',
  neerlandais: 'nl', nederlands: 'nl', dutch: 'nl', hollandais: 'nl', russe: 'ru', russian: 'ru', русский: 'ru',
};

/**
 * 'fr', 'FR', 'fr-FR', 'Français', 'russe'... -> a supported code, or null.
 */
const normalizeLanguage = (value) => {
  const key = fold(value).trim();

  if (!key) {
    return null;
  }

  if (LANGUAGES[key]) {
    return key;
  }

  if (ALIASES[key]) {
    return ALIASES[key];
  }

  const prefix = key.split(/[-_]/)[0];
  return LANGUAGES[prefix] ? prefix : null;
};

/**
 * Discord locales (fr, en-US, es-419, sv-SE, pt-BR...) -> a supported code.
 */
const languageFromLocale = (locale) => normalizeLanguage(locale);

// Frequent words, already folded. Words shared by several languages count
// for each of them; the letters below settle most ties.
const FUNCTION_WORDS = {
  fr: 'le la les des du un une et pour avec est je mon ma mes fais faire fait salon salons serveur il faut qui que dans sur nous notre vous pas ce cette au aux ajoute veux',
  en: 'the and for with is my our make create server channel channels a an of to we need want please it this that in add some',
  it: 'il lo gli della delle per con un una e che sono fammi fai crea canale canali mio mia nostro nostra del di aggiungi voglio server',
  es: 'el los las del para con una y que hazme haz crea canal canales servidor mi mis nuestro nuestra por anade quiero necesito un',
  sv: 'och med en ett det att ar gor kanal kanaler mitt min vart till som jag vi behover skapa server lagg vill for',
  pl: 'i w z na do dla jest zrob stworz kanal kanaly serwer moj moja mojej moich nasz nasza sie ze oraz potrzebuje prosze dodaj chce',
  de: 'der die das und fur mit ein eine einen ist mach mache erstelle kanal kanale server mein meine meinen unser unsere zu ich wir brauchen bitte nicht auch fuge',
  nl: 'de het en voor met een is maak kanaal kanalen server mijn ons onze van ik wij we nodig graag niet ook zijn voeg wil',
};

const WORD_SETS = Object.fromEntries(Object.entries(FUNCTION_WORDS).map(([code, words]) => [code, new Set(words.split(' '))]));

const LETTER_HINTS = [
  { pattern: /[ąęśćńżź]|ł/, scores: { pl: 4 } },
  { pattern: /å/, scores: { sv: 4 } },
  { pattern: /[äö]/, scores: { sv: 1, de: 1 } },
  { pattern: /[üß]/, scores: { de: 4 } },
  { pattern: /[ñ¿¡]/, scores: { es: 4 } },
  { pattern: /[çœ]|[êâîôû]/, scores: { fr: 3 } },
  { pattern: /[òì]/, scores: { it: 3 } },
  { pattern: /\bij|ij\b|aa|oe/, scores: { nl: 1 } },
];

/**
 * Detects the language of a request. Returns { language, confident }.
 * Short or ambiguous texts fall back to `fallback`.
 */
const detectLanguage = (text, fallback = DEFAULT_LANGUAGE) => {
  const raw = String(text || '').toLowerCase();

  if (/[а-яё]/.test(raw) && (raw.match(/[а-яё]/g) || []).length >= Math.min(8, raw.replace(/\s/g, '').length / 3)) {
    return { language: 'ru', confident: true };
  }

  const scores = Object.fromEntries(LANGUAGE_CODES.map((code) => [code, 0]));
  fold(raw).split(/[^a-z]+/).filter(Boolean).forEach((token) => {
    Object.entries(WORD_SETS).forEach(([code, words]) => {
      if (words.has(token)) scores[code] += 1;
    });
  });

  LETTER_HINTS.forEach(({ pattern, scores: bonus }) => {
    if (pattern.test(raw)) {
      Object.entries(bonus).forEach(([code, value]) => { scores[code] += value; });
    }
  });

  const ranked = Object.entries(scores).sort((left, right) => right[1] - left[1]);
  const [best, second] = ranked;

  if (!best || best[1] < 2 || best[1] === second[1]) {
    return { language: fallback, confident: false };
  }

  return { language: best[0], confident: best[1] - second[1] >= 2 };
};

module.exports = {
  DEFAULT_LANGUAGE,
  LANGUAGES,
  LANGUAGE_CODES,
  detectLanguage,
  fold,
  languageFromLocale,
  normalizeLanguage,
};
