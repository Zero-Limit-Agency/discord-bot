const { PermissionFlagsBits } = require('discord.js');
const { disableMaintenance, enableMaintenance } = require('../../services/maintenanceService');
const { ephemeral, checkBuilderAccess, listNames } = require('./shared');

const handleMaintenance = async (interaction) => {
  if (!await checkBuilderAccess(interaction, 'gérer la maintenance')) {
    return;
  }

  const { guild } = interaction;
  const enable = interaction.options.getString('etat') === 'on';
  const me = guild.members.me;

  if (!me?.permissions?.has(PermissionFlagsBits.ManageChannels) || !me?.permissions?.has(PermissionFlagsBits.ManageRoles)) {
    await interaction.reply({ content: 'Le bot a besoin des permissions Gérer les salons et Gérer les rôles.', ...ephemeral });
    return;
  }

  await interaction.deferReply(ephemeral);

  if (!enable) {
    const restore = interaction.options.getBoolean('restaurer') !== false;
    if (!restore && !interaction.options.getBoolean('confirmer')) return interaction.editReply('Ajoute confirmer:oui pour quitter sans restaurer les permissions ni réactiver l’accueil.');
    const result = await disableMaintenance(guild, { restore, userTag: interaction.user.tag });

    if (result.errors) {
      await interaction.editReply({ content: result.errors.join('\n') });
      return;
    }

    const lines = [
      result.ok ? '✅ **Maintenance terminée.**' : '⚠️ **Sortie incomplète. Sauvegarde conservée.**',
      ...result.notes,
      `Salons restaurés : ${result.restored}${result.missing ? ` · ${result.missing} supprimés entre-temps (ignorés)` : ''}.`,
    ];

    if (result.failed.length) {
      lines.push(`Non restaurés : ${listNames(result.failed)}. Relance \`/maintenance etat:off\` pour réessayer.`);
    }

    await interaction.editReply({ content: lines.join('\n') }).catch(() => null);
    return;
  }

  const result = await enableMaintenance(guild, {
    message: interaction.options.getString('message')?.trim() || undefined,
    userTag: interaction.user.tag,
  });

  if (result.errors) {
    await interaction.editReply({ content: result.errors.join('\n') });
    return;
  }

  const lines = [
    result.ok ? '🔧 **Maintenance activée.**' : '⚠️ **Maintenance activée avec des erreurs.**',
    `Salons masqués : ${result.hiddenCount}/${result.hidden}.`,
    result.maintenanceChannel ? `Salon d'information : <#${result.maintenanceChannel.id}>.` : '',
    require('../../services/maintenanceCommunity').notice,
    'Toujours visibles : toi, les rôles au-dessus du bot et le bot.',
  ];

  if (result.community.length) {
    lines.push(`Salons Communauté laissés tels quels : ${listNames(result.community)}.`);
  }

  if (result.adminRoles.length) {
    lines.push(`⚠️ Ces rôles ont la permission Administrateur et voient tout quand même : ${listNames(result.adminRoles)}.`);
  }

  if (result.failed.length) {
    lines.push(`Échecs : ${listNames(result.failed)}.`);
  }

  lines.push('', 'Conserve la copie privée avant toute modification. Termine avec `/maintenance etat:off`.');
  await interaction.editReply({ content: lines.filter(Boolean).join('\n') });
};

module.exports = { handleMaintenance };
