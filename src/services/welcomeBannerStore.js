const storage = require('./store');
const path = require('node:path');
const logger = require('../utils/logger');

/*
 * Welcome banners uploaded with /config bienvenue image: are kept by the bot
 * (DATA_DIR/welcome-banners/<guildId>.<ext>) and sent with each welcome, so
 * they never expire like a Discord attachment link does.
 */

const MAX_BYTES = 8 * 1024 * 1024;
const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };



const extensionOf = (attachment) => EXTENSIONS[String(attachment?.contentType || '').split(';')[0]]
  || (String(attachment?.name || '').match(/\.(png|jpe?g|gif|webp)$/i)?.[1] || '').toLowerCase().replace('jpeg', 'jpg')
  || null;

const removeWelcomeBanner = storage.removeBanner;

/**
 * Downloads an uploaded image and keeps it for this server.
 * Returns { file } or { error } (a French message for the user).
 */
const saveWelcomeBanner = async (guildId, attachment, fetchImpl = fetch) => {
  const extension = extensionOf(attachment);

  if (!extension) return { error: 'La bannière doit être une image PNG, JPG, GIF ou WEBP.' };
  if (attachment.size > MAX_BYTES) return { error: 'La bannière dépasse 8 Mo.' };

  try {
    if (!/^[0-9]{1,25}$/.test(guildId)) throw new Error('Serveur invalide.');
    const bytes = await require('../utils/download').download(attachment, { max: MAX_BYTES, transport: fetchImpl });
    const file = `${guildId}.${extension}`;
    storage.saveBanner(guildId, file, bytes);
    await storage.flush();

    logger.info('Welcome banner saved', { guildId, bytes: bytes.length });
    return { file };
  } catch (error) {
    logger.warn('Welcome banner could not be saved', { guildId, error: error.message });
    return { error: `La bannière n'a pas pu être enregistrée : ${error.message}` };
  }
};

/** Attachment for a stored banner, or null when the file is gone. */
const welcomeBannerAttachment = (file, id) => {
  const attachment = storage.banner(id, file);
  return attachment ? { attachment, name: 'welcome-banner' + path.extname(file) } : null;
};

module.exports = {
  removeWelcomeBanner,
  saveWelcomeBanner,
  welcomeBannerAttachment,
};
