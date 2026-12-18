const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const config = require('../config');
const logger = require('../utils/logger');
const { getGuildBinding, getGuildFeatures, updateGuildSetup } = require('./guildSetupStore');
const { getStaffRoleIds, isStaffMember } = require('../utils/permissions');

/*
 * Private support tickets opened from a panel button. Each ticket is a text
 * channel only the member, the staff roles and the bot can see.
 * The owner is stored in the channel topic so nothing else needs saving.
 */

const TICKET_CLOSE_ID = 'ticket:close';
const OWNER_MARKER = 'ticket-owner:';
const CLOSE_DELAY_MS = 5000;

const memberPermissions = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.EmbedLinks,
];

const getOwnerId = (channel) => {
  const match = new RegExp(`${OWNER_MARKER}(\\d+)`).exec(channel?.topic || '');
  return match ? match[1] : null;
};

const findOpenTicket = (guild, userId, categoryId) => guild.channels.cache.find((channel) => (
  channel.type === ChannelType.GuildText
  && (!categoryId || channel.parentId === categoryId)
  && getOwnerId(channel) === userId
)) || null;

const nextTicketNumber = (guildId) => {
  const record = updateGuildSetup(guildId, (setup) => ({
    ...setup,
    ticketCounter: (Number(setup.ticketCounter) || 0) + 1,
  }));
  return record ? record.ticketCounter : Date.now() % 10000;
};

const logToStaff = async (guild, message) => {
  const logsChannelId = getGuildBinding(guild.id, 'logsChannelId');

  if (!logsChannelId) {
    return;
  }

  const channel = guild.channels.cache.get(logsChannelId);
  await channel?.send?.({ content: message, allowedMentions: { parse: [] } }).catch(() => null);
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
        new EmbedBuilder()
          .setColor(config.branding.color)
          .setTitle(`🎫 Ticket #${number}`)
          .setDescription('Explique ta demande ici, un membre de l\'équipe va te répondre.\nQuand c\'est réglé, ferme le ticket avec le bouton ci-dessous.'),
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
    await logToStaff(guild, `🎫 Ticket #${number} ouvert par ${interaction.user.tag} (${channel}).`);
    logger.info('Ticket opened', { guildId: guild.id, channelId: channel.id, userId: interaction.user.id });
  } catch (error) {
    logger.error('Ticket creation failed', { guildId: guild.id, error: error.message });
    await interaction.editReply({ content: 'Le ticket n\'a pas pu être créé. Préviens un membre de l\'équipe.' });
  }
};

const closeTicket = async (interaction) => {
  const channel = interaction.channel;
  const ownerId = getOwnerId(channel);

  if (!ownerId) {
    await interaction.reply({ content: 'Ce salon n\'est pas un ticket.', flags: MessageFlags.Ephemeral });
    return;
  }

  if (interaction.user.id !== ownerId && !isStaffMember(interaction.member)) {
    await interaction.reply({ content: 'Seuls l\'auteur du ticket et l\'équipe peuvent le fermer.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.reply({ content: `🔒 Ticket fermé par ${interaction.user}. Suppression dans 5 secondes.` });
  await logToStaff(interaction.guild, `🔒 ${channel.name} fermé par ${interaction.user.tag}.`);
  logger.info('Ticket closed', { guildId: interaction.guildId, channelId: channel.id, userId: interaction.user.id });

  setTimeout(() => {
    channel.delete(`Ticket closed by ${interaction.user.tag}`).catch((error) => {
      logger.warn('Ticket channel could not be deleted', { channelId: channel.id, error: error.message });
    });
  }, CLOSE_DELAY_MS);
};

module.exports = {
  TICKET_CLOSE_ID,
  closeTicket,
  getOwnerId,
  openTicket,
};
