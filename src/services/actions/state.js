const community = require('../maintenanceCommunity');
const { readGuildSetup } = require('../guildSetupStore');
const { readGuildProfile } = require('../guildProfileStore');
const { readGuildTemplate } = require('../guildTemplateStore');
const { readMaintenanceState } = require('../maintenanceService');
const { listGuildSubscriptions } = require('../youtubeStore');
const { grouped } = require('../store');
const { download } = require('../../utils/download');

const ordered = collection => [...collection.values()].sort((a,b) => a.id.localeCompare(b.id));
const bits = permissions => String(permissions?.bitfield ?? permissions ?? 0);
function channelState(c) {
  return {
    id: c.id, type: c.type, name: c.name, parentId: c.parentId, position: c.rawPosition,
    topic: c.topic, userLimit: c.userLimit, nsfw: c.nsfw, bitrate: c.bitrate, rateLimitPerUser: c.rateLimitPerUser,
    permissions: ordered(c.permissionOverwrites?.cache || []).map(o =>
      ({ id: o.id, type: o.type, allow: bits(o.allow), deny: bits(o.deny) })),
  };
}
async function state(guild, backup = false) {
  const id = guild.id;
  const emojis = [];
  for (const emoji of ordered(guild.emojis.cache)) {
    const extension = emoji.animated ? 'gif' : 'png';
    const url = emoji.imageURL({ extension });
    const data = backup ? (await download({ url, contentType: 'image/' + extension })).toString('base64') : undefined;
    emojis.push({ id: emoji.id, name: emoji.name, animated: emoji.animated, url, data, roles: [...emoji.roles.cache.keys()] });
  }
  return {
    guildId: id, name: guild.name, community: await community.capture(guild),
    roles: ordered(guild.roles.cache).map(role => ({ id: role.id, name: role.name, position: role.rawPosition,
      permissions: bits(role.permissions), color: role.color, managed: role.managed, hoist: role.hoist, mentionable: role.mentionable })),
    channels: ordered(guild.channels.cache).filter(c => !c.isThread?.()).map(channelState),
    automod: ordered(await guild.autoModerationRules.fetch()).map(rule => rule.toJSON()),
    emojis, setup: readGuildSetup(id), profile: readGuildProfile(id), template: readGuildTemplate(id),
    maintenance: readMaintenanceState(id), youtube: listGuildSubscriptions(id), voices: grouped('temp-voice')[id],
  };
}
module.exports = { state };
