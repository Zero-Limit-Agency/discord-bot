const { EmbedBuilder } = require('discord.js');
const config = require('../config');

const createBaseEmbed = (title, description) => new EmbedBuilder()
  .setColor(config.branding.color)
  .setTitle(title)
  .setDescription(description)
  .setFooter({ text: config.branding.name });

const createLinksEmbeds = () => [
  createBaseEmbed('WEBSITES', 'The official Zero Limit websites.').addFields(
    { name: '\u{1F310} Zero Limit', value: '[zerolimit.agency](https://zerolimit.agency)' },
    { name: '\u{1F916} Zero Limit Bot', value: '[bot.zerolimit.agency](https://bot.zerolimit.agency)' },
    { name: '\u{1F4FA} Zero Limit TV', value: '[tv.zerolimit.agency](https://tv.zerolimit.agency)' },
    { name: '\u{1F4CA} Zero Limit Status', value: '[status.zerolimit.agency](https://status.zerolimit.agency)\nLive status of every Zero Limit service.' },
  ),
  createBaseEmbed('SOCIALS', 'Follow Zero Limit to stay updated.').addFields(
    { name: '\u{1D54F} Zero Limit', value: '[@ZeroLimitDev](https://x.com/ZeroLimitDev)' },
    { name: '\u{1D54F} Zero Limit TV', value: '[@Z0LimitTV](https://x.com/Z0LimitTV)' },
    { name: '\u{1F3B5} TikTok', value: '[@ZeroLimitTV](https://tiktok.com/@ZeroLimitTV)' },
  ),
  createBaseEmbed('FOUNDER', 'The founder of Zero Limit.').addFields(
    { name: '\u{1D54F} X / Twitter', value: '[@nfr33z3r](https://x.com/nfr33z3r)' },
  ),
  createBaseEmbed('DISCORD', 'Invite a friend to the server.').addFields(
    { name: '\u{1F4AC} Discord Invite', value: '[Join the Discord](https://discord.gg/bHyFWm6tnt)' },
  ),
];

module.exports = createLinksEmbeds;
