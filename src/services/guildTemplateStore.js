const storage = require('./store');

/*
 * The source template a server was last modified from, when it is not a
 * template file anymore (for example after an AI edit with /server modifier).
 * The next modification starts from it, so changes add up instead of being
 * lost. A full /server setup clears it.
 */

const readGuildTemplate = id => storage.get(id, 'guild-templates');
const saveGuildTemplate = (id, template) => {
  if (!/^[0-9]{5,25}$/.test(id)) return false;
  storage.put(id, 'guild-templates', template);
  return true;
};
const deleteGuildTemplate = id => saveGuildTemplate(id, null);

module.exports = {
  deleteGuildTemplate,
  readGuildTemplate,
  saveGuildTemplate,
};
