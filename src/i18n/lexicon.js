const { fold } = require('./languages');

/*
 * What the bot recognizes in a request or in channel/role names, in the 9
 * languages it understands. Keywords are stems matched inside folded text
 * (no accents, lowercase), so "règles", "regole", "reglas", "regler",
 * "regeln", "zasady" and "правила" all mean `rules`.
 *
 * Order inside a concept does not matter. Keep stems long enough not to
 * match unrelated words (e.g. no "lag" for a Swedish team).
 */

const RAW = {
  welcome: 'welcome|arrival|start here|start-here|onboarding|bienvenue|accueil|arrivee|benvenut|accoglienza|arrivi|bienvenid|llegada|recepcion|valkommen|valkomna|powitani|witaj|witamy|willkommen|begrussung|welkom|добро пожаловать|приветств|прибыти',
  rules: 'rules|regle|reglement|charte|regole|regolamento|reglas|normas|normativa|regler|regeln|regulamin|zasady|regel|правила|правило',
  announcements: 'announce|annonce|annunci|novita|anuncio|novedades|nyheter|meddelande|tillkannagivande|ogloszen|aktualnosci|ankundigung|neuigkeiten|aankondiging|mededeling|nieuws|news|объявлен|новост',
  support: 'support|ticket|help|aide|assistance|=sav|contact|aiuto|assistenza|supporto|ayuda|soporte|asistencia|hjalp|kundtjanst|pomoc|wsparcie|zglosze|hilfe|unterstutzung|kundendienst|ondersteuning|hulp|klantenservice|поддержк|помощ|тикет|обращени',
  faq: 'faq|questions|domande|preguntas|fragor|pytania|fragen|vragen|вопрос',
  voice: 'voice|vocal|vocaux|voce|vocale|vocali|de voz|canal de voz|=rost|rostkanal|rostchatt|glos|glosow|sprach|stimme|spraak|голос|войс',
  staff: 'staff|moderation|moderat|modo|admin|management|direction|gestion|moderazione|amministra|moderacion|administra|moderac|administrac|ekipa|verwaltung|moderatie|beheer|модерац|модератор|админ|персонал|стафф',
  owner: 'owner|founder|fondat|propriet|fundador|dueno|grundare|agare|wlasciciel|zalozyciel|grunder|inhaber|eigenaar|oprichter|владел|основател',
  member: 'member|membre|community|communaute|comunita|membri|comunidad|miembro|gemenskap|medlem|spolecznosc|czlon|gemeinschaft|mitglied|gemeenschap|leden|сообществ|участник|комьюнити',
  esports: 'esport|e-sport|player|joueur|giocator|squadra|jugador|equipo|spelare|gracz|druzyn|spieler|mannschaft|speler|киберспорт|игрок|команд|team',
  training: 'scrim|training|entrainement|practice|allenament|entrenamiento|traning|trening|ubung|oefen|тренировк',
  tournament: 'tournament|tournoi|torneo|turnering|turniej|turnier|toernooi|турнир',
  creator: 'creator|createur|stream|youtube|tiktok|twitch|creatore|creador|skapare|tworca|ersteller|maker|контент-мейкер|стрим|блогер|ютуб',
  media: 'media|clip|content|contenu|contenuto|contenido|innehall|tresc|inhalt|inhoud|медиа|клип|контент',
  premium: 'premium|vip|exclusi|esclusiv|exklusiv|ekskluzyw|exclusief|эксклюзив|премиум|вип',
  private: 'private|prive|privat|privato|privado|prywatn|priv|приватн|закрыт|личн',
  partner: 'partner|partenaire|sponsor|socio|patrocin|партнер|спонсор',
  shop: 'shop|boutique|store|negozio|tienda|butik|sklep|laden|winkel|магазин',
  agency: 'agency|agence|agenzia|agencia|byra|agencja|agentur|bureau|агентств',
  logs: '=log|=logs|mod-log|modlog|=journal|audit|=registro|=registros|loggar|=logi|protokoll|=логи|журнал',
  roles: '=role|=roles|=ruoli|=roller|=rola|=rollen|=роли|autorole|choix-des-roles|=choisis',
  hub: '=creer|=create|join-to-create|join to create|=crea|=crear|=skapa|=stworz|=utworz|=erstelle|=erstellen|=maak|aanmaken|=создать|=создай|➕|+',
  afk: 'afk|inactif|inattiv|inactiv|inaktiv|nieaktyw|inactief|афк',
  notification: 'notif|ping|alert|alerte|annonce|news|evenement|event|live|stream|giveaway|notifiche|avvisi|notificacion|avisos|avisering|notis|powiadomien|benachrichtigung|meldingen|уведомлен|оповещ|🔔',
  game: 'game|gaming|jeu|jeux|gioc|juego|jugador|spel|spiel|gracz|=gry|=gra|игр|fps|moba|battle|royale|valorant|fortnite|minecraft|league|lol|cs2|apex|rocket|fifa|overwatch|gta|rp|🎮',
  remove: 'supprim|retir|enlev|remove|delete|drop|rimuov|elimin|cancell|quita|borra|ta bort|radera|usun|wyrzuc|entfern|losch|verwijder|удал|убер',
  must: 'must|need|required|doit|besoin|obligatoire|important|deve|bisogno|necessario|debe|necesit|obligatorio|maste|behov|obligatorisk|musi|potrzeb|wymagan|muss|brauch|erforderlich|moet|nodig|verplicht|должен|нужно|обязательно|важно',
  friendly: 'friendly|convivial|chill|detendu|amichevol|rilassat|amigable|relajad|avslappnad|vanlig|przyjazn|luzn|freundlich|entspannt|locker|gezellig|ontspannen|дружелюб|расслаблен',
  serious: 'serious|professional|professionnel|strict|serieux|professionale|serio|profesional|professionell|seriös|seriositet|profesjonaln|powazn|ernst|professioneel|serieus|серьезн|профессионал',
  premiumTone: 'premium|high-end|haut de gamme|luxe|lusso|lujo|lyx|luksus|luxus|luxe|роскош|премиум',
  readOnly: 'read only|read-only|lecture seule|sola lettura|solo lectura|skrivskydd|tylko do odczytu|nur lesen|schreibgeschutzt|alleen lezen|только чтение',
  verification: 'verification|verifica|verificacion|verifiering|weryfikac|verifizierung|verificatie|верификац|проверк',
};

