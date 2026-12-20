/*
 * Offline checks for /sondage (native Discord polls). No Discord API calls.
 */
process.env.NODE_ENV = 'production';

const { PermissionFlagsBits } = require('discord.js');
const { buildPollPayload, formatDuration, parseAnswers } = require('../src/services/pollService');

const results = [];

const check = async (label, fn) => {
  try {
    await fn();
    results.push({ label, ok: true });
    console.log(`[PASS] ${label}`);
  } catch (error) {
    results.push({ label, ok: false });
    console.error(`[FAIL] ${label}: ${error.message}`);
  }
};

const assert = (condition, message) => {
  if (!condition) {
    throw new Error(message);
  }
};

const makeInteraction = ({ choix, permissions = () => true, sendError = null, role = null }) => {
  const replies = [];
  const sent = [];
  const channel = {
    id: 'c1',
    permissionsFor: () => ({ has: permissions }),
    send: async (payload) => {
      if (sendError) {
        throw new Error(sendError);
      }
      sent.push(payload);
      return { url: 'https://discord.com/channels/1/c1/m1' };
    },
  };
  return {
    replies,
    sent,
    guildId: '1',
    guild: { members: { me: {} } },
    user: { id: '42' },
    channel,
    options: {
      getString: (name) => ({ question: 'Quel jeu ce soir ?', choix }[name] ?? null),
      getInteger: (name) => (name === 'duree' ? 48 : null),
      getBoolean: () => true,
      getChannel: () => null,
      getRole: () => role,
    },
    reply: async (payload) => { replies.push(payload); },
  };
};

const main = async () => {
  await check('answers are split on ; | and new lines, deduplicated, with leading emoji', async () => {
    const { answers, errors } = parseAnswers('🔥 Valorant ; CS2 | valorant\n⚽ EA FC ;  ');
    assert(!errors.length, errors.join());
    assert(answers.length === 3, JSON.stringify(answers));
    assert(answers[0].emoji === '🔥' && answers[0].text === 'Valorant', JSON.stringify(answers[0]));
    assert(answers[1].emoji === null && answers[2].emoji === '⚽', JSON.stringify(answers));
  });

  await check('Discord limits are enforced (2 to 10 answers, 55 characters)', async () => {
    assert(parseAnswers('Seul').errors.length === 1, 'single answer accepted');
    assert(parseAnswers(Array.from({ length: 11 }, (_, i) => `C${i}`).join(';')).errors.length === 1, '11 answers accepted');
    assert(parseAnswers(`Oui ; ${'x'.repeat(56)}`).errors.length === 1, 'long answer accepted');
  });

  await check('payload clamps the duration and formats answers for Discord', async () => {
    const payload = buildPollPayload({ question: ' Q ', answers: parseAnswers('🔥 A ; B').answers, durationHours: 9999, multiple: true });
    assert(payload.question.text === 'Q' && payload.duration === 768 && payload.allowMultiselect === true, JSON.stringify(payload));
    assert(payload.answers[0].emoji === '🔥' && !('emoji' in payload.answers[1]), JSON.stringify(payload.answers));
    assert(buildPollPayload({ question: 'Q', answers: [] }).duration === 24, 'default duration');
    assert(formatDuration(48) === '2 jours' && formatDuration(5) === '5 heures', 'duration text');
  });

  const command = require('../src/commands/poll');

  await check('/sondage posts a native poll and mentions the role', async () => {
    const interaction = makeInteraction({ choix: 'Oui ; Non', role: { id: 'r1', mentionable: true } });
    await command.execute(interaction);
    assert(interaction.sent.length === 1, 'nothing sent');
    const payload = interaction.sent[0];
    assert(payload.poll.answers.length === 2 && payload.poll.duration === 48, JSON.stringify(payload.poll));
    assert(payload.content === '<@&r1>' && payload.allowedMentions.roles[0] === 'r1', 'role mention missing');
    assert(/Sondage publié/.test(interaction.replies[0].content), interaction.replies[0].content);
  });

  await check('/sondage refuses bad answers, missing permissions and reports send errors', async () => {
    const bad = makeInteraction({ choix: 'Oui' });
    await command.execute(bad);
    assert(bad.sent.length === 0 && /non publié/.test(bad.replies[0].content), 'bad answers posted');

    const noPerm = makeInteraction({ choix: 'Oui ; Non', permissions: (flag) => flag !== PermissionFlagsBits.SendPolls });
    await command.execute(noPerm);
    assert(noPerm.sent.length === 0 && /Créer des sondages/.test(noPerm.replies[0].content), 'missing permission not reported');

    const failing = makeInteraction({ choix: 'Oui ; Non', sendError: 'Missing Access' });
    await command.execute(failing);
    assert(/Missing Access/.test(failing.replies[0].content), 'send error not reported');
  });

  const failed = results.filter((result) => !result.ok);
  console.log(`\n${results.length - failed.length}/${results.length} poll checks passed.`);

  if (failed.length) {
    process.exitCode = 1;
  }
};

main().catch((error) => {
  console.error(`[FAIL] verify-polls: ${error.stack || error.message}`);
  process.exitCode = 1;
});
