const {
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const logger = require('../utils/logger');
const {
  DEFAULT_DURATION_HOURS,
  MAX_DURATION_HOURS,
  MAX_QUESTION_LENGTH,
  buildPollPayload,
  formatDuration,
  parseAnswers,
} = require('../services/pollService');

const ephemeral = { flags: MessageFlags.Ephemeral };

const missingChannelPermissions = (channel, botMember, role) => {
  const permissions = channel.permissionsFor(botMember);
  const required = [
    [PermissionFlagsBits.ViewChannel, 'Voir le salon'],
    [PermissionFlagsBits.SendMessages, 'Envoyer des messages'],
    [PermissionFlagsBits.SendPolls, 'Créer des sondages'],
  ];

  if (role && !role.mentionable) {
    required.push([PermissionFlagsBits.MentionEveryone, 'Mentionner tous les rôles']);
  }

  return required.filter(([flag]) => !permissions?.has(flag)).map(([, label]) => label);
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('sondage')
    .setDescription('Publier un sondage Discord (les votes sont comptés par Discord, même bot éteint).')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addStringOption((option) => option
      .setName('question')
      .setDescription('La question posée.')
      .setRequired(true)
      .setMaxLength(MAX_QUESTION_LENGTH))
    .addStringOption((option) => option
      .setName('choix')
      .setDescription('2 à 10 choix séparés par « ; » (ex : 🔥 Valorant ; 🎯 CS2 ; ⚽ EA FC).')
      .setRequired(true)
      .setMaxLength(1000))
    .addIntegerOption((option) => option
      .setName('duree')
      .setDescription(`Durée en heures (1 à ${MAX_DURATION_HOURS}, par défaut ${DEFAULT_DURATION_HOURS}).`)
      .setRequired(false)
      .setMinValue(1)
      .setMaxValue(MAX_DURATION_HOURS))
    .addBooleanOption((option) => option
      .setName('multiple')
      .setDescription('Autoriser plusieurs réponses (par défaut : non).')
      .setRequired(false))
    .addChannelOption((option) => option
      .setName('salon')
      .setDescription('Salon où publier (par défaut : ici).')
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      .setRequired(false))
    .addRoleOption((option) => option
      .setName('mention')
      .setDescription('Rôle à mentionner avec le sondage (facultatif).')
      .setRequired(false)),
  async execute(interaction) {
    const question = interaction.options.getString('question').trim();
    const { answers, errors } = parseAnswers(interaction.options.getString('choix'));

    if (!question) {
      errors.unshift('La question est vide.');
    }

    if (errors.length) {
      await interaction.reply({ content: `❌ Sondage non publié :\n- ${errors.join('\n- ')}`, ...ephemeral });
      return;
    }

    const channel = interaction.options.getChannel('salon') || interaction.channel;
    const role = interaction.options.getRole('mention');
    const missing = channel ? missingChannelPermissions(channel, interaction.guild.members.me, role) : ['Salon introuvable'];

    if (missing.length) {
      await interaction.reply({ content: `Le bot ne peut pas publier dans ${channel ? `<#${channel.id}>` : 'ce salon'} : il lui manque ${missing.join(', ')}.`, ...ephemeral });
      return;
    }

    const durationHours = interaction.options.getInteger('duree') || DEFAULT_DURATION_HOURS;
    const poll = buildPollPayload({
      question,
      answers,
      durationHours,
      multiple: interaction.options.getBoolean('multiple') === true,
    });

    try {
      const message = await channel.send({
        content: role ? `<@&${role.id}>` : undefined,
        allowedMentions: { roles: role ? [role.id] : [] },
        poll,
      });

      logger.info('Poll posted', {
        guildId: interaction.guildId,
        channelId: channel.id,
        userId: interaction.user.id,
        answers: answers.length,
        hours: durationHours,
      });

      await interaction.reply({
        content: `📊 Sondage publié dans <#${channel.id}> pour ${formatDuration(durationHours)} : ${message.url}`,
        ...ephemeral,
      });
    } catch (error) {
      logger.error('Poll could not be posted', { guildId: interaction.guildId, error: error.message });
      await interaction.reply({ content: `Le sondage n'a pas pu être publié : ${error.message}`, ...ephemeral });
    }
  },
};
