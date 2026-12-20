const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
} = require('discord.js');
const logger = require('../utils/logger');
const { createGuildEmbed, resolveGuildBranding } = require('./guildBranding');
const { localize, resolveGuildLanguage, t } = require('../i18n');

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

// Default texts follow the server's language; custom texts are kept.
const buildTicketPanel = (panel, guild = null) => {
  const language = resolveGuildLanguage(guild);

  return {
    embeds: [
      createGuildEmbed(guild)
        .setTitle(localize(language, 'ticket.panelTitle', panel.title))
        .setDescription(localize(language, 'ticket.panelDescription', panel.description))
        .setFooter({ text: resolveGuildBranding(guild).footer }),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(TICKET_OPEN_ID)
          .setLabel(localize(language, 'ticket.button', panel.buttonLabel))
          .setEmoji('🎫')
          .setStyle(ButtonStyle.Primary),
      ),
    ],
  };
};

// panel.options ({ roleId: { label, emoji } }) is optional: the menu can show
// "French" with a flag for a role named "FR".
const buildRoleOption = (role, option = {}) => ({
  label: (option.label || role.name).slice(0, 100),
  value: role.id,
  ...(option.emoji ? { emoji: option.emoji } : {}),
});

const buildRolePanel = (panel, panelIndex, guild) => {
  const roles = panel.roleIds
    .map((roleId) => guild.roles.cache.get(roleId))
    .filter(Boolean);

  if (!roles.length) {
    return null;
  }

  const language = resolveGuildLanguage(guild);

  return {
    embeds: [
      createGuildEmbed(guild)
        .setTitle(localize(language, 'roles.panelTitle', panel.title))
        .setDescription(localize(language, 'roles.panelDescription', panel.description))
        .setFooter({ text: t(language, 'roles.footer') }),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`${ROLE_SELECT_PREFIX}${panelIndex}`)
          .setPlaceholder(panel.placeholder || t(language, 'roles.placeholder'))
          .setMinValues(1)
          .setMaxValues(roles.length)
          .addOptions(roles.map((role) => buildRoleOption(role, panel.options?.[role.id]))),
      ),
    ],
  };
};

/**
 * Posts every panel of a guild's features. Failures are logged and reported
 * as warnings; they never break the setup.
 */
const listPanelJobs = (guild, features) => [
  ...(features.ticketPanels || []).map((panel) => ({
    panel,
    kind: 'ticket',
    customId: TICKET_OPEN_ID,
    build: () => buildTicketPanel(panel, guild),
  })),
  ...(features.rolePanels || []).map((panel, index) => ({
    panel,
    kind: 'roles',
    customId: `${ROLE_SELECT_PREFIX}${index}`,
    build: () => buildRolePanel(panel, index, guild),
  })),
];

const messageHasComponent = (message, customId) => (message.components || [])
  .some((row) => (row.components || []).some((component) => component.customId === customId));

/**
 * Re-renders the panels already posted by the bot (after a color, name or
 * text change) by editing them in place. Panels that cannot be found are
 * reported; nothing is reposted or deleted.
 */
const refreshFeaturePanels = async (guild, features) => {
  const warnings = [];
  let updated = 0;

  if (!guild || !features) {
    return { updated, warnings };
  }

  const botUserId = guild.members?.me?.id || guild.client?.user?.id;

  for (const job of listPanelJobs(guild, features)) {
    const channel = guild.channels.cache.get(job.panel.channelId)
      || await guild.channels.fetch(job.panel.channelId).catch(() => null);

    if (!channel?.messages?.fetch) {
      warnings.push(`Le salon du panneau ${job.kind} est introuvable.`);
      continue;
    }

    const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    const message = recent
      ? [...recent.values()].find((entry) => entry.author?.id === botUserId && messageHasComponent(entry, job.customId))
      : null;
    const payload = job.build();

    if (!message || !payload) {
      warnings.push(`Le panneau ${job.kind} de <#${channel.id}> est introuvable (supprimé ou trop ancien).`);
      continue;
    }

    try {
      await message.edit(payload);
      updated += 1;
    } catch (error) {
      warnings.push(`Le panneau ${job.kind} de <#${channel.id}> n'a pas pu être modifié : ${error.message}`);
    }
  }

  logger.info('Feature panels refreshed', { guildId: guild.id, updated, warnings: warnings.length });
  return { updated, warnings };
};

/**
 * After a server modification: edits the panels the bot already posted and
 * posts the ones that do not exist yet (new ticket or role channels). Role
 * menus keep their index, so the customIds stay those the handlers expect.
 */
const syncFeaturePanels = async (guild, features) => {
  const warnings = [];
  let updated = 0;
  let posted = 0;

  if (!guild || !features) {
    return { updated, posted, warnings };
  }

  const botMember = guild.members?.me;
  const botUserId = botMember?.id || guild.client?.user?.id;

  for (const job of listPanelJobs(guild, features)) {
    const channel = guild.channels.cache.get(job.panel.channelId)
      || await guild.channels.fetch(job.panel.channelId).catch(() => null);
    const payload = job.build();

    if (!channel?.isTextBased?.() || !payload) {
      warnings.push(`Le panneau ${job.kind} n'a pas pu être placé dans le salon ${job.panel.channelId}.`);
      continue;
    }

    const recent = channel.messages?.fetch ? await channel.messages.fetch({ limit: 50 }).catch(() => null) : null;
    const existing = recent
      ? [...recent.values()].find((entry) => entry.author?.id === botUserId && messageHasComponent(entry, job.customId))
      : null;

    try {
      if (existing) {
        await existing.edit(payload);
        updated += 1;
      } else if (canPostIn(channel, botMember)) {
        await channel.send(payload);
        posted += 1;
      } else {
        warnings.push(`Le bot ne peut pas écrire dans <#${channel.id}> pour y poster le panneau ${job.kind}.`);
      }
    } catch (error) {
      warnings.push(`Le panneau ${job.kind} de <#${channel.id}> n'a pas pu être mis à jour : ${error.message}`);
    }
  }

  logger.info('Feature panels synced', { guildId: guild.id, updated, posted, warnings: warnings.length });
  return { updated, posted, warnings };
};

const publishFeaturePanels = async (guild, features) => {
  const warnings = [];
  let posted = 0;

  if (!guild || !features) {
    return { posted, warnings };
  }

  const botMember = guild.members?.me;
  const jobs = listPanelJobs(guild, features);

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
  refreshFeaturePanels,
  syncFeaturePanels,
};
