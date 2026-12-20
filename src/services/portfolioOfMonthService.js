const { EmbedBuilder } = require('discord.js');
const config = require('../config');
const logger = require('../utils/logger');
const { getGuildBinding, listGuildSetupIds, readGuildSetup, updateGuildSetup } = require('./guildSetupStore');
const { STAR } = require('./starRatingService');

/*
 * Portfolio of the month: on the first day of each month, the post of the
 * previous month with the most stars in bindings.starChannelIds is shown in
 * bindings.portfolioOfMonthChannelId. The stars of the bot and of the author do
 * not count. If the bot was off that day, it catches up when it starts.
 */

const TIME_ZONE = 'Europe/Paris';
const POST_HOUR = 18;
const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const MAX_WINNERS = 3;
const running = new Set();

const dateParts = (timestamp) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
}).formatToParts(timestamp).map(({ type, value }) => [type, value]));

const monthKey = (timestamp) => {
  const { year, month } = dateParts(timestamp);
  return `${year}-${month}`;
};

const previousMonthKey = (timestamp) => {
  const { year, month } = dateParts(timestamp);
  return month === '01' ? `${Number(year) - 1}-12` : `${year}-${String(Number(month) - 1).padStart(2, '0')}`;
};

const monthName = (key) => new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  .format(new Date(`${key}-15T12:00:00Z`));

const countVotes = async (message) => {
  const reaction = message.reactions.cache.get(STAR);
  let votes = 0;
  let after;

  while (reaction) {
    const users = await reaction.users.fetch({ limit: 100, after });
    votes += [...users.values()].filter((user) => !user.bot && user.id !== message.author.id).length;

    if (users.size < 100) {
      break;
    }

    after = [...users.keys()].at(-1);
  }

  return votes;
};

/** Posts of that month with the most votes: one, or a few when they are equal. */
const findWinners = async (channels, month) => {
  const entries = [];

  for (const channel of channels) {
    let before;
    let batch;

    do {
      batch = [...(await channel.messages.fetch({ limit: 100, before })).values()]
        .sort((a, b) => b.createdTimestamp - a.createdTimestamp);

      for (const message of batch) {
        if (!message.author.bot && monthKey(message.createdTimestamp) === month) {
          entries.push({ message, votes: await countVotes(message) });
        }
      }

      before = batch.at(-1)?.id;
    } while (batch.length === 100 && monthKey(batch.at(-1).createdTimestamp) >= month);
  }

  const best = Math.max(0, ...entries.map((entry) => entry.votes));
  return best
    ? entries.filter((entry) => entry.votes === best)
      .sort((a, b) => a.message.createdTimestamp - b.message.createdTimestamp)
      .slice(0, MAX_WINNERS)
    : [];
};

const winnerEmbed = ({ message, votes }, month) => {
  const embed = new EmbedBuilder()
    .setColor(0xffd23f)
    .setTitle(`🏆 Portfolio of the month: ${monthName(month)}`)
    .setDescription([
      `Congratulations to <@${message.author.id}> with **${votes} ${votes === 1 ? 'star' : 'stars'}** ${STAR}`,
      message.content ? `>>> ${message.content.slice(0, 800)}` : null,
    ].filter(Boolean).join('\n\n'))
    .addFields({ name: 'See the work', value: `[Open the post](${message.url})` }, { name: 'Your turn', value: `Share your work in <#${message.channelId}> to win next month.` })
    .setThumbnail(message.author.displayAvatarURL())
    .setFooter({ text: config.branding.name });
  const image = [...message.attachments.values()].find((file) => file.contentType?.startsWith('image/'));
  return image ? embed.setImage(image.url) : embed;
};

const runPortfolioOfMonth = async (guild, now = Date.now()) => {
  const channel = guild.channels.cache.get(getGuildBinding(guild.id, 'portfolioOfMonthChannelId'));
  const sources = (getGuildBinding(guild.id, 'starChannelIds') || []).map((id) => guild.channels.cache.get(id)).filter(Boolean);
  const { day, hour } = dateParts(now);
  const month = previousMonthKey(now);

  if (!channel || !sources.length || running.has(guild.id) || (day === '01' && Number(hour) < POST_HOUR)
    || readGuildSetup(guild.id)?.portfolioOfMonthDone === month) {
    return false;
  }

  running.add(guild.id);

  try {
    const winners = await findWinners(sources, month);

    if (winners.length) {
      const ids = [...new Set(winners.map(({ message }) => message.author.id))];
      await channel.send({
        content: ids.map((id) => `<@${id}>`).join(' '),
        embeds: winners.map((winner) => winnerEmbed(winner, month)),
        allowedMentions: { users: ids },
      });
    }

    // Saved after the post: a failure is tried again at the next check.
    updateGuildSetup(guild.id, (setup) => ({ ...setup, portfolioOfMonthDone: month }));
    logger.info('Portfolio of the month checked', { guildId: guild.id, month, winners: winners.length });
    return winners.length > 0;
  } finally {
    running.delete(guild.id);
  }
};

const startPortfolioOfMonth = (client) => {
  const checkAll = () => listGuildSetupIds().forEach((guildId) => {
    const guild = client.guilds.cache.get(guildId);

    if (guild) {
      runPortfolioOfMonth(guild).catch((error) => {
        logger.error('Portfolio of the month failed', { guildId, error: error.message });
      });
    }
  });

  checkAll();
  setInterval(checkAll, CHECK_INTERVAL_MS).unref?.();
};

module.exports = { findWinners, monthKey, runPortfolioOfMonth, startPortfolioOfMonth };
