/*
 * Native Discord polls: Discord counts the votes and shows the results, so a
 * poll keeps working even when the bot is offline. Nothing is stored here.
 *
 * Limits set by Discord: question 300 characters, 2 to 10 answers of 55
 * characters, duration 1 hour to 32 days (768 hours).
 */

const MAX_QUESTION_LENGTH = 300;
const MAX_ANSWER_LENGTH = 55;
const MIN_ANSWERS = 2;
const MAX_ANSWERS = 10;
const MAX_DURATION_HOURS = 768;
const DEFAULT_DURATION_HOURS = 24;

// A leading unicode emoji becomes the answer's emoji: "🔥 Valorant".
const LEADING_EMOJI = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*)\s*/u;

const parseAnswer = (raw) => {
  const text = String(raw || '').trim();
  const match = text.match(LEADING_EMOJI);

  if (match && text.length > match[0].length) {
    return { text: text.slice(match[0].length).trim(), emoji: match[1] };
  }

  return { text, emoji: null };
};

/** Splits "A ; B ; C" (or "|" or new lines) into poll answers, with errors. */
const parseAnswers = (input) => {
  const errors = [];
  const seen = new Set();
  const answers = String(input || '')
    .split(/[;|\n]/)
    .map(parseAnswer)
    .filter((answer) => answer.text)
    .filter((answer) => {
      const key = answer.text.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });

  if (answers.length < MIN_ANSWERS) {
    errors.push(`Il faut au moins ${MIN_ANSWERS} choix différents, séparés par « ; » (ex : Oui ; Non).`);
  }

  if (answers.length > MAX_ANSWERS) {
    errors.push(`${MAX_ANSWERS} choix maximum (tu en as mis ${answers.length}).`);
  }

  const tooLong = answers.filter((answer) => answer.text.length > MAX_ANSWER_LENGTH);

  if (tooLong.length) {
    errors.push(`Chaque choix doit faire ${MAX_ANSWER_LENGTH} caractères maximum : ${tooLong.map((answer) => `« ${answer.text.slice(0, 20)}… »`).join(', ')}.`);
  }

  return { answers, errors };
};

const buildPollPayload = ({ question, answers, durationHours, multiple = false }) => {
  const hours = Number.isInteger(durationHours)
    ? Math.min(Math.max(durationHours, 1), MAX_DURATION_HOURS)
    : DEFAULT_DURATION_HOURS;

  return {
    question: { text: String(question || '').trim().slice(0, MAX_QUESTION_LENGTH) },
    answers: answers.map((answer) => (answer.emoji ? { text: answer.text, emoji: answer.emoji } : { text: answer.text })),
    duration: hours,
    allowMultiselect: Boolean(multiple),
  };
};

const formatDuration = (hours) => {
  if (hours % 24 === 0) {
    const days = hours / 24;
    return `${days} jour${days > 1 ? 's' : ''}`;
  }

  return `${hours} heure${hours > 1 ? 's' : ''}`;
};

module.exports = {
  DEFAULT_DURATION_HOURS,
  MAX_ANSWERS,
  MAX_DURATION_HOURS,
  MAX_QUESTION_LENGTH,
  buildPollPayload,
  formatDuration,
  parseAnswers,
};
