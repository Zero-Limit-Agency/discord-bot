const { ChannelType, EmbedBuilder } = require('discord.js');
const config = require('../config');
const { summarizeDiagnostics } = require('../utils/templateDiagnostics');
const { THEMES } = require('../services/colorThemes');
const { parseColor } = require('../services/guildProfileStore');

const FIELD_LIMIT = 1024;
const DESCRIPTION_LIMIT = 4096;
// Discord rejects embeds over 6000 characters: keep a margin for the rest.
const STRUCTURE_BUDGET = 3800;

const plural = (count, singular, pluralForm = `${singular}s`) => `${count} ${count > 1 ? pluralForm : singular}`;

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

  const renderChannel = (channel) => {
    const name = String(channel.payload.name).replace(/\{count\}/g, '…');
    return `┗ ${channelIcon(channel.payload.type)} ${name}${isPrivate(channel.payload.permissionOverwrites) ? ' 🔒' : ''}`;
  };

  channels.filter((channel) => !channel.payload.parent).forEach((channel) => lines.push(renderChannel(channel)));

  categories.forEach((category) => {
    lines.push(`📁 **${category.payload.name}**${isPrivate(category.payload.permissionOverwrites) ? ' 🔒' : ''}`);
    channels
      .filter((channel) => channel.payload.parent === category.templateRef)
      .forEach((channel) => lines.push(renderChannel(channel)));
  });

  return lines.join('\n');
};

/**
 * Splits the structure into embed fields of at most 1024 characters, cut
 * between lines, within a total budget. Returns the field values.
 */
const splitStructure = (structure, budget = STRUCTURE_BUDGET) => {
  const lines = structure.split('\n');
  const chunks = [];
  let current = '';
  let used = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const remaining = lines.length - index;
    const nextLength = current ? current.length + 1 + line.length : line.length;

    if (used + nextLength > budget) {
      const more = `… et ${plural(remaining, 'ligne')} de plus`;
      chunks.push(current && current.length + more.length + 1 <= FIELD_LIMIT ? `${current}\n${more}` : (current || more));
      return chunks;
    }

    if (nextLength > FIELD_LIMIT) {
      chunks.push(current);
      used += current.length;
      current = line;
      continue;
    }

    current = current ? `${current}\n${line}` : line;
  }

  if (current) {
    chunks.push(current);
  }

  return chunks.length ? chunks : ['—'];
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
    afkTimeout: 'Délai AFK',
    preferredLocale: 'Langue',
    systemChannelId: 'Salon système',
    rulesChannelId: 'Salon règles',
    publicUpdatesChannelId: 'Salon mises à jour',
    afkChannelId: 'Salon AFK',
  };
  const values = {
    verificationLevel: { none: 'Aucune', low: 'Faible', medium: 'Moyenne', high: 'Élevée', very_high: 'Très élevée' },
    explicitContentFilter: { disabled: 'Désactivé', members_without_roles: 'Membres sans rôle', all_members: 'Tous les membres' },
    defaultNotifications: { all_messages: 'Tous les messages', only_mentions: 'Mentions seulement' },
  };
  const formatValue = (key, value) => {
    if (key === 'afkTimeout' && Number(value) > 0) {
      return Number(value) >= 3600 ? `${Number(value) / 3600} h` : `${Math.round(Number(value) / 60)} min`;
    }

    return values[key]?.[value] || value;
  };
  // Channel settings hold template refs: show the channel name instead.
  const channelNames = new Map(planResult.plan.phases
    .flatMap((phase) => phase.steps)
    .filter((step) => step.action === 'create_channel')
    .map((step) => [step.templateRef, step.payload.name]));

  return [
    ...Object.entries(settings).map(([key, value]) => `${labels[key] || key} : ${formatValue(key, value)}`),
    ...Object.entries(channelRefs).map(([key, value]) => `${labels[key] || key} : ${channelNames.get(value) || value}`),
  ].join('\n');
};

const describeFeatures = (summary) => {
  const parts = [
    summary.counters ? plural(summary.counters, 'compteur') : null,
    summary.tempVoiceHubs ? plural(summary.tempVoiceHubs, 'vocal temporaire', 'vocaux temporaires') : null,
    summary.ticketPanels ? 'tickets' : null,
    summary.rolePanels ? 'menu de rôles' : null,
  ].filter(Boolean);

  return parts.length ? `Fonctions : ${parts.join(' · ')}` : null;
};

const describeLook = (template) => {
  const theme = THEMES[template?.theme];
  const parts = [
    template?.style ? `Style : ${template.style}` : null,
    theme ? `Couleur : ${theme.label}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
};

const createServerPreviewEmbed = ({ planResult, summary, warnings = [], resetPlan = null, title = 'APERÇU DU SERVEUR' }) => {
  const embed = new EmbedBuilder()
    .setColor(parseColor(planResult.template?.branding?.color) ?? config.branding.color)
    .setTitle(title)
    .setDescription(clip([
      `**${planResult.template.name}**`,
      planResult.template.description || null,
      '',
      [plural(summary.roles, 'rôle'), plural(summary.categories, 'catégorie'), plural(summary.channels, 'salon'), plural(summary.embeds, 'message')].join(' · '),
      describeFeatures(summary),
      describeLook(planResult.template),
    ].filter((line) => line !== null).join('\n'), DESCRIPTION_LIMIT));

  const structureChunks = splitStructure(renderStructure(planResult));
  embed.addFields(
    ...structureChunks.map((value, index) => ({
      name: structureChunks.length > 1 ? `Structure (${index + 1}/${structureChunks.length})` : 'Structure',
      value: clip(value),
      inline: false,
    })),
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
        `Règles : ${bindings.rulesChannelId ? `<#${bindings.rulesChannelId}>` : '—'}`,
        `Statut du site : ${bindings.statusChannelId ? `<#${bindings.statusChannelId}>` : '—'}`,
        `Réseaux : ${bindings.socialsChannelId ? `<#${bindings.socialsChannelId}>` : '—'}`,
        `Logs : ${bindings.logsChannelId ? `<#${bindings.logsChannelId}>` : '—'}`,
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
