const { ChannelType, EmbedBuilder } = require('discord.js');
const config = require('../config');
const { summarizeDiagnostics } = require('../utils/templateDiagnostics');

const FIELD_LIMIT = 1024;
const DESCRIPTION_LIMIT = 4096;

const clip = (value, limit = FIELD_LIMIT) => {
  const text = String(value || '').trim() || '—';
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};

const channelIcon = (type) => {
  switch (type) {
    case ChannelType.GuildVoice:
      return '🔊';
    case ChannelType.GuildStageVoice:
      return '🎙️';
    case ChannelType.GuildAnnouncement:
      return '📢';
    case ChannelType.GuildForum:
      return '💬';
    default:
      return '#';
  }
};

const isPrivate = (overwrites = []) => overwrites.some((overwrite) => (
  overwrite.roleRef === '@everyone' && (BigInt(overwrite.deny || '0') & 1024n) === 1024n
));

/**
 * Renders the categories/channels tree of a plan, e.g.
 *   📁 STAFF 🔒
 *   ┗ # staff-chat
 */
const renderStructure = (planResult) => {
  const steps = planResult.plan.phases.flatMap((phase) => phase.steps);
  const categories = steps.filter((step) => step.action === 'create_category');
  const channels = steps.filter((step) => step.action === 'create_channel');
  const lines = [];

  const renderChannel = (channel) => `┗ ${channelIcon(channel.payload.type)} ${channel.payload.name}${isPrivate(channel.payload.permissionOverwrites) ? ' 🔒' : ''}`;

  channels.filter((channel) => !channel.payload.parent).forEach((channel) => lines.push(renderChannel(channel)));

  categories.forEach((category) => {
    lines.push(`📁 **${category.payload.name}**${isPrivate(category.payload.permissionOverwrites) ? ' 🔒' : ''}`);
    channels
      .filter((channel) => channel.payload.parent === category.templateRef)
      .forEach((channel) => lines.push(renderChannel(channel)));
  });

  return lines.join('\n');
};

const renderRoles = (planResult) => planResult.plan.phases
  .flatMap((phase) => phase.steps)
  .filter((step) => step.action === 'create_role')
  .map((step) => `• ${step.payload.name}`)
  .join('\n');

const describeSettings = (planResult) => {
  const settingsStep = planResult.plan.phases
    .flatMap((phase) => phase.steps)
    .find((step) => step.action === 'apply_server_settings');

  if (!settingsStep) {
    return null;
  }

  const { channelRefs = {}, ...settings } = settingsStep.payload;
  const labels = {
    serverName: 'Nom',
    verificationLevel: 'Vérification',
    explicitContentFilter: 'Filtre de contenu',
    defaultNotifications: 'Notifications',
    afkTimeout: 'AFK (s)',
    preferredLocale: 'Langue',
    systemChannelId: 'Salon système',
    rulesChannelId: 'Salon règles',
    publicUpdatesChannelId: 'Salon mises à jour',
    afkChannelId: 'Salon AFK',
  };

  return [
    ...Object.entries(settings).map(([key, value]) => `${labels[key] || key} : ${value}`),
    ...Object.entries(channelRefs).map(([key, value]) => `${labels[key] || key} : ${value}`),
  ].join('\n');
};

const describeFeatures = (summary) => {
  const parts = [
    summary.counters ? `${summary.counters} compteur(s)` : null,
    summary.tempVoiceHubs ? `${summary.tempVoiceHubs} vocal(aux) temporaire(s)` : null,
    summary.ticketPanels ? 'tickets' : null,
    summary.rolePanels ? 'menu de rôles' : null,
  ].filter(Boolean);

  return parts.length ? `Fonctions : ${parts.join(' · ')}` : null;
};

