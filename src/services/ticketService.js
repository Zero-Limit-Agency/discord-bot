const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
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
 * The private copy has five buttons to rate the help; the rating is added to the
 * staff copy of the transcript.
 */

const TICKET_CLOSE_ID = 'ticket:close';
const TICKET_CLOSE_CONFIRM_ID = 'ticket:close-confirm';
const TICKET_RATE_PREFIX = 'ticket:rate:';
const MAX_RATING = 5;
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
  try {
    return await channel?.send?.({ ...payload, allowedMentions: { parse: [] } }) || null;
  } catch (error) {
    logger.warn('Ticket log could not be posted', { guildId: guild.id, error: error.message });
    return null;
  }
};

const logToStaff = (guild, payload) => postToStaff(guild, getBoundChannel(guild, 'logsChannelId'), payload);

// The staff copy is found again from the button itself: nothing to save.
const ratingButtons = (guild, staffChannel, staffMessage) => new ActionRowBuilder().addComponents(
  Array.from({ length: MAX_RATING }, (_, index) => new ButtonBuilder()
    .setCustomId(`${TICKET_RATE_PREFIX}${guild.id}:${staffChannel.id}:${staffMessage.id}:${index + 1}`)
    .setLabel(String(index + 1))
    .setEmoji('⭐')
    .setStyle(ButtonStyle.Secondary)),
);

/** Click on a rating button, in the private messages of the ticket owner. */
const rateTicket = async (interaction) => {
  const [guildId, channelId, messageId, value] = interaction.customId.slice(TICKET_RATE_PREFIX.length).split(':');
  const rating = Number(value);
  const guild = interaction.client.guilds.cache.get(guildId);
  const language = resolveGuildLanguage(guild);

  if (interaction.guildId || !guild || !Number.isInteger(rating) || rating < 1 || rating > MAX_RATING) return;

  try {
    const staffMessage = await guild.channels.cache.get(channelId).messages.fetch(messageId);
    const original = staffMessage.embeds[0];
    const fields = original?.data?.fields;
    if (staffMessage.author?.id !== guild.members.me.id || fields?.length !== 3
      || fields[0].value !== '<@' + interaction.user.id + '>') return;
    await interaction.update({ content: t(language, 'ticket.rateThanks') + ' ' + '⭐'.repeat(rating), components: [] });
    const embed = EmbedBuilder.from(original)
      .addFields({ name: t(language, 'ticket.rating'), value: `${'⭐'.repeat(rating)} (${rating}/${MAX_RATING})`, inline: true });
    await staffMessage.edit({ embeds: [embed] });
    logger.info('Ticket rated', { guildId, userId: interaction.user.id, rating });
  } catch (error) {
    logger.warn('Ticket rating could not be saved', { guildId, userId: interaction.user.id, rating, error: error.message });
  }
};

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
    const batch = await channel.messages.fetch({ limit: 100, before });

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

const opening = new Set();
const openTicket = async interaction => {
  const key = interaction.guild.id + ':' + interaction.user.id;
  if (opening.has(key)) return interaction.deferUpdate?.();
  opening.add(key);
  try { return await createTicket(interaction); }
  finally { opening.delete(key); }
};

const createTicket = async (interaction) => {
  const guild = interaction.guild;
  const features = getGuildFeatures(guild.id);
  const panel = (features.ticketPanels || []).find((entry) => entry.channelId === interaction.channelId)
    || null;

  if (!panel) {
    logger.warn('Ticket button without settings', { guildId: guild.id, channelId: interaction.channelId });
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
    const key = getGuildBinding(guild.id, 'transcriptsChannelId') ? 'transcriptsChannelId' : 'logsChannelId';
    const staffChannel = getBoundChannel(guild, key);
    if (getGuildBinding(guild.id, key) && !require('../utils/privateChannel')(guild, staffChannel)) {
      throw new Error('Destination privée indisponible.');
    }
    const staffMessage = await postToStaff(guild, staffChannel, {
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
    if (staffChannel && !staffMessage) throw new Error('Archive non livrée.');
    await sendTranscriptToOwner(guild, ownerId, {
      embeds: [
        ticketEmbed(guild, premium)
          .setTitle(ticketTitle(t(language, 'ticket.logClosed', { n: number }), premium))
          .setDescription([
            t(language, 'ticket.dmTranscript', { server: resolveGuildBranding(guild).name }),
            staffMessage ? t(language, 'ticket.rateQuestion') : null,
          ].filter(Boolean).join('\n\n'))
          .setFooter({ text: resolveGuildBranding(guild).footer }),
      ],
      files: [transcriptFile()],
      components: staffMessage ? [ratingButtons(guild, staffChannel, staffMessage)] : [],
    });
  } catch (error) {
    closingChannels.delete(channel.id);
    await interaction.followUp?.({ content: 'Archivage impossible, le ticket reste ouvert.', flags: MessageFlags.Ephemeral });
    return logger.warn('Ticket transcript failed', { guildId: guild.id, channelId: channel.id, error: error.message });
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
  TICKET_RATE_PREFIX,
  buildTranscript,
  closeTicket,
  confirmCloseTicket,
  getOwnerId,
  openTicket,
  rateTicket,
};
