const { PermissionFlagsBits } = require('discord.js');

module.exports = (guild, channel) => Boolean(channel && (!channel.guildId || channel.guildId === guild.id)
  && channel.permissionsFor?.(guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel) === false);
