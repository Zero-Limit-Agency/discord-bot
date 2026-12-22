const {
  MessageFlags,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const logger = require('../utils/logger');
const { isStaffMember } = require('../utils/permissions');
const { resolveGuildBranding, resolveGuildLogo } = require('../services/guildBranding');

const ANNOUNCE_PERMISSION_ERROR = 'Tu n\'as pas la permission d\'utiliser cette commande.';
const ANNOUNCE_CHANNEL_ERROR = 'Je ne peux pas envoyer d\'embed dans ce salon (ou mentionner tout le monde).';

const parseEmbedColor = (value, defaultColor) => {
  if (!value) {
    return defaultColor;
  }

  const normalized = value.trim().replace(/^#/, '').replace(/^0x/i, '');

  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return null;
  }

  return Number.parseInt(normalized, 16);
};

const canSendEmbedToChannel = (channel, botMember, mention) => {
  if (!channel || !channel.isTextBased()) {
    return false;
  }

  const permissions = channel.permissionsFor(botMember);

  if (!permissions) {
    return false;
  }

  if (!permissions.has(PermissionFlagsBits.ViewChannel)) {
    return false;
  }

  const canSendMessages = channel.isThread()
    ? permissions.has(PermissionFlagsBits.SendMessagesInThreads)
    : permissions.has(PermissionFlagsBits.SendMessages);

  if (!canSendMessages || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return false;
  }

  if (mention !== 'none' && !permissions.has(PermissionFlagsBits.MentionEveryone)) {
    return false;
  }

  return true;
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('announce')
    .setDescription('Publier une annonce dans un salon.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addChannelOption((option) => option
      .setName('channel')
      .setDescription('Salon où publier l\'annonce.')
      .setRequired(true))
    .addStringOption((option) => option
      .setName('title')
      .setDescription('Titre de l\'annonce.')
      .setRequired(true))
    .addStringOption((option) => option
      .setName('message')
      .setDescription('Texte de l\'annonce.')
      .setRequired(true))
    .addStringOption((option) => option
      .setName('image')
      .setDescription('Lien d\'une image affichée en bas (facultatif).')
      .setRequired(false))
    .addStringOption((option) => option
      .setName('color')
      .setDescription('Couleur hexadécimale, ex : #0461EA (sinon celle du serveur).')
      .setRequired(false))
    .addStringOption((option) => option
      .setName('mention')
      .setDescription('Mention envoyée avec l\'annonce (facultatif).')
      .setRequired(false)
      .addChoices(
        { name: 'Aucune mention', value: 'none' },
        { name: '@everyone', value: 'everyone' },
        { name: '@here', value: 'here' },
      )),
  async execute(interaction) {
    if (!require('../utils/permissions').isBotOwner(interaction.user?.id) && !isStaffMember(interaction.member)) {
      await interaction.reply({
        content: ANNOUNCE_PERMISSION_ERROR,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const channel = interaction.options.getChannel('channel', true);
    const title = interaction.options.getString('title', true).trim();
    const message = interaction.options.getString('message', true).trim();
    const image = interaction.options.getString('image');
    const mention = interaction.options.getString('mention') || 'none';
    const colorInput = interaction.options.getString('color');
    const branding = resolveGuildBranding(interaction.guild);
    const color = parseEmbedColor(colorInput, branding.color);
    const botMember = interaction.guild.members.me;

    if (color === null) {
      await interaction.reply({
        content: 'Couleur invalide. Utilise 6 caractères hexadécimaux, par exemple `#0461EA`.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!canSendEmbedToChannel(channel, botMember, mention)) {
      await interaction.reply({
        content: ANNOUNCE_CHANNEL_ERROR,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const logo = resolveGuildLogo(interaction.guild, {
      canAttach: Boolean(channel.permissionsFor(botMember)?.has(PermissionFlagsBits.AttachFiles)),
    });
    const embed = new EmbedBuilder()
      .setColor(color)
      .setTitle(title)
      .setDescription(message)
      .setAuthor({ name: branding.name, iconURL: logo.url || undefined })
      .setTimestamp();

    if (image) {
      embed.setImage(image);
    }

    const content = mention === 'none' ? undefined : `@${mention}`;

    try {
      await channel.send({
        content,
        embeds: [embed],
        files: logo.files,
        allowedMentions: mention === 'none' ? { parse: [] } : { parse: ['everyone'] },
      });

      await interaction.reply({
        content: 'Annonce publiée.',
        flags: MessageFlags.Ephemeral,
      });

      logger.info('Announcement sent', {
        userId: interaction.user.id,
        channelId: channel.id,
        mention,
      });
    } catch (error) {
      logger.error('Failed to send announcement', {
        userId: interaction.user.id,
        channelId: channel.id,
        error: error.message,
      });

      await interaction.reply({
        content: 'Je n\'ai pas pu publier l\'annonce dans ce salon.',
        flags: MessageFlags.Ephemeral,
      });
    }
  },
};
