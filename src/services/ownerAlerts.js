const config = require('../config');
const logger = require('../utils/logger');

/*
 * Private message to the bot's owner when a feature stops working on a
 * server. It listens to the log: each entry below is the exact text of a
 * warning or an error, with what the owner reads instead.
 * The same problem on the same server is only sent once every 6 hours, and
 * problems happening together share one message.
 */

const PROBLEMS = {
  'Ticket button without settings': '🎫 Tickets : le bouton est là, mais les réglages du serveur sont introuvables',
  'Ticket creation failed': '🎫 Tickets : impossible d\'ouvrir un ticket',
  'Ticket transcript failed': '🎫 Tickets : la transcription n\'a pas pu être enregistrée',
  'Ticket log could not be posted': '🎫 Tickets : le journal des tickets ne s\'écrit plus',
  'Ticket channel could not be deleted': '🎫 Tickets : un ticket fermé n\'a pas pu être supprimé',
  'Component interaction failed': '🔘 Un bouton ou un menu ne répond pas',
  'Panneau indisponible': '🔘 Le panneau de réglages ou de planning ne répond pas',
  'Role panel update failed': '🎭 Menu de rôles : impossible de donner ou retirer un rôle',
  'Welcome channel not found or not text-based': '👋 Bienvenue : le salon est introuvable',
  'Missing permissions for welcome message': '👋 Bienvenue : le bot ne peut pas écrire dans le salon',
  'Failed to send welcome message': '👋 Bienvenue : le message n\'est pas parti',
  'Member role not found or above the bot': '🛂 Règlement : le rôle à donner est introuvable ou placé au-dessus du bot',
  'Member role could not be given': '🛂 Règlement : le rôle n\'a pas pu être donné',
  'Temporary voice channel creation failed': '🔊 Vocaux temporaires : impossible de créer un salon',
  'Voice state handling failed': '🔊 Vocaux temporaires : erreur',
  'Counter channel rename failed': '🔢 Compteur : le salon ne se met plus à jour',
  'Counter refresh failed': '🔢 Compteur : erreur',
  'Logs channel not found': '📋 Logs : le salon est introuvable',
  'Server log could not be posted': '📋 Logs : impossible d\'écrire dans le salon',
  'Automatic reaction failed': '❤️ Réactions automatiques : impossible de réagir',
  'Message could not be published automatically': '📣 Publication automatique : une annonce n\'a pas été publiée',
  'Planning could not be posted': '🗓️ Planning : la publication a échoué',
  'Status channel not found or not manageable': '🌐 Statut du site : le salon est introuvable ou bloqué',
  'YouTube notification channel is missing or not writable': '📺 YouTube : le salon est introuvable ou bloqué',
  'YouTube announcement failed': '📺 YouTube : une vidéo n\'a pas été annoncée',
  'Spammer could not be muted': '🛡️ Anti-spam : impossible de rendre muet un spammeur',
  'Guild setup could not be updated': '💾 Les réglages du serveur n\'ont pas pu être enregistrés',
  'Guild profile could not be saved': '💾 La personnalisation n\'a pas pu être enregistrée',
  'Shared storage save refused': '💾 Un réglage n\'a pas été enregistré',
  'Shared storage unreachable': '💾 Supabase ne répond plus : le bot continue avec les réglages en mémoire. Ne le redémarre pas avant son retour',
  'Failed to register slash commands on servers': '⚙️ Les commandes n\'ont pas pu être installées',
  'Slash commands could not be registered on server': '⚙️ Les commandes n\'ont pas pu être installées',
  'Unhandled promise rejection': '⚙️ Erreur inattendue du bot',
  'Uncaught exception': '⚙️ Erreur grave du bot : redémarre-le si quelque chose ne répond plus',
};

// A member who already left or a message already deleted is not a failure.
const HARMLESS = /unknown (member|message|interaction|user)|interaction has already been acknowledged/i;
const REASONS = [
  [/missing permissions/i, 'il manque une permission au bot, ou son rôle est trop bas'],
  [/missing access/i, 'le bot ne voit pas ce salon'],
  [/maximum number of (server|guild) channels|maximum number of channels/i, 'le nombre maximum de salons est atteint'],
  [/cannot send messages to this user/i, 'les messages privés sont fermés'],
];

const GROUP_MS = 30000;
const REPEAT_MS = 6 * 60 * 60 * 1000;
const MAX_LINES = 12;

const explain = (error) => {
  const text = String(error || '').trim();
  if (!text) return '';
  return ` (${REASONS.find(([pattern]) => pattern.test(text))?.[1] || text.replace(/[`*_~|<>@\r\n]+/g, ' ').slice(0, 150)})`;
};

const createOwnerAlerts = (client, { groupMs = GROUP_MS, repeatMs = REPEAT_MS } = {}) => {
  const sentAt = new Map();
  let waiting = [];
  let timer = null;

  const send = async () => {
    timer = null;
    const lines = waiting;
    waiting = [];
    const ownerId = config.botOwnerIds[0];
    if (!ownerId || !lines.length) return;

    try {
      const owner = await client.users.fetch(ownerId);
      const extra = lines.length - MAX_LINES;
      await owner.send({
        content: ['⚠️ **Le bot a rencontré un problème**', ...lines.slice(0, MAX_LINES), ...(extra > 0 ? [`… et ${extra} autre${extra > 1 ? 's' : ''}.`] : [])]
          .join('\n').slice(0, 2000),
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      // Not in PROBLEMS: an alert that fails never causes another alert.
      logger.warn('Owner alert could not be delivered', { error: error.message });
    }
  };

  const onLog = (level, message, meta = {}) => {
    if (level === 'INFO' || !Object.hasOwn(PROBLEMS, message) || HARMLESS.test(meta.error || '')) return;

    const key = `${meta.guildId || ''}:${message}`;
    const now = Date.now();
    if (now - (sentAt.get(key) ?? -Infinity) < repeatMs) return;
    for (const [old, at] of sentAt) if (now - at >= repeatMs) sentAt.delete(old);
    sentAt.set(key, now);

    const guild = meta.guildId ? client.guilds.cache.get(meta.guildId) : null;
    const where = meta.guildId ? `**${guild?.name || meta.guildId}** · ` : '';
    waiting.push(`${where}${PROBLEMS[message]}${meta.channelId && guild ? ` <#${meta.channelId}>` : ''}${explain(meta.error)}`);
    if (!timer) {
      timer = setTimeout(send, groupMs);
      timer.unref?.();
    }
  };

  return { onLog };
};

const startOwnerAlerts = (client) => {
  if (!config.ownerAlerts || !config.botOwnerIds.length) {
    logger.info('Owner alerts disabled', { reason: config.ownerAlerts ? 'BOT_OWNER_IDS is empty' : 'OWNER_ALERTS=false' });
    return;
  }

  logger.listen(createOwnerAlerts(client).onLog);
  logger.info('Owner alerts started');
};

module.exports = { PROBLEMS, createOwnerAlerts, startOwnerAlerts };
