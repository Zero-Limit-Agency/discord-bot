const {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const logger = require('../utils/logger');
const { fetchYoutubeVideos, resolveYoutubeChannelId } = require('../services/youtubeFeed');
const { listGuildSubscriptions, removeSubscription, saveSubscription } = require('../services/youtubeStore');
const { createYoutubeVideoMessage } = require('../embeds/youtubeVideoEmbed');

/*
 * /youtube: announces the new videos and Shorts of YouTube channels in a
 * channel of this server. Free (public RSS feed, no API key). The bot must
 * be online for the announcements.
 */

const ephemeral = { flags: MessageFlags.Ephemeral };
const textChannelTypes = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

const missingPermissions = (channel) => {
  const permissions = channel.permissionsFor(channel.guild.members.me);
  return [
    ['ViewChannel', 'voir le salon'],
    ['SendMessages', 'envoyer des messages'],
    ['EmbedLinks', 'intégrer des liens'],
  ].filter(([flag]) => !permissions?.has(PermissionFlagsBits[flag])).map(([, label]) => label);
};

const handleAdd = async (interaction) => {
  const input = interaction.options.getString('chaine', true);
  const channel = interaction.options.getChannel('salon', true);
  const role = interaction.options.getRole('mention');
  await interaction.deferReply(ephemeral);

  const missing = missingPermissions(channel);

  if (missing.length) {
    await interaction.editReply(`Le bot ne peut pas poster dans ${channel} : il lui manque ${missing.join(', ')}.`);
    return;
  }

  let youtubeChannelId = null;
  let feed = null;

  try {
    youtubeChannelId = await resolveYoutubeChannelId(input);
    feed = youtubeChannelId ? await fetchYoutubeVideos(youtubeChannelId) : null;
  } catch (error) {
    logger.warn('YouTube channel could not be read', { input, error: error.message });
  }

  if (!feed) {
    await interaction.editReply([
      'Chaîne YouTube introuvable.',
      'Donne le lien de la chaîne (`https://www.youtube.com/@nom`), son @pseudo, ou son ID (`UC...`, dans YouTube : « À propos » > « Partager la chaîne » > « Copier l\'ID de la chaîne »).',
    ].join('\n'));
    return;
  }

  // Videos already online are marked as seen: only new ones are announced.
  const result = saveSubscription(interaction.guildId, {
    youtubeChannelId,
    name: feed.name,
    discordChannelId: channel.id,
    mentionRoleId: role?.id || null,
    addedAt: new Date().toISOString(),
    addedBy: interaction.user.id,
    seenVideoIds: feed.videos.map((video) => video.id),
  });

  if (!result.ok) {
    await interaction.editReply(result.error);
    return;
  }

  logger.info('YouTube channel followed', { guildId: interaction.guildId, youtubeChannelId, channelId: channel.id });
  await interaction.editReply([
    `✅ **${feed.name}** ${result.replaced ? 'mise à jour' : 'suivie'} : chaque nouvelle vidéo ou Short sera annoncé dans ${channel}${role ? ` avec la mention ${role.id === interaction.guildId ? '@everyone' : `<@&${role.id}>`}` : ''}.`,
    `${feed.videos.length} vidéo(s) déjà en ligne ne seront pas annoncées. Vérification toutes les 5 minutes, tant que le bot est allumé.`,
    'Pour voir le rendu tout de suite : `/youtube tester`.',
  ].join('\n'));
};

const handleRemove = async (interaction) => {
  const removed = removeSubscription(interaction.guildId, interaction.options.getString('chaine', true));
  await interaction.reply({
    content: removed ? `🗑️ **${removed.name}** n'est plus suivie sur ce serveur.` : 'Cette chaîne n\'est pas suivie ici.',
    ...ephemeral,
  });
};

const handleList = async (interaction) => {
  const subscriptions = listGuildSubscriptions(interaction.guildId);
  await interaction.reply({
    content: subscriptions.length
      ? [
        `**Chaînes YouTube suivies (${subscriptions.length})**`,
        ...subscriptions.map((entry) => `• **${entry.name}** → <#${entry.discordChannelId}>${entry.mentionRoleId ? ` · mention ${entry.mentionRoleId === interaction.guildId ? '@everyone' : `<@&${entry.mentionRoleId}>`}` : ''}`),
      ].join('\n')
      : 'Aucune chaîne YouTube suivie. Ajoutes-en une avec `/youtube ajouter`.',
    allowedMentions: { parse: [] },
    ...ephemeral,
  });
};

const handleTest = async (interaction) => {
  const subscription = listGuildSubscriptions(interaction.guildId)
    .find((entry) => entry.youtubeChannelId === interaction.options.getString('chaine', true));

  if (!subscription) {
    await interaction.reply({ content: 'Cette chaîne n\'est pas suivie ici.', ...ephemeral });
    return;
  }

  await interaction.deferReply(ephemeral);
  const feed = await fetchYoutubeVideos(subscription.youtubeChannelId).catch(() => null);
  const latest = feed?.videos?.[0];

  if (!latest) {
    await interaction.editReply('Impossible de lire la chaîne pour l\'instant, réessaie plus tard.');
    return;
  }

  // The test shows the last video in this private reply, without any ping.
  const message = createYoutubeVideoMessage(interaction.guild, { ...subscription, mentionRoleId: null }, latest);
  await interaction.editReply({
    content: `Aperçu de l'annonce (envoyée dans <#${subscription.discordChannelId}> pour chaque nouvelle vidéo) :\n${message.content}`,
    embeds: message.embeds,
  });
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('youtube')
    .setDescription('Annoncer les nouvelles vidéos YouTube d\'une chaîne dans un salon.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand((subcommand) => subcommand
      .setName('ajouter')
      .setDescription('Suivre une chaîne YouTube : chaque nouvelle vidéo ou Short est annoncé.')
      .addStringOption((option) => option
        .setName('chaine')
        .setDescription('Lien de la chaîne, @pseudo ou ID (UC...).')
        .setRequired(true)
        .setMaxLength(200))
      .addChannelOption((option) => option
        .setName('salon')
        .setDescription('Le salon où poster les annonces.')
        .addChannelTypes(...textChannelTypes)
        .setRequired(true))
      .addRoleOption((option) => option
        .setName('mention')
        .setDescription('Rôle à mentionner à chaque vidéo (facultatif, @everyone possible).')
        .setRequired(false)))
    .addSubcommand((subcommand) => subcommand
      .setName('retirer')
      .setDescription('Ne plus suivre une chaîne YouTube.')
      .addStringOption((option) => option
        .setName('chaine')
        .setDescription('La chaîne à retirer.')
        .setRequired(true)
        .setAutocomplete(true)))
    .addSubcommand((subcommand) => subcommand
      .setName('liste')
      .setDescription('Voir les chaînes YouTube suivies sur ce serveur.'))
    .addSubcommand((subcommand) => subcommand
      .setName('tester')
      .setDescription('Voir l\'annonce de la dernière vidéo, en privé.')
      .addStringOption((option) => option
        .setName('chaine')
        .setDescription('La chaîne à tester.')
        .setRequired(true)
        .setAutocomplete(true))),
  async autocomplete(interaction) {
    const focused = String(interaction.options.getFocused() || '').toLowerCase();
    await interaction.respond(listGuildSubscriptions(interaction.guildId)
      .filter((entry) => entry.name.toLowerCase().includes(focused))
      .slice(0, 25)
      .map((entry) => ({ name: entry.name.slice(0, 100), value: entry.youtubeChannelId })));
  },
  async execute(interaction) {
    if (!interaction.inGuild()) {
      await interaction.reply({ content: 'Cette commande s\'utilise dans un serveur.', ...ephemeral });
      return;
    }

    const handlers = { ajouter: handleAdd, retirer: handleRemove, liste: handleList, tester: handleTest };
    await handlers[interaction.options.getSubcommand()](interaction);
  },
};
