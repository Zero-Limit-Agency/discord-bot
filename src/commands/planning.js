const {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const logger = require('../utils/logger');
const { getGuildBinding } = require('../services/guildSetupStore');
const { resolveGuildBranding, resolveGuildLogo } = require('../services/guildBranding');
const { buildPlanningPayload, formatWeek, planningWeek } = require('../services/planningService');

/*
 * /planning image: posts the week's planning with the uploaded picture or
 * file, the week's dates, the planning role and the server's color. The
 * channel, role, title and look come from /planning-config; reactions come
 * from /reactions on that channel.
 */

const ephemeral = { flags: MessageFlags.Ephemeral };

const missingBotPermissions = (channel, botMember, role, embed) => {
  const permissions = channel.permissionsFor(botMember);
  const required = [
    [PermissionFlagsBits.ViewChannel, 'Voir le salon'],
    [PermissionFlagsBits.SendMessages, 'Envoyer des messages'],
    [PermissionFlagsBits.AttachFiles, 'Joindre des fichiers'],
  ];

  if (embed) required.push([PermissionFlagsBits.EmbedLinks, 'Intégrer des liens']);
  if (role && !role.mentionable) required.push([PermissionFlagsBits.MentionEveryone, 'Mentionner tous les rôles']);

  return required.filter(([flag]) => !permissions?.has(flag)).map(([, label]) => label);
};

const canPostIn = (channel, member) => {
  const permissions = channel.permissionsFor(member);
  return Boolean(permissions?.has(PermissionFlagsBits.ManageGuild)
    || (permissions?.has(PermissionFlagsBits.ViewChannel) && permissions.has(PermissionFlagsBits.SendMessages)));
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('planning')
    .setDescription('Publier le planning de la semaine avec ton image ou ton fichier.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setDMPermission(false)
    .addAttachmentOption((o) => o.setName('image').setDescription('L\'image (ou le fichier) du planning.').setRequired(true))
    .addStringOption((o) => o.setName('debut').setDescription('Premier jour de la semaine, ex : 02.11 (par défaut : cette semaine, ou la prochaine le week-end).').setRequired(false).setMaxLength(10))
    .addBooleanOption((o) => o.setName('mise_a_jour').setDescription('Annoncer une mise à jour du planning déjà publié.').setRequired(false))
    .addStringOption((o) => o.setName('message').setDescription('Remplacer le texte sous le titre.').setRequired(false).setMaxLength(1500))
    .addChannelOption((o) => o.setName('salon').setDescription('Salon où publier (par défaut : celui de /planning-config, sinon ici).').setRequired(false).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addRoleOption((o) => o.setName('role').setDescription('Rôle à mentionner (par défaut : celui de /planning-config).').setRequired(false)),
  async execute(interaction) {
    if (!interaction.inGuild()) {
      await interaction.reply({ content: 'Cette commande s\'utilise dans un serveur.', ...ephemeral });
      return;
    }

    const guild = interaction.guild;
    const settings = getGuildBinding(guild.id, 'planning') || {};
    const attachment = interaction.options.getAttachment('image', true);
    const startText = interaction.options.getString('debut');
    const week = planningWeek(new Date(), startText || '');

    if (!week) {
      await interaction.reply({ content: `Date « ${startText} » non comprise. Écris le premier jour comme \`02.11\`.`, ...ephemeral });
      return;
    }

    const channel = interaction.options.getChannel('salon')
      || (settings.channelId && (guild.channels.cache.get(settings.channelId) || await guild.channels.fetch(settings.channelId).catch(() => null)))
      || interaction.channel;
    const role = interaction.options.getRole('role') || (settings.roleId ? guild.roles.cache.get(settings.roleId) : null);
    const style = settings.style || 'texte';

    if (!channel) {
      await interaction.reply({ content: 'Salon du planning introuvable.', ...ephemeral });
      return;
    }

    if (!interaction.options.getBoolean('staffPanel') && !require('../utils/permissions').isBotOwner(interaction.user.id) && !canPostIn(channel, interaction.member)) {
      await interaction.reply({ content: `Tu ne peux pas écrire dans <#${channel.id}>.`, ...ephemeral });
      return;
    }

    const missing = missingBotPermissions(channel, guild.members.me, role, style === 'embed');

    if (missing.length) {
      await interaction.reply({ content: `Le bot ne peut pas publier dans <#${channel.id}> : il lui manque ${missing.join(', ')}.`, ...ephemeral });
      return;
    }

    await interaction.deferReply(ephemeral);

    try {
      const message = await channel.send(buildPlanningPayload({
        attachment: { ...attachment, url: await require('../utils/download').download(attachment, { pdf: true }) },
        week,
        roleId: role?.id,
        update: interaction.options.getBoolean('mise_a_jour') === true,
        title: settings.title,
        updateTitle: settings.updateTitle,
        text: interaction.options.getString('message')?.replace(/\\n/g, '\n'),
        style,
        branding: resolveGuildBranding(guild),
        logo: resolveGuildLogo(guild),
      }));

      logger.info('Planning posted', { guildId: guild.id, channelId: channel.id, userId: interaction.user.id, week: formatWeek(week) });
      await interaction.editReply({ content: `🗓️ Planning du ${formatWeek(week)} publié : ${message.url}` });
    } catch (error) {
      logger.error('Planning could not be posted', { guildId: guild.id, error: error.message });
      await interaction.editReply({ content: `Le planning n'a pas pu être publié : ${error.message}` });
    }
  },
};
