const { MessageFlags, PermissionFlagsBits } = require('discord.js');
const logger = require('../utils/logger');
const { getGuildFeatures } = require('./guildSetupStore');

/*
 * Self-assignable roles from a select menu. Only roles stored with the panel
 * can be given, and never a role carrying moderation or admin permissions.
 */

const dangerousPermissions = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageMessages,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.MentionEveryone,
];

const isSelfAssignable = (role) => Boolean(role)
  && !role.managed
  && role.editable
  && !dangerousPermissions.some((permission) => role.permissions.has(permission));

const handleRoleSelect = async (interaction, panelIndex) => {
  const panel = (getGuildFeatures(interaction.guildId).rolePanels || [])[panelIndex];

  if (!panel || panel.channelId !== interaction.channelId) {
    await interaction.reply({ content: 'Ce menu de rôles n\'est plus actif.', flags: MessageFlags.Ephemeral });
    return;
  }

  const member = interaction.member;
  const selected = new Set(interaction.values.filter((roleId) => panel.roleIds.includes(roleId)));
  const added = [];
  const removed = [];
  const refused = [];

  for (const roleId of panel.roleIds) {
    const role = interaction.guild.roles.cache.get(roleId);

    if (!role) {
      continue;
    }

    const hasRole = member.roles.cache.has(roleId);
    const wantsRole = selected.has(roleId);

    if (hasRole === wantsRole) {
      continue;
    }

    if (!isSelfAssignable(role)) {
      refused.push(role.name);
      continue;
    }

    try {
      if (wantsRole) {
        await member.roles.add(role, 'Role panel');
        added.push(role.name);
      } else {
        await member.roles.remove(role, 'Role panel');
        removed.push(role.name);
      }
    } catch (error) {
      refused.push(role.name);
      logger.warn('Role panel update failed', { guildId: interaction.guildId, roleId, error: error.message });
    }
  }

  const lines = [
    added.length ? `✅ Ajouté : ${added.join(', ')}` : null,
    removed.length ? `➖ Retiré : ${removed.join(', ')}` : null,
    refused.length ? `⚠️ Impossible : ${refused.join(', ')}` : null,
  ].filter(Boolean);

  await interaction.reply({
    content: lines.join('\n') || 'Aucun changement.',
    flags: MessageFlags.Ephemeral,
  });
  logger.info('Role panel used', { guildId: interaction.guildId, userId: interaction.user.id, added: added.length, removed: removed.length });
};

module.exports = {
  handleRoleSelect,
  isSelfAssignable,
};
