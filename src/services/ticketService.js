const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const logger = require('../utils/logger');
const { createGuildEmbed, resolveGuildBranding } = require('./guildBranding');
const { getGuildBinding, getGuildFeatures, updateGuildSetup } = require('./guildSetupStore');
const { getStaffRoleIds, isStaffMember } = require('../utils/permissions');

/*
 * Private support tickets opened from a panel button. Each ticket is a text
 * channel only the member, the staff roles and the bot can see.
 * The owner is stored in the channel topic so nothing else needs saving.
 * Closing asks for a confirmation, then posts a transcript in the staff logs
 * channel before deleting the ticket.
 */

const TICKET_CLOSE_ID = 'ticket:close';
const TICKET_CLOSE_CONFIRM_ID = 'ticket:close-confirm';
const OWNER_MARKER = 'ticket-owner:';
const CLOSE_DELAY_MS = 5000;
const TRANSCRIPT_MESSAGE_LIMIT = 500;

const memberPermissions = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.EmbedLinks,
];

const closingChannels = new Set();

const getOwnerId = (channel) => {
  const match = new RegExp(`${OWNER_MARKER}(\\d+)`).exec(channel?.topic || '');
  return match ? match[1] : null;
};

const getTicketNumber = (channel) => {
  const match = /(\d{4,})$/.exec(channel?.name || '');
  return match ? match[1] : null;
};

const findOpenTicket = (guild, userId, categoryId) => guild.channels.cache.find((channel) => (
  channel.type === ChannelType.GuildText
  && (!categoryId || channel.parentId === categoryId)
  && getOwnerId(channel) === userId
  && !closingChannels.has(channel.id)
)) || null;

const nextTicketNumber = (guildId) => {
  const record = updateGuildSetup(guildId, (setup) => ({
    ...setup,
    ticketCounter: (Number(setup.ticketCounter) || 0) + 1,
  }));
  return record ? record.ticketCounter : Date.now() % 10000;
};

const ticketEmbed = (guild) => createGuildEmbed(guild).setTimestamp();

const logToStaff = async (guild, payload) => {
  const logsChannelId = getGuildBinding(guild.id, 'logsChannelId');

  if (!logsChannelId) {
    return;
  }

  const channel = guild.channels.cache.get(logsChannelId);
  await channel?.send?.({ ...payload, allowedMentions: { parse: [] } }).catch((error) => {
    logger.warn('Ticket log could not be posted', { guildId: guild.id, error: error.message });
  });
};

const formatTranscriptLine = (message) => {
  const time = new Date(message.createdTimestamp).toISOString().replace('T', ' ').slice(0, 16);
  const author = message.author?.tag || message.author?.username || 'inconnu';
  const parts = [message.content || ''];

  (message.embeds || []).forEach((embed) => {
    parts.push(`[embed] ${[embed.title, embed.description].filter(Boolean).join(' — ')}`);
  });
  (message.attachments ? [...message.attachments.values()] : []).forEach((attachment) => {
    parts.push(`[fichier] ${attachment.name} ${attachment.url}`);
  });

  return `[${time} UTC] ${author} : ${parts.filter(Boolean).join(' ')}`;
};

/**
 * Reads the ticket history (oldest first) as plain text lines.
 */
const buildTranscript = async (channel) => {
  const messages = [];
  let before;

  while (messages.length < TRANSCRIPT_MESSAGE_LIMIT) {
    const batch = await channel.messages.fetch({ limit: 100, before }).catch(() => null);

    if (!batch || !batch.size) {
      break;
    }

    messages.push(...batch.values());
    before = batch.last().id;

    if (batch.size < 100) {
      break;
    }
  }

  return messages
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .map(formatTranscriptLine);
};

