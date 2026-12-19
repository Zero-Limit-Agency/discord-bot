const config = require('../config');

/*
 * The "home" server is GUILD_ID: the bot owner's own server. Settings that
 * come from the .env (welcome/status/socials channels, staff roles, site
 * status, social feeds) apply to it only, never to client servers.
 * Without GUILD_ID, a single-server install keeps working: every guild is
 * treated as home.
 */
const isHomeGuild = (guildId) => !config.guildId || String(guildId || '') === config.guildId;

module.exports = { isHomeGuild };
