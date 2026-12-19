const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
} = require('discord.js');
const config = require('../config');
const logger = require('../utils/logger');

/*
 * Posts the interactive panels declared by a template (ticket button, role
 * menu) once the server is built. The custom IDs are routed by
 * src/components.
 */

const TICKET_OPEN_ID = 'ticket:open';
const ROLE_SELECT_PREFIX = 'roles:select:';

const canPostIn = (channel, botMember) => {
  const permissions = channel?.permissionsFor?.(botMember);
  return Boolean(permissions?.has(PermissionFlagsBits.ViewChannel)
    && permissions.has(PermissionFlagsBits.SendMessages)
    && permissions.has(PermissionFlagsBits.EmbedLinks));
};

const buildTicketPanel = (panel) => ({
  embeds: [
    new EmbedBuilder()
      .setColor(config.branding.color)
      .setTitle(panel.title)
      .setDescription(panel.description),
  ],
  components: [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(TICKET_OPEN_ID)
        .setLabel(panel.buttonLabel)
        .setEmoji('🎫')
        .setStyle(ButtonStyle.Primary),
    ),
  ],
});

const buildRolePanel = (panel, panelIndex, guild) => {
  const roles = panel.roleIds
    .map((roleId) => guild.roles.cache.get(roleId))
    .filter(Boolean);

  if (!roles.length) {
    return null;
  }

  return {
    embeds: [
      new EmbedBuilder()
        .setColor(config.branding.color)
        .setTitle(panel.title)
        .setDescription(panel.description)
        .setFooter({ text: 'Choisis un rôle pour l\'ajouter, choisis-le à nouveau pour le retirer.' }),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`${ROLE_SELECT_PREFIX}${panelIndex}`)
          .setPlaceholder('Ajouter ou retirer un rôle')
          .setMinValues(1)
          .setMaxValues(roles.length)
          .addOptions(roles.map((role) => ({ label: role.name.slice(0, 100), value: role.id }))),
      ),
    ],
  };
};

/**
 * Posts every panel of a guild's features. Failures are logged and reported
 * as warnings; they never break the setup.
 */
const publishFeaturePanels = async (guild, features) => {
  const warnings = [];
  let posted = 0;

  if (!guild || !features) {
    return { posted, warnings };
  }

  const botMember = guild.members?.me;
  const jobs = [
    ...(features.ticketPanels || []).map((panel) => ({ panel, build: () => buildTicketPanel(panel), kind: 'ticket' })),
    ...(features.rolePanels || []).map((panel, index) => ({ panel, build: () => buildRolePanel(panel, index, guild), kind: 'roles' })),
  ];

  for (const job of jobs) {
    const channel = guild.channels.cache.get(job.panel.channelId)
      || await guild.channels.fetch(job.panel.channelId).catch(() => null);

    if (!channel || !channel.isTextBased?.() || !canPostIn(channel, botMember)) {
      warnings.push(`The ${job.kind} panel could not be posted in channel ${job.panel.channelId}.`);
      continue;
    }

    const message = job.build();

    if (!message) {
      warnings.push(`The ${job.kind} panel in channel ${job.panel.channelId} has no usable roles.`);
      continue;
    }

    try {
      await channel.send(message);
      posted += 1;
    } catch (error) {
      warnings.push(`The ${job.kind} panel could not be posted: ${error.message}`);
    }
  }

  logger.info('Feature panels published', { guildId: guild.id, posted, warnings: warnings.length });
  return { posted, warnings };
};

module.exports = {
  ROLE_SELECT_PREFIX,
  TICKET_OPEN_ID,
  buildRolePanel,
  buildTicketPanel,
  publishFeaturePanels,
};
