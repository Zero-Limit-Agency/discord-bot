const { MessageFlags, PermissionFlagsBits } = require('discord.js');
const logger = require('../utils/logger');
const { getGuildFeatures } = require('./guildSetupStore');
const { buildRolePanel } = require('./featurePanels');
const { resolveMemberLanguage, t } = require('../i18n');

/*
 * Self-assignable roles from a select menu. Only roles stored with the panel
 * can be given, and never a role carrying moderation or admin permissions.
 *
 * The menu is shared by every member, so it cannot show each member's own
 * roles: picking a role toggles it (added if missing, removed if present),
 * and roles left unpicked are never touched. The panel is re-rendered after
 * each use so the menu is cleared for the next pick.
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
  && Boolean(role.permissions?.has)
  && (!role.guild || (role.id !== role.guild.id && !require('../utils/permissions').getStaffRoleIds(role.guild.id).includes(role.id)))
  && !role.managed
  && role.editable
  && !dangerousPermissions.some((permission) => role.permissions.has(permission));

const handleRoleSelect = async (interaction, panelIndex) => {
  const panel = (getGuildFeatures(interaction.guildId).rolePanels || [])[panelIndex];

  if (!panel || panel.channelId !== interaction.channelId) {
    await interaction.reply({ content: t(resolveMemberLanguage(interaction), 'roles.inactive'), flags: MessageFlags.Ephemeral });
    return;
  }

  const member = interaction.member;
  const selected = new Set(interaction.values.filter((roleId) => panel.roleIds.includes(roleId)));
  const added = [];
  const removed = [];
  const refused = [];

  for (const roleId of panel.roleIds) {
    const role = interaction.guild.roles.cache.get(roleId);

    if (!role || !selected.has(roleId)) {
      continue;
    }

    const wantsRole = !member.roles.cache.has(roleId);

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

  const current = panel.roleIds
    .map((roleId) => interaction.guild.roles.cache.get(roleId))
    .filter((role) => role && member.roles.cache.has(role.id))
    .map((role) => role.name);
  // A private answer: in the member's own Discord language when possible.
  const language = resolveMemberLanguage(interaction);
  const lines = [
    added.length ? t(language, 'roles.added', { roles: added.join(', ') }) : null,
    removed.length ? t(language, 'roles.removed', { roles: removed.join(', ') }) : null,
    refused.length ? t(language, 'roles.refused', { roles: refused.join(', ') }) : null,
    !added.length && !removed.length && !refused.length ? t(language, 'roles.noChange') : null,
    `\n${t(language, 'roles.yours', { roles: current.length ? current.join(', ') : t(language, 'roles.none') })}`,
  ].filter(Boolean);
  const feedback = { content: lines.join('\n'), flags: MessageFlags.Ephemeral };
  const refreshedPanel = typeof interaction.update === 'function'
    ? buildRolePanel(panel, panelIndex, interaction.guild)
    : null;

  if (refreshedPanel) {
    // Re-render the shared panel (clears the menu), then answer privately.
    await interaction.update(refreshedPanel);
    await interaction.followUp(feedback);
  } else {
    await interaction.reply(feedback);
  }
  logger.info('Role panel used', { guildId: interaction.guildId, userId: interaction.user.id, added: added.length, removed: removed.length });
};

module.exports = {
  handleRoleSelect,
  isSelfAssignable,
};
