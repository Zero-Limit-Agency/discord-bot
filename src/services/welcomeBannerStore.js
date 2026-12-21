const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const logger = require('../utils/logger');

/*
 * Welcome banners uploaded with /config bienvenue image: are kept by the bot
 * (DATA_DIR/welcome-banners/<guildId>.<ext>) and sent with each welcome, so
 * they never expire like a Discord attachment link does.
 */

const MAX_BYTES = 8 * 1024 * 1024;
const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

const directory = () => path.join(config.dataDir, 'welcome-banners');
const bannerPath = (file) => path.join(directory(), path.basename(String(file || '')));

const extensionOf = (attachment) => EXTENSIONS[String(attachment?.contentType || '').split(';')[0]]
  || (String(attachment?.name || '').match(/\.(png|jpe?g|gif|webp)$/i)?.[1] || '').toLowerCase().replace('jpeg', 'jpg')
  || null;

const removeWelcomeBanner = (guildId) => {
  if (!fs.existsSync(directory())) return;
  fs.readdirSync(directory())
    .filter((file) => file.startsWith(`${guildId}.`))
    .forEach((file) => fs.rmSync(path.join(directory(), file), { force: true }));
};

/**
 * Downloads an uploaded image and keeps it for this server.
 * Returns { file } or { error } (a French message for the user).
 */
const saveWelcomeBanner = async (guildId, attachment, fetchImpl = fetch) => {
  const extension = extensionOf(attachment);

  if (!extension) return { error: 'La bannière doit être une image PNG, JPG, GIF ou WEBP.' };
  if (attachment.size > MAX_BYTES) return { error: 'La bannière dépasse 8 Mo.' };

  try {
    const response = await fetchImpl(attachment.url);
    if (!response.ok) return { error: `Discord n'a pas donné l'image (${response.status}).` };
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_BYTES) return { error: 'La bannière dépasse 8 Mo.' };

    const file = `${guildId}.${extension}`;
    fs.mkdirSync(directory(), { recursive: true });
    removeWelcomeBanner(guildId);
    fs.writeFileSync(bannerPath(file), bytes);
    logger.info('Welcome banner saved', { guildId, bytes: bytes.length });
    return { file };
  } catch (error) {
    logger.warn('Welcome banner could not be saved', { guildId, error: error.message });
    return { error: `La bannière n'a pas pu être enregistrée : ${error.message}` };
  }
};

/** Attachment for a stored banner, or null when the file is gone. */
const welcomeBannerAttachment = (file) => {
  if (!file || !fs.existsSync(bannerPath(file))) return null;
  return { attachment: bannerPath(file), name: `welcome-banner${path.extname(file)}` };
};

module.exports = {
  removeWelcomeBanner,
  saveWelcomeBanner,
  welcomeBannerAttachment,
};