const openTicket = async (interaction) => {
  const guild = interaction.guild;
  const features = getGuildFeatures(guild.id);
  const panel = (features.ticketPanels || []).find((entry) => entry.channelId === interaction.channelId)
    || (features.ticketPanels || [])[0];

  if (!panel) {
    await interaction.reply({ content: 'Les tickets ne sont pas configurés sur ce serveur.', flags: MessageFlags.Ephemeral });
    return;
  }

  const categoryId = panel.categoryId && guild.channels.cache.has(panel.categoryId) ? panel.categoryId : null;
  const existing = findOpenTicket(guild, interaction.user.id, categoryId);

  if (existing) {
    await interaction.reply({ content: `Tu as déjà un ticket ouvert : ${existing}`, flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const number = String(nextTicketNumber(guild.id)).padStart(4, '0');
  const staffRoleIds = getStaffRoleIds(guild.id).filter((roleId) => guild.roles.cache.has(roleId));

  try {
    const channel = await guild.channels.create({
      name: `ticket-${number}`,
      type: ChannelType.GuildText,
      parent: categoryId || undefined,
      topic: `Ticket de ${interaction.user.tag} · ${OWNER_MARKER}${interaction.user.id}`,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: interaction.user.id, allow: memberPermissions },
        ...staffRoleIds.map((roleId) => ({
          id: roleId,
          allow: [...memberPermissions, PermissionFlagsBits.ManageMessages],
        })),
        {
          id: guild.members.me.id,
          allow: [...memberPermissions, PermissionFlagsBits.ManageChannels],
        },
      ],
      reason: `Ticket opened by ${interaction.user.tag}`,
    });

    await channel.send({
      content: `${interaction.user}${staffRoleIds.length ? ` · ${staffRoleIds.map((roleId) => `<@&${roleId}>`).join(' ')}` : ''}`,
      embeds: [
        ticketEmbed(guild)
          .setTitle(`🎫 Ticket #${number}`)
          .setDescription([
            `Bienvenue ${interaction.user} !`,
            'Explique ta demande ici avec un maximum de détails : un membre de l\'équipe va te répondre.',
            '',
            'Quand c\'est réglé, ferme le ticket avec le bouton ci-dessous.',
          ].join('\n'))
          .setFooter({ text: resolveGuildBranding(guild).footer }),
      ],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(TICKET_CLOSE_ID)
            .setLabel('Fermer le ticket')
            .setEmoji('🔒')
            .setStyle(ButtonStyle.Danger),
        ),
      ],
      allowedMentions: { users: [interaction.user.id], roles: staffRoleIds },
    });

    await interaction.editReply({ content: `Ton ticket est ouvert : ${channel}` });
    await logToStaff(guild, {
      embeds: [
        ticketEmbed(guild)
          .setTitle(`🎫 Ticket #${number} ouvert`)
          .addFields(
            { name: 'Membre', value: `${interaction.user} (${interaction.user.tag})`, inline: true },
            { name: 'Salon', value: `${channel}`, inline: true },
          ),
      ],
    });
    logger.info('Ticket opened', { guildId: guild.id, channelId: channel.id, userId: interaction.user.id });
  } catch (error) {
    logger.error('Ticket creation failed', { guildId: guild.id, error: error.message });
    await interaction.editReply({ content: 'Le ticket n\'a pas pu être créé. Préviens un membre de l\'équipe.' });
  }
};

/**
 * Returns an error message when the user may not close this ticket.
 */
const checkCanClose = (interaction) => {
  const ownerId = getOwnerId(interaction.channel);

  if (!ownerId) {
    return 'Ce salon n\'est pas un ticket.';
  }

  if (interaction.user.id !== ownerId && !isStaffMember(interaction.member)) {
    return 'Seuls l\'auteur du ticket et l\'équipe peuvent le fermer.';
  }

  if (closingChannels.has(interaction.channel.id)) {
    return 'Ce ticket est déjà en cours de fermeture.';
  }

  return null;
};

/**
 * First click on "Fermer le ticket": asks for a private confirmation.
 */
const closeTicket = async (interaction) => {
  const refusal = checkCanClose(interaction);

  if (refusal) {
    await interaction.reply({ content: refusal, flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.reply({
    content: 'Fermer ce ticket ? Une copie de la conversation sera gardée par l\'équipe, puis le salon sera supprimé.',
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(TICKET_CLOSE_CONFIRM_ID)
          .setLabel('Oui, fermer')
          .setEmoji('🔒')
          .setStyle(ButtonStyle.Danger),
      ),
    ],
    flags: MessageFlags.Ephemeral,
  });
};

const confirmCloseTicket = async (interaction) => {
  const refusal = checkCanClose(interaction);

  if (refusal) {
    await interaction.reply({ content: refusal, flags: MessageFlags.Ephemeral });
    return;
  }

  const channel = interaction.channel;
  const guild = interaction.guild;
  const ownerId = getOwnerId(channel);
  const number = getTicketNumber(channel) || channel.name;
  closingChannels.add(channel.id);

  await interaction.reply({ content: `🔒 Ticket fermé par ${interaction.user}. Suppression dans ${CLOSE_DELAY_MS / 1000} secondes.` });

  try {
    const lines = await buildTranscript(channel);
    const header = [
      `Transcription du ticket #${number} — ${guild.name}`,
      `Ouvert par : ${ownerId} · Fermé par : ${interaction.user.tag} (${interaction.user.id})`,
      `Fermé le : ${new Date().toISOString()}`,
      '',
    ];
    await logToStaff(guild, {
      embeds: [
        ticketEmbed(guild)
          .setTitle(`🔒 Ticket #${number} fermé`)
          .addFields(
            { name: 'Ouvert par', value: `<@${ownerId}>`, inline: true },
            { name: 'Fermé par', value: `${interaction.user}`, inline: true },
            { name: 'Messages', value: String(lines.length), inline: true },
          ),
      ],
      files: [
        new AttachmentBuilder(Buffer.from([...header, ...lines].join('\n'), 'utf8'), { name: `ticket-${number}.txt` }),
      ],
    });
  } catch (error) {
    logger.warn('Ticket transcript failed', { guildId: guild.id, channelId: channel.id, error: error.message });
  }

  logger.info('Ticket closed', { guildId: interaction.guildId, channelId: channel.id, userId: interaction.user.id });

  setTimeout(() => {
    channel.delete(`Ticket closed by ${interaction.user.tag}`)
      .catch((error) => {
        logger.warn('Ticket channel could not be deleted', { channelId: channel.id, error: error.message });
      })
      .finally(() => closingChannels.delete(channel.id));
  }, CLOSE_DELAY_MS);
};

module.exports = {
  TICKET_CLOSE_CONFIRM_ID,
  TICKET_CLOSE_ID,
  buildTranscript,
  closeTicket,
  confirmCloseTicket,
  getOwnerId,
  openTicket,
};