const createServerPreviewEmbed = ({ planResult, summary, warnings = [], resetPlan = null, title = 'APERÇU DU SERVEUR' }) => {
  const embed = new EmbedBuilder()
    .setColor(config.branding.color)
    .setTitle(title)
    .setDescription(clip([
      `**${planResult.template.name}**`,
      planResult.template.description || null,
      '',
      `${summary.roles} rôles · ${summary.categories} catégories · ${summary.channels} salons · ${summary.embeds} messages`,
      describeFeatures(summary),
    ].filter((line) => line !== null).join('\n'), DESCRIPTION_LIMIT))
    .addFields(
      { name: 'Structure', value: clip(renderStructure(planResult)), inline: false },
      { name: 'Rôles', value: clip(renderRoles(planResult) || 'Aucun'), inline: true },
    );

  const settings = describeSettings(planResult);

  if (settings) {
    embed.addFields({ name: 'Réglages du serveur', value: clip(settings), inline: true });
  }

  if (resetPlan) {
    embed.addFields({
      name: '⚠️ Nettoyage',
      value: clip([
        `${resetPlan.toDelete.length} salon(s) existant(s) seront supprimés avant la création.`,
        resetPlan.kept.length ? `Conservé : ${resetPlan.kept.map((channel) => `#${channel.name}`).join(', ')} (salon de la commande).` : null,
      ].filter(Boolean).join('\n')),
      inline: false,
    });
  }

  if (warnings.length) {
    embed.addFields({
      name: 'Avertissements',
      value: summarizeDiagnostics(warnings, { limit: 4, fallback: 'Aucun' }),
      inline: false,
    });
  }

  return embed.setFooter({ text: `${config.branding.name} · Server Builder` });
};

const statusLabels = {
  success: '✅ Serveur créé',
  partial: '🟠 Serveur créé avec des erreurs mineures',
  rolled_back: '↩️ Échec — tout a été annulé',
  blocked: '⛔ Échec',
};

