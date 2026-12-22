const { PermissionFlagsBits } = require('discord.js');
const config = require('../config');
const { createWelcomeMessage } = require('../embeds/welcomeEmbed');
const logger = require('../utils/logger');
const { getGuildBinding, readGuildSetup } = require('../services/guildSetupStore');
const { requestCounterRefresh } = require('../services/counterService');
const { readGuildProfile } = require('../services/guildProfileStore');
const { giveMemberRole } = require('../services/memberRoleService');
const { isHomeGuild } = require('../utils/homeGuild');

module.exports = {
  name: 'guildMemberAdd',
  async execute(member) {
    requestCounterRefresh(member.guild);
    await giveMemberRole(member);

    // A server delivered as structure only gets no message from the bot.
    if (readGuildSetup(member.guild.id)?.liveFeatures === false) {
      return;
    }

    if (readGuildProfile(member.guild.id)?.welcome?.enabled === false) {
      logger.info('Welcome message disabled for this server', { guildId: member.guild.id });
      return;
    }

    // WELCOME_CHANNEL_ID belongs to the home server (GUILD_ID) only.
    const envChannelId = isHomeGuild(member.guild.id) ? config.welcomeChannelId : '';
    const welcomeChannelId = envChannelId || getGuildBinding(member.guild.id, 'welcomeChannelId');

    if (!welcomeChannelId) {
      logger.warn('Skipping welcome message because no welcome channel is configured', { guildId: member.guild.id });
      return;
    }

    const channel = member.guild.channels.cache.get(welcomeChannelId)
      || await member.guild.channels.fetch(welcomeChannelId).catch(() => null);

    if (!channel || !channel.isTextBased()) {
      logger.warn('Welcome channel not found or not text-based', { guildId: member.guild.id, channelId: welcomeChannelId });
      return;
    }

    const permissions = channel.permissionsFor(member.guild.members.me);
    const canSendMessages = channel.isThread()
      ? permissions?.has(PermissionFlagsBits.SendMessagesInThreads)
      : permissions?.has(PermissionFlagsBits.SendMessages);

    if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !canSendMessages || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
      logger.warn('Missing permissions for welcome message', {
        guildId: member.guild.id,
        channelId: channel.id,
        userId: member.id,
      });
      return;
    }

    try {
      const welcome = createWelcomeMessage(member, readGuildSetup(member.guild.id), {
        // Without "Attach files" the uploaded banner and logo are left out.
        canAttach: permissions.has(PermissionFlagsBits.AttachFiles),
      });
      await channel.send({
        content: `${member}`,
        embeds: welcome.embeds,
        files: welcome.files,
      });
      logger.info('Welcome message sent', { userId: member.id, channelId: channel.id });
    } catch (error) {
      logger.error('Failed to send welcome message', {
        guildId: member.guild.id,
        userId: member.id,
        channelId: channel.id,
        error: error.message,
      });
    }
  },
};
