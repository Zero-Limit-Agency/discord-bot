const logger = require('../utils/logger');
const { readGuildSetup, saveGuildSetup, updateGuildSetup } = require('./guildSetupStore');
const { emptyFeatures } = require('./serverFeatures');

/*
 * Connects the bot's features to channels and roles that already exist on a
 * server the bot did not build (/fonctions). It writes the same setup record
 * as the server builder, so tickets, temporary voice channels, counters, logs,
 * the welcome message and the rules reaction work exactly the same way.
 *
 * A server without a record gets an empty one first ("adopted": true).
 */

const MAX_TEMP_VOICE_NAME = 90;

const ensureGuildSetup = (guild, userTag) => {
  if (readGuildSetup(guild.id)) {
    return true;
  }

  const saved = saveGuildSetup({ guildId: guild.id, templateSlug: null, templateName: null, runtimeRefs: {}, bindings: {}, createdBy: userTag });

  if (!saved.ok) {
    return false;
  }

  updateGuildSetup(guild.id, (setup) => ({ ...setup, adopted: true, language: setup.language || 'fr' }));
  logger.info('Guild setup created for an existing server', { guildId: guild.id });
  return true;
};

const withFeatures = (setup) => ({ ...emptyFeatures(), ...(setup.features || {}) });

/** Applies `mutate(setup)` to the record, creating it first if needed. */
const changeSetup = (guild, userTag, mutate) => {
  if (!ensureGuildSetup(guild, userTag)) {
    return null;
  }

  return updateGuildSetup(guild.id, (setup) => mutate({ ...setup, bindings: { ...(setup.bindings || {}) }, features: withFeatures(setup) }));
};

const setBindings = (guild, userTag, values) => changeSetup(guild, userTag, (setup) => {
  Object.entries(values).forEach(([key, value]) => {
    if (value === null || value === undefined) {
      delete setup.bindings[key];
    } else {
      setup.bindings[key] = value;
    }
  });
  return setup;
});

/** Replaces the feature entry of the same channel in `list` (one feature per channel). */
const upsertByChannel = (list, entry) => [...(list || []).filter((item) => item.channelId !== entry.channelId), entry];

const setTicketPanel = (guild, userTag, { channelId, categoryId, transcriptsChannelId, startNumber }) => changeSetup(guild, userTag, (setup) => {
  const panels = setup.features.ticketPanels || [];
  const previous = panels.find(item => item.channelId === channelId) || {};
  setup.features.ticketPanels = upsertByChannel(panels, {
    ...previous,
    channelId,
    categoryId: categoryId || previous.categoryId || null,
    title: previous.title || '',
    description: previous.description || '',
    buttonLabel: previous.buttonLabel || '',
  });

  if (transcriptsChannelId) {
    setup.bindings.transcriptsChannelId = transcriptsChannelId;
  }

  if (Number.isInteger(startNumber) && startNumber >= 0) {
    setup.ticketCounter = startNumber;
  }

  return setup;
});

const setCounter = (guild, userTag, { channelId, kind, format }) => changeSetup(guild, userTag, (setup) => {
  setup.features.counters = upsertByChannel(setup.features.counters, { channelId, kind, format });
  return setup;
});

const setTempVoiceHub = (guild, userTag, { channelId, categoryId, nameFormat, userLimit }) => changeSetup(guild, userTag, (setup) => {
  setup.features.tempVoiceHubs = upsertByChannel(setup.features.tempVoiceHubs, {
    channelId,
    categoryId: categoryId || null,
    nameFormat: String(nameFormat || '').trim().slice(0, MAX_TEMP_VOICE_NAME),
    userLimit: Number.isInteger(userLimit) && userLimit > 0 ? Math.min(userLimit, 99) : 0,
  });
  return setup;
});

/** Reactions added to every new message of a channel; an empty list removes them. */
const setAutoReactions = (guild, userTag, channelId, emojis) => changeSetup(guild, userTag, (setup) => {
  const others = (setup.bindings.autoReactions || []).filter((entry) => entry.channelId !== channelId);
  setup.bindings.autoReactions = emojis.length ? [...others, { channelId, emojis }] : others;
  return setup;
});

/** Announcement channels whose new messages are published to followers. */
const setAutoPublish = (guild, userTag, channelId, enabled) => changeSetup(guild, userTag, (setup) => {
  const others = (setup.bindings.autoPublish || []).filter((id) => id !== channelId);
  setup.bindings.autoPublish = enabled ? [...others, channelId] : others;
  return setup;
});

/** Where /planning posts, which role it pings, its title and its look. */
const setPlanning = (guild, userTag, { channelId, roleId, title, updateTitle, style }) => changeSetup(guild, userTag, (setup) => {
  setup.bindings.planning = {
    channelId,
    roleId: roleId || null,
    title: title || null,
    updateTitle: updateTitle || null,
    style: style || 'texte',
  };
  return setup;
});

/** Removes every feature tied to one channel (counter, voice hub, ticket panel, reactions, planning). */
const removeChannelFeatures = (guild, userTag, channelId) => {
  let removed = 0;
  const record = changeSetup(guild, userTag, (setup) => {
    ['counters', 'tempVoiceHubs', 'ticketPanels'].forEach((key) => {
      const before = (setup.features[key] || []).length;
      setup.features[key] = (setup.features[key] || []).filter((item) => item.channelId !== channelId);
      removed += before - setup.features[key].length;
    });

    const reactions = setup.bindings.autoReactions || [];
    setup.bindings.autoReactions = reactions.filter((entry) => entry.channelId !== channelId);
    removed += reactions.length - setup.bindings.autoReactions.length;

    const published = setup.bindings.autoPublish || [];
    setup.bindings.autoPublish = published.filter((id) => id !== channelId);
    removed += published.length - setup.bindings.autoPublish.length;

    if (setup.bindings.planning?.channelId === channelId) {
      delete setup.bindings.planning;
      removed += 1;
    }

    return setup;
  });
  return record ? removed : null;
};

/** Staff role IDs from a text such as "<@&1> <@&2> 3". */
const parseRoleIds = (text) => Array.from(new Set(String(text || '').match(/\d{17,20}/g) || []));

/** Message ID from a message link or a raw ID. */
const parseMessageId = (text) => {
  const ids = String(text || '').match(/\d{17,20}/g) || [];
  return ids.length ? ids[ids.length - 1] : null;
};

module.exports = {
  ensureGuildSetup,
  parseMessageId,
  parseRoleIds,
  removeChannelFeatures,
  setAutoPublish,
  setAutoReactions,
  setBindings,
  setPlanning,
  setCounter,
  setTempVoiceHub,
  setTicketPanel,
};