/*
 * Matching rules:
 *   "stem"    a word starting with it ("regle" -> règles, règlement)
 *   "=word"   that exact word ("=log" -> log, not logo)
 *   phrases, emoji and symbols ("start here", "➕") are found anywhere.
 */
const toMatcher = (entry) => {
  const exact = entry.startsWith('=');
  const word = fold(exact ? entry.slice(1) : entry).trim();

  if (/^[\p{L}\p{N}]+$/u.test(word)) {
    return exact ? { kind: 'exact', word } : { kind: 'prefix', word };
  }

  return { kind: 'phrase', word };
};

const LEXICON = Object.fromEntries(Object.entries(RAW).map(([concept, words]) => [
  concept,
  [...new Set(words.split('|').filter(Boolean))].map(toMatcher).filter((matcher) => matcher.word),
]));

const prepare = (text) => {
  const folded = fold(text);
  return { folded: ` ${folded.replace(/[\s_-]+/g, ' ')} `, tokens: folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean) };
};

const matches = (matcher, prepared) => {
  if (matcher.kind === 'exact') return prepared.tokens.includes(matcher.word);
  if (matcher.kind === 'prefix') return prepared.tokens.some((token) => token.startsWith(matcher.word));
  return prepared.folded.includes(matcher.word.replace(/[\s_-]+/g, ' '));
};

/**
 * Whether a text (a request, a channel or role name) mentions a concept.
 */
const mentions = (concept, text) => {
  const prepared = prepare(text);
  return (LEXICON[concept] || []).some((matcher) => matches(matcher, prepared));
};

/**
 * Concepts found in a text, in LEXICON order.
 */
const findConcepts = (text, concepts = Object.keys(LEXICON)) => {
  const prepared = prepare(text);
  return concepts.filter((concept) => (LEXICON[concept] || []).some((matcher) => matches(matcher, prepared)));
};

module.exports = {
  LEXICON,
  findConcepts,
  mentions,
};
