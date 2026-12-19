const { PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');

const formatUptime = (uptimeMs) => {
  const totalSeconds = Math.floor(uptimeMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return `${days} j ${hours} h ${minutes} min ${seconds} s`;
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Voir si le bot est en ligne et sa latence.')
    // Hidden from members: only admins see it (and only owners can run it).
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  async execute(interaction) {
    const ping = Math.max(0, Math.round(interaction.client.ws.ping));
    const uptime = formatUptime(process.uptime() * 1000);

    await interaction.reply({
      content: [
        `**${interaction.client.user?.username || 'Bot'} : en ligne**`,
        `Latence : ${ping} ms`,
        `En ligne depuis : ${uptime}`,
      ].join('\n'),
    });
  },
};
