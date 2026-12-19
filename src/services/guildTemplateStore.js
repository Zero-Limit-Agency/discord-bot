const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const logger = require('../utils/logger');

/*
 * The source template a server was last modified from, when it is not a
 * template file anymore (for example after an AI edit with /server modifier).
 * The next modification starts from it, so changes add up instead of being
 * lost. A full /server setup clears it.
 */

const getDirectoryPath = () => path.join(config.dataDir, 'guild-templates');
const isSafeGuildId = (guildId) => /^[0-9]{5,25}$/.test(String(guildId || ''));
const getFilePath = (guildId) => path.join(getDirectoryPath(), `${guildId}.json`);

const readGuildTemplate = (guildId) => {
  if (!isSafeGuildId(guildId) || !fs.existsSync(getFilePath(guildId))) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(getFilePath(guildId), 'utf8'));
  } catch (error) {
    logger.error('Guild template is unreadable', { guildId, error: error.message });
    return null;
  }
};

const saveGuildTemplate = (guildId, template) => {
  if (!isSafeGuildId(guildId)) {
    return false;
  }

  fs.mkdirSync(getDirectoryPath(), { recursive: true });
  const temporaryPath = `${getFilePath(guildId)}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(template, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryPath, getFilePath(guildId));
  return true;
};

const deleteGuildTemplate = (guildId) => {
  if (isSafeGuildId(guildId) && fs.existsSync(getFilePath(guildId))) {
    fs.unlinkSync(getFilePath(guildId));
  }
};

module.exports = {
  deleteGuildTemplate,
  readGuildTemplate,
  saveGuildTemplate,
};
