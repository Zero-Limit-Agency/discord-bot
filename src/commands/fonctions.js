const {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const logger = require('../utils/logger');
const { readGuildSetup } = require('../services/guildSetupStore');
const { syncFeaturePanels } = require('../services/featurePanels');
const { refreshGuildCounters } = require('../services/counterService');
const { resolveGuildBranding } = require('../services/guildBranding');
const {
  parseMessageId,
  parseRoleIds,
  removeChannelFeatures,
  setAutoPublish,
  setAutoReactions,
  setBindings,
  setCounter,
  setPlanning,
  setTempVoiceHub,
  setTicketPanel,
} = require('../services/featureBindingService');
const { parseEmojis } = require('../services/autoReactionService');
const { DEFAULT_TITLE, UPDATE_TITLE } = require('../services/planningService');

/*
 * /fonctions: connects the bot's features to the channels and roles a server
 * already has, without rebuilding anything. Requires "Manage server".
 */

const ephemeral = { flags: MessageFlags.Ephemeral };
const TEXT_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const COUNTER_KINDS = [
  { name: 'Membres', value: 'members' },
  { name: 'Boosts', value: 'boosts' },
  { name: 'Personnes en vocal', value: 'voice' },
  { name: 'Membres en ligne', value: 'online' },
];

const canConfigure = (member) => Boolean(member?.permissions?.has(PermissionFlagsBits.ManageGuild));
const tagOf = (interaction) => interaction.user.tag || interaction.user.username;
const failed = 'Les réglages n\'ont pas pu être enregistrés. Regarde les logs du bot.';

const handleRules = async (interaction) => {
  const channel = interaction.options.getChannel('salon', true);
  const role = interaction.options.getRole('role', true);
  const emoji = interaction.options.getString('emoji') || '✅';
  const messageId = parseMessageId(interaction.options.getString('message', true));
  const message = messageId ? await channel.messages.fetch(messageId).catch(() => null) : null;

  if (!message) {
    return 'Message introuvable dans ce salon. Donne son lien (clic droit > Copier le lien du message) ou son identifiant.';
  }

  if (!require('../services/rolePanelService').isSelfAssignable(role)) {
    return `Le bot ne peut pas donner ${role} : ce rôle est au-dessus du sien.`;
  }

  const record = setBindings(interaction.guild, tagOf(interaction), {
    rulesChannelId: channel.id,
    memberRoleId: role.id,
    rulesReaction: { channelId: channel.id, messageId: message.id, emoji },
  });

  if (!record) return failed;

  await message.react(emoji).catch((error) => logger.warn('Rules reaction could not be added', { error: error.message }));
  return `✅ Règlement branché : cliquer sur ${emoji} sous [ce message](${message.url}) donne ${role}. Ceux qui ont déjà cliqué le reçoivent au prochain démarrage du bot.`;
};

const handleStaff = async (interaction) => {
  const roleIds = parseRoleIds(interaction.options.getString('roles', true))
    .filter((id) => interaction.guild.roles.cache.has(id));

  if (!roleIds.length) {
    return 'Aucun rôle reconnu. Mentionne les rôles, par exemple `@Modérateur @Head of Fortnite`.';
  }

  const record = setBindings(interaction.guild, tagOf(interaction), { staffRoleIds: roleIds });
  return record ? `✅ Staff : ${roleIds.map((id) => `<@&${id}>`).join(' ')}. Ces rôles voient et gèrent les nouveaux tickets.` : failed;
};

const handleTickets = async (interaction) => {
  const panel = interaction.options.getChannel('panneau', true);
  const category = interaction.options.getChannel('categorie');
  const transcripts = interaction.options.getChannel('transcripts');
  const startNumber = interaction.options.getInteger('dernier_numero');
  const record = setTicketPanel(interaction.guild, tagOf(interaction), {
    channelId: panel.id,
    categoryId: category?.id || null,
    transcriptsChannelId: transcripts?.id || null,
    startNumber: startNumber ?? undefined,
  });

  if (!record) return failed;

  const result = await syncFeaturePanels(interaction.guild, record.features).catch((error) => ({ posted: 0, updated: 0, warnings: [error.message] }));
  const lines = [
    `✅ Tickets : bouton dans ${panel}${category ? `, tickets ouverts dans **${category.name}**` : ''}.`,
    `Transcripts : ${record.bindings.transcriptsChannelId ? `<#${record.bindings.transcriptsChannelId}>` : 'salon des logs'} et en message privé, avec une note sur 5.`,
    result.posted ? '🎫 Bouton posté.' : result.updated ? '🔄 Bouton mis à jour.' : null,
    startNumber !== null ? `Prochain ticket : #${String(startNumber + 1).padStart(4, '0')}.` : null,
    ...(result.warnings || []).slice(0, 2).map((warning) => `⚠️ ${warning}`),
  ];
  return lines.filter(Boolean).join('\n');
};

const handleLogs = async (interaction) => {
  const channel = interaction.options.getChannel('salon', true);
  const everything = interaction.options.getBoolean('tout') ?? readGuildSetup(interaction.guildId)?.bindings?.logEverything ?? true;
  const record = setBindings(interaction.guild, tagOf(interaction), { logsChannelId: channel.id, logEverything: everything });
  return record ? `✅ Logs dans ${channel}${everything ? ' : messages modifiés et supprimés, arrivées, départs, rôles, vocaux et salons.' : ' : tickets et alertes seulement.'}` : failed;
};

const handleWelcome = async (interaction) => {
  const channel = interaction.options.getChannel('salon', true);
  const record = setBindings(interaction.guild, tagOf(interaction), { welcomeChannelId: channel.id });
  return record ? `✅ Message de bienvenue posté dans ${channel}. Son texte se règle avec \`/config → Bienvenue\`.` : failed;
};

const handleCounter = async (interaction) => {
  const channel = interaction.options.getChannel('salon', true);
  const kind = interaction.options.getString('type') || 'members';
  const format = interaction.options.getString('format') || '👥・Membres : {count}';

  if (!format.includes('{count}')) {
    return 'Le format doit contenir `{count}`, remplacé par le nombre. Exemple : `👥・Membres : {count}`.';
  }

  const record = setCounter(interaction.guild, tagOf(interaction), { channelId: channel.id, kind, format });

  if (!record) return failed;

  await refreshGuildCounters(interaction.guild).catch(() => null);
  return `✅ Compteur ${channel} : \`${format}\`. Discord limite les changements de nom, il se met à jour toutes les 6 minutes au plus.`;
};

const handleVoice = async (interaction) => {
  const channel = interaction.options.getChannel('salon', true);
  const mode = interaction.options.getString('mode', true);
  const limit = interaction.options.getInteger('places') || 0;
  const fallback = mode === 'numerote' ? `${channel.name} {n}` : '🔊・Salon de {user}';
  let nameFormat = interaction.options.getString('nom') || fallback;

  if (mode === 'numerote' && !nameFormat.includes('{n}')) {
    nameFormat = `${nameFormat} {n}`;
  }

  if (mode === 'perso' && !nameFormat.includes('{user}')) {
    return 'En mode perso, le nom doit contenir `{user}`, remplacé par le pseudo. Exemple : `🔊・Salon de {user}`.';
  }

  const record = setTempVoiceHub(interaction.guild, tagOf(interaction), {
    channelId: channel.id,
    categoryId: channel.parentId || null,
    nameFormat,
    userLimit: limit,
  });

  if (!record) return failed;

  const example = nameFormat.replace(/\{n\}/g, '1').replace(/\{user\}/g, interaction.member.displayName);
  return mode === 'numerote'
    ? `✅ Rejoindre ${channel} crée **${example}**, puis 2, 3… avec les mêmes accès que ${channel}. Ils disparaissent quand ils sont vides.`
    : `✅ Rejoindre ${channel} crée un salon perso, par exemple **${example}**, que son créateur gère. Il disparaît quand il est vide.`;
};

const handleReactions = async (interaction) => {
  const channel = interaction.options.getChannel('salon', true);
  const { emojis, unknown } = parseEmojis(interaction.options.getString('emojis', true), interaction.guild);

  if (!emojis.length) {
    return `Aucun emoji reconnu${unknown.length ? ` (${unknown.slice(0, 5).join(' ')})` : ''}. Exemple : \`❤️ 👍 ✅ :ExempleLogo:\`.`;
  }

  const record = setAutoReactions(interaction.guild, tagOf(interaction), channel.id, emojis);
  if (!record) return failed;
  return [
    `✅ Chaque nouveau message de ${channel} reçoit ${emojis.join(' ')}.`,
    unknown.length ? `⚠️ Pas trouvé sur ce serveur : ${unknown.slice(0, 5).join(' ')}` : null,
  ].filter(Boolean).join('\n');
};

const handlePublish = async (interaction) => {
  const channel = interaction.options.getChannel('salon', true);
  const enabled = interaction.options.getBoolean('actif') !== false;

  if (enabled && channel.type !== ChannelType.GuildAnnouncement) {
    return `${channel} n'est pas un salon d'annonces. Change son type dans ses paramètres (Salon d'annonces), puis recommence.`;
  }

  const record = setAutoPublish(interaction.guild, tagOf(interaction), channel.id, enabled);
  if (!record) return failed;
  return enabled
    ? `✅ Chaque nouveau message de ${channel} est publié automatiquement vers les serveurs qui suivent ce salon (10 par heure au plus, limite de Discord).`
    : `✅ Les messages de ${channel} ne sont plus publiés automatiquement.`;
};

const handlePlanning = async (interaction) => {
  const channel = interaction.options.getChannel('salon', true);
  const role = interaction.options.getRole('role');
  const previous = readGuildSetup(interaction.guildId)?.bindings?.planning || {};
  const title = interaction.options.getString('titre') ?? previous.title;
  const updateTitle = interaction.options.getString('titre_maj') ?? previous.updateTitle;
  const style = interaction.options.getString('style') || previous.style || 'texte';
  const record = setPlanning(interaction.guild, tagOf(interaction), { channelId: channel.id, roleId: role?.id || previous.roleId, title, updateTitle, style });

  if (!record) return failed;
  return [
    `✅ \`/planning\` publie dans ${channel}${role ? ` et mentionne ${role}` : ''}, ${style === 'texte' ? 'en message simple' : 'en embed'}.`,
    `Titre : \`${title || DEFAULT_TITLE}\``,
    `Mise à jour : \`${updateTitle || UPDATE_TITLE}\``,
  ].join('\n');
};

const removable = {
  reglement: ['rulesReaction', 'memberRoleId', 'rulesChannelId'],
  staff: ['staffRoleIds'], logs: ['logsChannelId', 'logEverything'], bienvenue: ['welcomeChannelId'],
};
const handleRemove = async (interaction) => {
  const name = interaction.options.getString('fonction');
  if (Object.hasOwn(removable, name)) {
    const values = Object.fromEntries(removable[name].map(key => [key, null]));
    return setBindings(interaction.guild, tagOf(interaction), values) ? '✅ Fonction débranchée.' : failed;
  }
  const channel = interaction.options.getChannel('salon');
  if (!channel) return 'Choisis une fonction ou un salon.';
  const removed = removeChannelFeatures(interaction.guild, tagOf(interaction), channel.id);

  if (removed === null) return failed;
  return removed ? `✅ ${channel} n'a plus de fonction du bot.` : `${channel} n'avait aucune fonction du bot.`;
};

const mention = (id) => (id ? `<#${id}>` : '—');

const buildSummary = (guild) => {
  const setup = readGuildSetup(guild.id);
  const b = setup?.bindings || {};
  const f = setup?.features || {};
  const voice = (f.tempVoiceHubs || []).map((hub) => `${mention(hub.channelId)} → \`${hub.nameFormat}\`${hub.userLimit ? ` (${hub.userLimit} places)` : ''}`);
  const rules = b.rulesReaction ? `${b.rulesReaction.emoji} sur [le message](https://discord.com/channels/${guild.id}/${b.rulesReaction.channelId}/${b.rulesReaction.messageId}) → <@&${b.memberRoleId}>` : '—';

  return new EmbedBuilder()
    .setColor(resolveGuildBranding(guild).color)
    .setTitle(`Fonctions du bot sur ${guild.name}`)
    .addFields(
      { name: 'Règlement', value: rules },
      { name: 'Staff', value: (b.staffRoleIds || []).map((id) => `<@&${id}>`).join(' ') || '—' },
      { name: 'Tickets', value: (f.ticketPanels || []).map((p) => `Bouton ${mention(p.channelId)} · catégorie ${mention(p.categoryId)} · transcripts ${mention(b.transcriptsChannelId)} · dernier n° ${setup.ticketCounter || 0}`).join('\n') || '—' },
      { name: 'Logs', value: b.logsChannelId ? `${mention(b.logsChannelId)}${b.logEverything ? ' (tout)' : ''}` : '—', inline: true },
      { name: 'Bienvenue', value: mention(b.welcomeChannelId), inline: true },
      { name: 'Compteurs', value: (f.counters || []).map((c) => `${mention(c.channelId)} \`${c.format}\``).join('\n') || '—' },
      { name: 'Vocaux temporaires', value: voice.join('\n') || '—' },
      { name: 'Réactions automatiques', value: (b.autoReactions || []).map((r) => `${mention(r.channelId)} ${r.emojis.join(' ')}`).join('\n') || '—' },
      { name: 'Publication automatique', value: (b.autoPublish || []).map(mention).join(' ') || '—' },
      { name: 'Planning', value: b.planning ? `${mention(b.planning.channelId)}${b.planning.roleId ? ` · <@&${b.planning.roleId}>` : ''} · ${b.planning.style}` : '—' },
    );
};

const HANDLERS = {
  reglement: handleRules,
  staff: handleStaff,
  tickets: handleTickets,
  logs: handleLogs,
  bienvenue: handleWelcome,
  compteur: handleCounter,
  vocal: handleVoice,
  reactions: handleReactions,
  publier: handlePublish,
  planning: handlePlanning,
  retirer: handleRemove,
};

module.exports = {
  buildSummary,
  data: new SlashCommandBuilder()
    .setName('fonctions')
    .setDescription('Brancher les fonctions du bot sur les salons et rôles existants du serveur.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false)
    .addSubcommand((sub) => sub
      .setName('voir')
      .setDescription('Voir les fonctions branchées sur ce serveur.'))
    .addSubcommand((sub) => sub
      .setName('reglement')
      .setDescription('Donner un rôle quand on clique sur une réaction sous le règlement.')
      .addChannelOption((o) => o.setName('salon').setDescription('Le salon du règlement.').setRequired(true).addChannelTypes(...TEXT_TYPES))
      .addStringOption((o) => o.setName('message').setDescription('Lien ou identifiant du message du règlement.').setRequired(true))
      .addRoleOption((o) => o.setName('role').setDescription('Le rôle donné (par exemple Membre).').setRequired(true))
      .addStringOption((o) => o.setName('emoji').setDescription('La réaction à cliquer (✅ par défaut).').setRequired(false).setMaxLength(32)))
    .addSubcommand((sub) => sub
      .setName('staff')
      .setDescription('Les rôles du staff, qui reçoivent les tickets.')
      .addStringOption((o) => o.setName('roles').setDescription('Mentionne les rôles, par exemple @Modérateur @Head of Fortnite.').setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('tickets')
      .setDescription('Le bouton pour ouvrir un ticket, la catégorie des tickets et les transcripts.')
      .addChannelOption((o) => o.setName('panneau').setDescription('Le salon où poster le bouton.').setRequired(true).addChannelTypes(...TEXT_TYPES))
      .addChannelOption((o) => o.setName('categorie').setDescription('La catégorie où les tickets s\'ouvrent.').setRequired(false).addChannelTypes(ChannelType.GuildCategory))
      .addChannelOption((o) => o.setName('transcripts').setDescription('Le salon du staff qui reçoit les transcripts.').setRequired(false).addChannelTypes(...TEXT_TYPES))
      .addIntegerOption((o) => o.setName('dernier_numero').setDescription('Numéro du dernier ticket existant, pour continuer la suite.').setRequired(false).setMinValue(0).setMaxValue(99999)))
    .addSubcommand((sub) => sub
      .setName('logs')
      .setDescription('Le salon des logs.')
      .addChannelOption((o) => o.setName('salon').setDescription('Le salon des logs.').setRequired(true).addChannelTypes(...TEXT_TYPES))
      .addBooleanOption((o) => o.setName('tout').setDescription('Tout journaliser : messages, membres, rôles, vocaux, salons (oui par défaut).').setRequired(false)))
    .addSubcommand((sub) => sub
      .setName('bienvenue')
      .setDescription('Le salon où le bot souhaite la bienvenue aux nouveaux.')
      .addChannelOption((o) => o.setName('salon').setDescription('Le salon de bienvenue.').setRequired(true).addChannelTypes(...TEXT_TYPES)))
    .addSubcommand((sub) => sub
      .setName('compteur')
      .setDescription('Un salon vocal dont le nom affiche un nombre (membres, boosts...).')
      .addChannelOption((o) => o.setName('salon').setDescription('Le salon vocal du compteur.').setRequired(true).addChannelTypes(ChannelType.GuildVoice))
      .addStringOption((o) => o.setName('type').setDescription('Ce qui est compté (membres par défaut).').setRequired(false).addChoices(...COUNTER_KINDS))
      .addStringOption((o) => o.setName('format').setDescription('Nom du salon, {count} = le nombre. Ex : 👥・Membres : {count}').setRequired(false).setMaxLength(90)))
    .addSubcommand((sub) => sub
      .setName('vocal')
      .setDescription('Un salon vocal qui crée un nouveau salon quand on le rejoint.')
      .addChannelOption((o) => o.setName('salon').setDescription('Le salon à rejoindre.').setRequired(true).addChannelTypes(ChannelType.GuildVoice))
      .addStringOption((o) => o.setName('mode').setDescription('Numéroté (Office 1, Office 2...) ou perso (Salon de Pseudo).').setRequired(true).addChoices(
        { name: 'Numéroté', value: 'numerote' },
        { name: 'Perso', value: 'perso' },
      ))
      .addStringOption((o) => o.setName('nom').setDescription('Nom des salons créés : {n} = numéro, {user} = pseudo.').setRequired(false).setMaxLength(90))
      .addIntegerOption((o) => o.setName('places').setDescription('Nombre de places (vide = illimité).').setRequired(false).setMinValue(1).setMaxValue(99)))
    .addSubcommand((sub) => sub
      .setName('reactions')
      .setDescription('Ajouter des réactions à chaque nouveau message d\'un salon (annonces, planning...).')
      .addChannelOption((o) => o.setName('salon').setDescription('Le salon concerné.').setRequired(true).addChannelTypes(...TEXT_TYPES))
      .addStringOption((o) => o.setName('emojis').setDescription('Les réactions, dans l\'ordre. Ex : ❤️ 👍 ✅ :ExempleLogo:').setRequired(true).setMaxLength(300)))
    .addSubcommand((sub) => sub
      .setName('publier')
      .setDescription('Publier automatiquement chaque nouveau message d\'un salon d\'annonces vers ses abonnés.')
      .addChannelOption((o) => o.setName('salon').setDescription('Le salon d\'annonces.').setRequired(true).addChannelTypes(ChannelType.GuildAnnouncement))
      .addBooleanOption((o) => o.setName('actif').setDescription('Oui par défaut ; non pour arrêter.').setRequired(false)))
    .addSubcommand((sub) => sub
      .setName('planning')
      .setDescription('Où /planning publie, quel rôle il mentionne et son titre.')
      .addChannelOption((o) => o.setName('salon').setDescription('Le salon du planning.').setRequired(true).addChannelTypes(...TEXT_TYPES))
      .addRoleOption((o) => o.setName('role').setDescription('Le rôle mentionné à chaque planning.').setRequired(false))
      .addStringOption((o) => o.setName('titre').setDescription('Titre, {semaine} = les dates. Ex : 🗓️ Exemple – Planning de la Semaine ({semaine})').setRequired(false).setMaxLength(200))
      .addStringOption((o) => o.setName('titre_maj').setDescription('Titre des mises à jour. Ex : 📢 Exemple – Planning mis à jour ({semaine})').setRequired(false).setMaxLength(200))
      .addStringOption((o) => o.setName('style').setDescription('Message simple avec l\'image dessous (par défaut) ou embed.').setRequired(false).addChoices(
        { name: 'Message simple', value: 'texte' },
        { name: 'Embed', value: 'embed' },
      )))
    .addSubcommand((sub) => sub
      .setName('retirer')
      .setDescription('Enlever la fonction du bot d\'un salon (compteur, vocal, ticket, réactions, planning).')
      .addChannelOption((o) => o.setName('salon').setDescription('Le salon concerné.'))
      .addStringOption(o => o.setName('fonction').setDescription('Fonction à débrancher').addChoices(...Object.keys(removable).map(value => ({ name: value, value }))))),
  async execute(interaction) {
    if (!interaction.inGuild()) {
      await interaction.reply({ content: 'Cette commande s\'utilise dans un serveur.', ...ephemeral });
      return;
    }

    if (!require('../utils/permissions').isBotOwner(interaction.user?.id) && !canConfigure(interaction.member)) {
      await interaction.reply({ content: 'Il faut la permission **Gérer le serveur**.', ...ephemeral });
      return;
    }

    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'voir') {
      await interaction.reply({ embeds: [buildSummary(interaction.guild)], ...ephemeral });
      return;
    }

    await interaction.deferReply(ephemeral);

    try {
      const content = await HANDLERS[subcommand](interaction);
      logger.info('Feature binding changed', { guildId: interaction.guildId, subcommand, userId: interaction.user.id });
      await interaction.editReply({ content });
    } catch (error) {
      logger.error('Feature binding failed', { guildId: interaction.guildId, subcommand, error: error.message });
      await interaction.editReply({ content: `Erreur : ${error.message}` });
    }
  },
};
