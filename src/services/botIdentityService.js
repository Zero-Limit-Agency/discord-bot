const logger = require('../utils/logger');

/*
 * The bot as a MEMBER of one server: the name and avatar shown next to its
 * messages and in the member list, and the banner of its profile. Discord
 * stores them per server, so nothing is saved here and the other servers
 * never change.
 *
 * Not to be confused with guildBranding.js, which styles the embeds.
 */

const MAX_NAME_LENGTH = 32;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

const validateImageAttachment = (attachment, label) => {
  const type = String(attachment?.contentType || '').split(';')[0].trim().toLowerCase();

  if (!IMAGE_TYPES.includes(type)) {
    return `${label} : il faut une image PNG, JPG, WEBP ou GIF.`;
  }

  if (attachment.size > MAX_IMAGE_BYTES) {
    return `${label} : l'image est trop lourde (8 Mo maximum).`;
  }

  return null;
};

const explainFailure = (error) => {
  const details = `${error?.message || ''} ${JSON.stringify(error?.rawError || {})}`;

  if (/RATE_LIMIT|too fast|too many/i.test(details)) {
    return 'Discord limite les changements de profil trop rapprochés. Réessaie dans quelques minutes.';
  }

  if (error?.code === 50013) {
    return 'Il manque au bot la permission **Changer de pseudo** sur ce serveur.';
  }

  return `Discord a refusé le changement : ${error?.message || 'erreur inconnue'}`;
};

/**
 * The role Discord created for the bot follows its name on this server.
 * Discord only allows it when the bot has another role above that one.
 * Returns null (nothing to rename) or { ok, name }.
 */
const renameBotRole = async (guild, name, reason) => {
  const me = guild.members.me;
  const role = me?.roles?.botRole;
  const roleName = name || me?.user?.username;

  if (!role || !roleName || role.name === roleName) {
    return null;
  }

  try {
    await role.edit({ name: roleName, reason });
    logger.info('Bot role renamed', { guildId: guild.id, roleId: role.id });
    return { ok: true, name: roleName };
  } catch (error) {
    logger.warn('Bot role could not be renamed', { guildId: guild.id, roleId: role.id, error: error.message });
    return { ok: false, name: roleName };
  }
};

/**
 * Changes the bot's name, avatar and/or banner on this server only.
 * undefined leaves a value as it is, null goes back to the bot's global one.
 * A name change also renames the bot's own role (result.role).
 */
const updateBotIdentity = async (guild, { name, avatar, banner, reason } = {}) => {
  const changes = {};

  if (name !== undefined) changes.nick = name;
  if (avatar !== undefined) changes.avatar = avatar;
  if (banner !== undefined) changes.banner = banner;

  if (!Object.keys(changes).length) {
    return { ok: false, error: 'Aucun changement demandé.' };
  }

  try {
    await guild.members.editMe({ ...changes, reason });
    logger.info('Bot identity changed on server', { guildId: guild.id, fields: Object.keys(changes) });
  } catch (error) {
    logger.warn('Bot identity could not be changed', { guildId: guild.id, error: error.message });
    return { ok: false, error: explainFailure(error) };
  }

  return { ok: true, role: name === undefined ? null : await renameBotRole(guild, name, reason) };
};

module.exports = {
  MAX_NAME_LENGTH,
  updateBotIdentity,
  validateImageAttachment,
};
