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
const { resolveGuildLanguage, resolveMemberLanguage, t } = require('../i18n');

// Messages in the ticket and in the logs use the server's language; private
// replies use the member's own Discord language when the bot speaks it.
const say = (guild, key, values) => t(resolveGuildLanguage(guild), key, values);
const tell = (interaction, key, values) => t(resolveMemberLanguage(interaction), key, values);

/*
 * Private support tickets opened from a panel button. Each ticket is a text
 * channel only the member, the staff roles and the bot can see.
 * The owner is stored in the channel topic so nothing else needs saving.
 * Closing asks for a confirmation, then sends a transcript to the staff
 * (bindings.transcriptsChannelId, else the logs channel) and to the member in
 * private, before deleting the ticket.
 * Tickets opened from a panel with "premium": true are named apart everywhere:
 * channel, titles, logs and transcript.
 */

const TICKET_CLOSE_ID = 'ticket:close';
const TICKET_CLOSE_CONFIRM_ID = 'ticket:close-confirm';
const OWNER_MARKER = 'ticket-owner:';
const PREMIUM_CHANNEL_PREFIX = 'premium-';
const PREMIUM_MARKER = 'ticket-type:premium';
const PREMIUM_COLOR = 0xb4ec51;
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

// Kept in the topic, so renaming the channel does not turn it into a normal ticket.
const isPremiumTicket = (channel) => String(channel?.topic || '').includes(PREMIUM_MARKER);

const ticketFileName = (number, premium) => `${premium ? PREMIUM_CHANNEL_PREFIX : ''}ticket-${number}`;

// "🔒 Ticket #0001 closed" becomes "💎 Premium Ticket #0001 closed", in any language.
const ticketTitle = (title, premium) => (premium ? `💎 Premium ${title.replace(/^[^\p{L}]+/u, '')}` : title);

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

const ticketEmbed = (guild, premium = false) => {
  const embed = createGuildEmbed(guild).setTimestamp();
  return premium ? embed.setColor(PREMIUM_COLOR) : embed;
};

const getBoundChannel = (guild, key) => guild.channels.cache.get(getGuildBinding(guild.id, key)) || null;

const postToStaff = async (guild, channel, payload) => {
  await channel?.send?.({ ...payload, allowedMentions: { parse: [] } }).catch((error) => {
    logger.warn('Ticket log could not be posted', { guildId: guild.id, error: error.message });
  });
};

const logToStaff = (guild, payload) => postToStaff(guild, getBoundChannel(guild, 'logsChannelId'), payload);

/** Sends the transcript to the member who opened the ticket. */
const sendTranscriptToOwner = async (guild, ownerId, payload) => {
  try {
    const owner = await guild.client.users.fetch(ownerId);
    await owner.send(payload);
    logger.info('Ticket transcript sent to its owner', { guildId: guild.id, userId: ownerId });
  } catch (error) {
    // Closed DMs or a member who left: the staff copy is enough.
    logger.warn('Ticket transcript could not be sent to its owner', { guildId: guild.id, userId: ownerId, error: error.message });
  }
};

const formatTranscriptLine = (message, language = 'fr') => {
  const time = new Date(message.createdTimestamp).toISOString().replace('T', ' ').slice(0, 16);
  const author = message.author?.tag || message.author?.username || t(language, 'ticket.unknown');
  const parts = [message.content || ''];

  (message.embeds || []).forEach((embed) => {
    parts.push(`[embed] ${[embed.title, embed.description].filter(Boolean).join(' — ')}`);
  });
  (message.attachments ? [...message.attachments.values()] : []).forEach((attachment) => {
    parts.push(`[${t(language, 'ticket.file')}] ${attachment.name} ${attachment.url}`);
  });

  return `[${time} UTC] ${author} : ${parts.filter(Boolean).join(' ')}`;
};

/**
 * Reads the ticket history (oldest first) as plain text lines.
 */
const buildTranscript = async (channel, language = resolveGuildLanguage(channel?.guild)) => {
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
    .map((message) => formatTranscriptLine(message, language));
};

