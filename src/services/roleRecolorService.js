const logger = require('../utils/logger');
const { THEMES, normalizeThemeName } = require('./colorThemes');
const { updateGuildSetup } = require('./guildSetupStore');

/*
 * Switches the roles created by the server builder from one color theme to
 * another, shade by shade. Only roles the builder created AND that still
 * carry a color of the old theme are touched: a role recolored by hand
 * keeps its color.
 */

const getRoleColor = (role) => {
  const value = role?.colors?.primaryColor ?? role?.color ?? 0;
  return Number(value).toString(16).padStart(6, '0').toUpperCase();
};

const recolorBuiltRoles = async (guild, setup, toTheme, { reason = 'Server color theme changed' } = {}) => {
  const target = normalizeThemeName(toTheme);
  const source = normalizeThemeName(setup?.theme) || 'bleu';
  const result = { recolored: 0, skipped: 0, failed: 0, fromTheme: source, toTheme: target };

  if (!guild || !setup || !target) {
    return result;
  }

  const fromScale = THEMES[source].scale;
  const toScale = THEMES[target].scale;

  for (const roleId of Object.values(setup.created?.roles || {})) {
    const role = guild.roles.cache.get(roleId);
    const index = role ? fromScale.indexOf(getRoleColor(role)) : -1;

    if (!role || index === -1 || !role.editable) {
      result.skipped += 1;
      continue;
    }

    try {
      await role.edit({ colors: { primaryColor: Number.parseInt(toScale[index], 16) }, reason });
      result.recolored += 1;
    } catch (error) {
      result.failed += 1;
      logger.warn('Role could not be recolored', { guildId: guild.id, roleId, error: error.message });
    }
  }

  updateGuildSetup(guild.id, (record) => ({ ...record, theme: target }));
  logger.info('Built roles recolored', { guildId: guild.id, ...result });
  return result;
};

/**
 * Recolors the embeds the bot posted in the channels it built (welcome,
 * rules, panels...). mapColor(int) returns the new color or null to keep.
 * Only the last messages of each channel are looked at.
 */
const recolorBotEmbeds = async (guild, setup, mapColor, { messagesPerChannel = 25 } = {}) => {
  const result = { messages: 0, failed: 0 };
  const botUserId = guild?.members?.me?.id || guild?.client?.user?.id;

  if (!guild || !setup || !botUserId) {
    return result;
  }

  for (const channelId of Object.values(setup.created?.channels || {})) {
    const channel = guild.channels.cache.get(channelId);

    if (!channel?.isTextBased?.() || !channel.messages?.fetch) {
      continue;
    }

    const recent = await channel.messages.fetch({ limit: messagesPerChannel }).catch(() => null);

    for (const message of recent ? recent.values() : []) {
      if (message.author?.id !== botUserId || !message.embeds?.length) {
        continue;
      }

      let changed = false;
      // Uploaded images must still point to their file, or Discord shows them twice.
      const own = new Map([...(message.attachments?.values?.() || [])].map((file) => [String(file.url).split('?')[0], `attachment://${file.name}`]));
      const relink = (json) => {
        for (const [part, key] of [['image', 'url'], ['thumbnail', 'url'], ['author', 'icon_url'], ['footer', 'icon_url']]) {
          const target = own.get(String(json[part]?.[key]).split('?')[0]);
          if (target) json[part] = { ...json[part], [key]: target };
        }
        return json;
      };
      const embeds = message.embeds.map((embed) => {
        const json = relink(structuredClone(embed.toJSON()));
        const next = Number.isInteger(json.color) ? mapColor(json.color) : null;

        if (next === null || next === json.color) {
          return json;
        }

        changed = true;
        return { ...json, color: next };
      });

      if (!changed) {
        continue;
      }

      try {
        await message.edit({ embeds });
        result.messages += 1;
      } catch (error) {
        result.failed += 1;
        logger.warn('Bot embed could not be recolored', { guildId: guild.id, channelId, error: error.message });
      }
    }
  }

  logger.info('Bot embeds recolored', { guildId: guild.id, ...result });
  return result;
};

/**
 * Color mapping from one theme to another, shade by shade.
 */
const themeColorMapper = (fromTheme, toTheme) => {
  const fromScale = THEMES[normalizeThemeName(fromTheme) || 'bleu'].scale;
  const toScale = THEMES[normalizeThemeName(toTheme)]?.scale;

  return (color) => {
    const index = fromScale.indexOf(color.toString(16).padStart(6, '0').toUpperCase());
    return index === -1 || !toScale ? null : Number.parseInt(toScale[index], 16);
  };
};

module.exports = { recolorBotEmbeds, recolorBuiltRoles, themeColorMapper };