const createServerResultEmbed = ({ templateName, result }) => {
  const { run } = result;
  const embed = new EmbedBuilder()
    .setColor(config.branding.color)
    .setTitle(statusLabels[run.finalStatus] || run.finalStatus)
    .setDescription(clip(`Modèle : **${templateName}**`, DESCRIPTION_LIMIT))
    .addFields({
      name: 'Bilan',
      value: [
        `Étapes réussies : ${run.summary.successCount}/${run.summary.totalSteps}`,
        run.summary.failedCount ? `Échecs : ${run.summary.failedCount}` : null,
        run.summary.skippedCount ? `Ignorées : ${run.summary.skippedCount}` : null,
        result.resetResult ? `Salons nettoyés : ${result.resetResult.results.filter((entry) => entry.ok).length}` : null,
        run.rollback?.attempted
          ? `Annulés : ${run.rollback.results.filter((entry) => entry.ok).length}/${run.rollback.results.length}`
          : null,
      ].filter(Boolean).join('\n'),
      inline: false,
    });

  if (result.errors.length) {
    embed.addFields({ name: 'Erreurs', value: summarizeDiagnostics(result.errors, { limit: 3 }), inline: false });
  }

  if (result.warnings.length) {
    embed.addFields({ name: 'Avertissements', value: summarizeDiagnostics(result.warnings, { limit: 4 }), inline: false });
  }

  const bindings = result.setupSave?.ok ? result.setupSave.record.bindings : null;

  if (bindings && Object.keys(bindings).length) {
    const lines = [];
    if (bindings.welcomeChannelId) lines.push(`Accueil : <#${bindings.welcomeChannelId}>`);
    if (bindings.statusChannelId) lines.push(`Statut du site : <#${bindings.statusChannelId}>`);
    if (bindings.socialsChannelId) lines.push(`Réseaux : <#${bindings.socialsChannelId}>`);
    if (bindings.logsChannelId) lines.push(`Logs : <#${bindings.logsChannelId}>`);
    if (bindings.staffRoleIds?.length) lines.push(`Staff : ${bindings.staffRoleIds.map((id) => `<@&${id}>`).join(' ')}`);
    embed.addFields({ name: 'Fonctions du bot branchées', value: clip(lines.join('\n')), inline: false });
  }

  if (result.resetResult && result.kept?.length) {
    embed.addFields({
      name: 'À faire',
      value: clip(`Tu peux supprimer ${result.kept.map((channel) => `#${channel.name}`).join(', ')} si tu n'en as plus besoin.`),
      inline: false,
    });
  }

  return embed.setFooter({ text: `${config.branding.name} · Server Builder` });
};

const createProgressEmbed = ({ templateName, progress }) => {
  const ratio = progress.total ? Math.min(progress.done / progress.total, 1) : 0;
  const filled = Math.round(ratio * 16);
  const bar = `${'█'.repeat(filled)}${'░'.repeat(16 - filled)}`;

  return new EmbedBuilder()
    .setColor(config.branding.color)
    .setTitle('CONSTRUCTION EN COURS')
    .setDescription(clip([
      `Modèle : **${templateName}**`,
      '',
      `\`${bar}\` ${Math.round(ratio * 100)}%`,
      `${progress.label || '…'} — ${progress.done}/${progress.total}`,
    ].join('\n'), DESCRIPTION_LIMIT));
};

const createTemplateCatalogEmbed = (entries) => new EmbedBuilder()
  .setColor(config.branding.color)
  .setTitle('MODÈLES DISPONIBLES')
  .setDescription(clip(entries.length
    ? entries.map((entry) => `**${entry.slug}** ${entry.source === 'draft' ? '*(brouillon)*' : ''}\n${entry.summary}`).join('\n\n')
    : 'Aucun modèle trouvé dans templates/discord ou templates/drafts.', DESCRIPTION_LIMIT))
  .setFooter({ text: 'Utilise /server preview puis /server setup' });

// Discord renders <t:…:f> in each reader's own language and time zone.
const formatDiscordDate = (isoDate) => {
  const time = Date.parse(isoDate);
  return Number.isNaN(time) ? 'inconnue' : `<t:${Math.floor(time / 1000)}:f>`;
};

const createGuildSetupStatusEmbed = (record) => {
  const embed = new EmbedBuilder()
    .setColor(config.branding.color)
    .setTitle('CONFIGURATION ENREGISTRÉE');

  if (!record) {
    return embed.setDescription('Aucune construction enregistrée pour ce serveur. Lance `/server setup`.');
  }

  const bindings = record.bindings || {};
  const features = record.features || {};

  return embed
    .setDescription(clip([
      `Modèle : **${record.templateName || record.templateSlug}**`,
      `Créé le : ${formatDiscordDate(record.createdAt)}`,
      `${Object.keys(record.created.roles).length} rôles · ${Object.keys(record.created.categories).length} catégories · ${Object.keys(record.created.channels).length} salons`,
    ].join('\n'), DESCRIPTION_LIMIT))
    .addFields({
      name: 'Fonctions branchées',
      value: clip([
        `Accueil : ${bindings.welcomeChannelId ? `<#${bindings.welcomeChannelId}>` : '—'}`,
        `Statut du site : ${bindings.statusChannelId ? `<#${bindings.statusChannelId}>` : '—'}`,
        `Réseaux : ${bindings.socialsChannelId ? `<#${bindings.socialsChannelId}>` : '—'}`,
        `Staff : ${bindings.staffRoleIds?.length ? bindings.staffRoleIds.map((id) => `<@&${id}>`).join(' ') : '—'}`,
        `Compteurs : ${features.counters?.length || 0} · Vocaux temporaires : ${features.tempVoiceHubs?.map((hub) => `<#${hub.channelId}>`).join(' ') || '—'}`,
        `Tickets : ${features.ticketPanels?.map((panel) => `<#${panel.channelId}>`).join(' ') || '—'} · Menu de rôles : ${features.rolePanels?.map((panel) => `<#${panel.channelId}>`).join(' ') || '—'}`,
        '',
        'Les variables du .env restent prioritaires si elles sont renseignées.',
      ].join('\n')),
      inline: false,
    });
};

module.exports = {
  createGuildSetupStatusEmbed,
  createProgressEmbed,
  createServerPreviewEmbed,
  createServerResultEmbed,
  createTemplateCatalogEmbed,
  renderStructure,
};