const openTicket = async (interaction) => {
  const guild = interaction.guild;
  const features = getGuildFeatures(guild.id);
  const panel = (features.ticketPanels || []).find((entry) => entry.channelId === interaction.channelId)
    || (features.ticketPanels || [])[0];

  if (!panel) {
    await interaction.reply({ content: tell(interaction, 'ticket.notConfigured'), flags: MessageFlags.Ephemeral });
    return;
  }

  const categoryId = panel.categoryId && guild.channels.cache.has(panel.categoryId) ? panel.categoryId : null;
  const existing = findOpenTicket(guild, interaction.user.id, categoryId);

  if (existing) {
    await interaction.reply({ content: tell(interaction, 'ticket.alreadyOpen', { channel: `${existing}` }), flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const number = String(nextTicketNumber(guild.id)).padStart(4, '0');
  const premium = panel.premium === true;
  const staffRoleIds = getStaffRoleIds(guild.id).filter((roleId) => guild.roles.cache.has(roleId));

  try {
    const channel = await guild.channels.create({
      name: ticketFileName(number, premium),
      type: ChannelType.GuildText,
      parent: categoryId || undefined,
      topic: `${say(guild, 'ticket.topic', { user: interaction.user.tag })} · ${OWNER_MARKER}${interaction.user.id}${premium ? ` · ${PREMIUM_MARKER}` : ''}`,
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
        ticketEmbed(guild, premium)
          .setTitle(ticketTitle(`🎫 Ticket #${number}`, premium))
          .setDescription([
            say(guild, 'ticket.greeting', { user: `${interaction.user}` }),
            say(guild, 'ticket.explain'),
            '',
            say(guild, 'ticket.closeHint'),
          ].join('\n'))
          .setFooter({ text: resolveGuildBranding(guild).footer }),
      ],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(TICKET_CLOSE_ID)
            .setLabel(say(guild, 'ticket.closeButton'))
            .setEmoji('🔒')
            .setStyle(ButtonStyle.Danger),
        ),
      ],
      allowedMentions: { users: [interaction.user.id], roles: staffRoleIds },
    });

    await interaction.editReply({ content: tell(interaction, 'ticket.opened', { channel: `${channel}` }) });
    await logToStaff(guild, {
      embeds: [
        ticketEmbed(guild, premium)
          .setTitle(ticketTitle(say(guild, 'ticket.logOpened', { n: number }), premium))
          .addFields(
            { name: say(guild, 'ticket.member'), value: `${interaction.user} (${interaction.user.tag})`, inline: true },
            { name: say(guild, 'ticket.channel'), value: `${channel}`, inline: true },
          ),
      ],
    });
    logger.info('Ticket opened', { guildId: guild.id, channelId: channel.id, userId: interaction.user.id });
  } catch (error) {
    logger.error('Ticket creation failed', { guildId: guild.id, error: error.message });
    await interaction.editReply({ content: tell(interaction, 'ticket.failed') });
  }
};

/**
 * Returns an error message when the user may not close this ticket.
 */
const checkCanClose = (interaction) => {
  const ownerId = getOwnerId(interaction.channel);

  if (!ownerId) {
    return tell(interaction, 'ticket.notTicket');
  }

  if (interaction.user.id !== ownerId && !isStaffMember(interaction.member)) {
    return tell(interaction, 'ticket.notAllowed');
  }

  if (closingChannels.has(interaction.channel.id)) {
    return tell(interaction, 'ticket.alreadyClosing');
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
    content: tell(interaction, 'ticket.confirm'),
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(TICKET_CLOSE_CONFIRM_ID)
          .setLabel(tell(interaction, 'ticket.confirmButton'))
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
  const premium = isPremiumTicket(channel);
  closingChannels.add(channel.id);

  const language = resolveGuildLanguage(guild);
  await interaction.reply({ content: t(language, 'ticket.closed', { user: `${interaction.user}`, seconds: CLOSE_DELAY_MS / 1000 }) });

  try {
    const lines = await buildTranscript(channel, language);
    const header = [
      `${premium ? '[PREMIUM] ' : ''}${t(language, 'ticket.transcriptTitle', { n: number, server: guild.name })}`,
      `${t(language, 'ticket.openedBy')} : ${ownerId} · ${t(language, 'ticket.closedBy')} : ${interaction.user.tag} (${interaction.user.id})`,
      `${t(language, 'ticket.closedAt')} : ${new Date().toISOString()}`,
      '',
    ];
    const transcript = Buffer.from([...header, ...lines].join('\n'), 'utf8');
    const transcriptFile = () => new AttachmentBuilder(transcript, { name: `${ticketFileName(number, premium)}.txt` });

    // Staff copy: the transcripts channel when there is one, else the logs.
    await postToStaff(guild, getBoundChannel(guild, 'transcriptsChannelId') || getBoundChannel(guild, 'logsChannelId'), {
      embeds: [
        ticketEmbed(guild, premium)
          .setTitle(ticketTitle(t(language, 'ticket.logClosed', { n: number }), premium))
          .addFields(
            { name: t(language, 'ticket.openedBy'), value: `<@${ownerId}>`, inline: true },
            { name: t(language, 'ticket.closedBy'), value: `${interaction.user}`, inline: true },
            { name: t(language, 'ticket.messages'), value: String(lines.length), inline: true },
          ),
      ],
      files: [transcriptFile()],
    });
    await sendTranscriptToOwner(guild, ownerId, {
      embeds: [
        ticketEmbed(guild, premium)
          .setTitle(ticketTitle(t(language, 'ticket.logClosed', { n: number }), premium))
          .setDescription(t(language, 'ticket.dmTranscript', { server: resolveGuildBranding(guild).name }))
          .setFooter({ text: resolveGuildBranding(guild).footer }),
      ],
      files: [transcriptFile()],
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
