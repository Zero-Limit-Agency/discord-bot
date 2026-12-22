const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType } = require('discord.js');
const { isBotOwner } = require('../../utils/permissions');
const { describeGuildData, eraseBlocker, eraseGuildData } = require('../../services/guildDataService');
const { CONFIRM_TIMEOUT_MS, ephemeral } = require('./shared');

const IDS = ['server-forget:confirm', 'server-forget:cancel'];

/** /server oublier: deletes what the bot stores about a server, even one it has left. */
const handleForget = async (interaction) => {
  if (!isBotOwner(interaction.user.id)) {
    await interaction.reply({ content: 'Commande réservée au propriétaire du bot.', ...ephemeral });
    return;
  }

  const guildId = interaction.options.getString('serveur')?.trim() || interaction.guildId;
  const guild = interaction.client.guilds.cache.get(guildId);
  const blocker = eraseBlocker(guildId, Boolean(guild));

  if (blocker) {
    await interaction.reply({ content: blocker, ...ephemeral });
    return;
  }

  const label = guild ? `**${guild.name}** (${guildId})` : `le serveur ${guildId}, que le bot a quitté`;
  const found = describeGuildData(guildId);

  if (!found.length) {
    await interaction.reply({ content: `Le bot ne garde aucune donnée sur ${label}.`, ...ephemeral });
    return;
  }

  const message = await interaction.reply({
    content: [
      `⚠️ **Supprimer les données gardées sur ${label} ?** C'est **définitif**.`,
      '',
      ...found.map((line) => `🗑️ ${line}`),
      '',
      'Les salons, rôles et messages Discord ne changent pas.',
      ...(guild ? ['Les tickets, la bienvenue, les compteurs et les vocaux temporaires **s\'arrêteront** sur ce serveur.'] : []),
    ].join('\n'),
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(IDS[0]).setLabel('Supprimer les données').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(IDS[1]).setLabel('Annuler').setStyle(ButtonStyle.Secondary),
    )],
    ...ephemeral,
    withResponse: true,
  }).then((response) => response.resource?.message || interaction.fetchReply());

  const button = await message.awaitMessageComponent({
    componentType: ComponentType.Button,
    filter: (component) => component.user.id === interaction.user.id && IDS.includes(component.customId),
    time: CONFIRM_TIMEOUT_MS,
  }).catch(() => null);

  if (button?.customId !== IDS[0]) {
    const content = button ? 'Annulé, rien n\'a été supprimé.' : 'Temps écoulé, rien n\'a été supprimé.';
    await (button || { update: (payload) => interaction.editReply(payload) }).update({ content, components: [] });
    return;
  }

  await button.deferUpdate();

  try {
    await eraseGuildData(guildId, interaction.client.guilds.cache.has(guildId));
    await interaction.editReply({
      content: [
        `✅ Les données gardées par le bot sur ${label} sont supprimées.`,
        'À supprimer à la main si le client le demande : les transcriptions envoyées dans ses salons, les sauvegardes que le bot t\'a envoyées en message privé, et tes copies sur ton PC.',
      ].join('\n'),
      components: [],
    });
  } catch (error) {
    await interaction.editReply({ content: `⚠️ Suppression incomplète : ${error.message}\nRelance la commande.`, components: [] });
  }
};

module.exports = { handleForget };
