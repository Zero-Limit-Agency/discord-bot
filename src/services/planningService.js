const { EmbedBuilder } = require('discord.js');

/*
 * Weekly planning post (/planning): the uploaded picture or file, the week's
 * dates, the server's planning role and the server's color. The texts can be
 * changed per server with /planning-config (title) or per post (message).
 */

const DAY = 24 * 60 * 60 * 1000;
const DEFAULT_TITLE = '🗓️ Planning de la semaine ({semaine})';
const UPDATE_TITLE = '📢 Planning mis à jour ({semaine})';
const DEFAULT_TEXT = 'Le **planning de la semaine** est tombé 🩷\nNe ratez aucun match, live ou événement de la team !';
const UPDATE_TEXT = 'Le **planning de la semaine** a été modifié 🩷\nPensez à vérifier la nouvelle version ci-dessous ✅';
const STYLES = ['texte', 'embed'];
// Discord drops an empty line right after a heading: an invisible character keeps it.
const BLANK_LINE = '\u200b';

const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());

/**
 * Monday of the planning week. Without a date: this week, or next week from
 * Saturday on (a planning posted on the weekend is for the coming week).
 * "02.11", "2/11" or "02-11" picks that day's week; a date more than about
 * six months in the past means next year.
 */
const planningWeek = (now = new Date(), text = '') => {
  const parts = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris' }).format(now).split('/').map(Number);
  now = new Date(parts[2], parts[1] - 1, parts[0], 12);
  let day = startOfDay(now);
  const match = String(text || '').trim().match(/^(\d{1,2})\s*[./-]\s*(\d{1,2})(?:\s*[./-]\s*(\d{2,4}))?$/);

  if (text && !match) {
    return null;
  }

  if (match) {
    const [, d, m, y] = match.map(Number);
    let year = y ? (y < 100 ? 2000 + y : y) : now.getFullYear();
    day = new Date(year, m - 1, d);

    if (day.getMonth() !== m - 1 || day.getDate() !== d) {
      return null;
    }

    if (!y && day < new Date(now.getTime() - 180 * DAY)) {
      year += 1;
      day = new Date(year, m - 1, d);
    }
  } else if ([0, 6].includes(day.getDay())) {
    day = new Date(day.getTime() + (day.getDay() === 6 ? 2 : 1) * DAY);
  }

  const monday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - ((day.getDay() + 6) % 7));
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  return { start: monday, end: sunday };
};

const pad = (n) => String(n).padStart(2, '0');
const formatDay = (date) => `${pad(date.getDate())}.${pad(date.getMonth() + 1)}`;
const formatWeek = (week) => `${formatDay(week.start)} / ${formatDay(week.end)}`;

const isImage = (attachment) => /^image\//.test(attachment?.contentType || '')
  || /\.(png|jpe?g|gif|webp)$/i.test(attachment?.name || '');

/** Safe file name for attachment:// links. */
const fileName = (attachment) => {
  const name = String(attachment?.name || 'planning').replace(/[^\w.-]+/g, '_').slice(-80);
  return name.includes('.') ? name : `${name}.png`;
};

/**
 * Message payload for the planning. `style` "embed" puts the picture inside
 * the server-colored embed; "texte" is a plain message with the file below.
 * The role is pinged in the message text (mentions in embeds never ping).
 */
const buildPlanningPayload = ({ attachment, week, roleId, update = false, title, updateTitle, text, style = 'texte', branding, logo = { url: branding?.logoUrl, files: [] } }) => {
  const heading = (update ? updateTitle || UPDATE_TITLE : title || DEFAULT_TITLE).replace(/\{semaine\}/gi, formatWeek(week)).slice(0, 256);
  const body = (text || (update ? UPDATE_TEXT : DEFAULT_TEXT)).slice(0, 3500);
  const name = fileName(attachment);
  const files = [{ attachment: attachment.url, name }];
  const ping = roleId ? `<@&${roleId}>` : '';
  const allowedMentions = { parse: [], roles: roleId ? [roleId] : [] };

  if (style === 'texte') {
    return {
      // # Title / (blank) / @role / (blank) / text
      content: [`# ${heading}`, BLANK_LINE, ...(ping ? [ping, ''] : []), body].join('\n'),
      files,
      allowedMentions,
    };
  }

  const embed = new EmbedBuilder()
    .setColor(branding.color)
    .setTitle(heading)
    .setDescription(body)
    .setFooter({ text: branding.footer, ...(logo.url ? { iconURL: logo.url } : {}) });

  if (isImage(attachment)) {
    embed.setImage(`attachment://${name}`);
  }

  return { content: ping || undefined, embeds: [embed], files: [...files, ...logo.files], allowedMentions };
};

module.exports = {
  DEFAULT_TITLE,
  UPDATE_TITLE,
  STYLES,
  buildPlanningPayload,
  formatWeek,
  isImage,
  planningWeek,
};
