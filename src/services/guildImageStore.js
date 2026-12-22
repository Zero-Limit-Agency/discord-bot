const path = require('node:path');
const logger = require('../utils/logger');
const storage = require('./store');

/*
 * Images uploaded for a server (welcome banner, logo). The bot keeps the file
 * itself and sends it with its messages: the link of an uploaded file stops
 * working after a while.
 */

const MB = 1024 * 1024;
const KINDS = {
  'welcome-banners': { label: 'La bannière', name: 'welcome-banner', max: 8 * MB },
  // Sent with every welcome and announcement: kept small.
  logos: { label: 'Le logo', name: 'server-logo', max: 2 * MB },
};
const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

const extensionOf = (attachment) => EXTENSIONS[String(attachment?.contentType || '').split(';')[0]]
  || (String(attachment?.name || '').match(/\.(png|jpe?g|gif|webp)$/i)?.[1] || '').toLowerCase().replace('jpeg', 'jpg')
  || null;

/** Links to files uploaded on Discord expire: they cannot be kept in the settings. */
const isExpiringLink = (value) => /^https?:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\/(ephemeral-)?attachments\//i.test(String(value || ''));
const EXPIRING_LINK_ERROR = 'Ce lien Discord expire au bout de quelques heures. Envoie plutôt l\'image comme fichier.';

/**
 * Downloads an uploaded image and keeps it for this server.
 * Returns { file } or { error } (a French message for the user).
 */
const saveGuildImage = async (kind, guildId, attachment, fetchImpl = fetch) => {
  const { label, max } = KINDS[kind];
  const extension = extensionOf(attachment);

  if (!extension) return { error: `${label} doit être une image PNG, JPG, GIF ou WEBP.` };
  if (attachment.size > max) return { error: `${label} dépasse ${max / MB} Mo.` };

  try {
    if (!/^[0-9]{1,25}$/.test(guildId)) throw new Error('Serveur invalide.');
    const bytes = await require('../utils/download').download(attachment, { max, transport: fetchImpl });
    const file = `${guildId}.${extension}`;
    storage.saveImage(kind, guildId, file, bytes);
    await storage.flush(guildId);

    logger.info('Server image saved', { guildId, kind, bytes: bytes.length });
    return { file };
  } catch (error) {
    logger.warn('Server image could not be saved', { guildId, kind, error: error.message });
    return { error: `${label} n'a pas pu être enregistré${kind === 'logos' ? '' : 'e'} : ${error.message}` };
  }
};

/** Attachment for a stored image, or null when the file is gone. */
const guildImageAttachment = (kind, guildId, file) => {
  const attachment = file ? storage.image(kind, guildId, file) : null;
  return attachment ? { attachment, name: KINDS[kind].name + path.extname(file) } : null;
};

module.exports = {
  EXPIRING_LINK_ERROR,
  guildImageAttachment,
  isExpiringLink,
  removeGuildImage: storage.removeImage,
  saveGuildImage,
};
