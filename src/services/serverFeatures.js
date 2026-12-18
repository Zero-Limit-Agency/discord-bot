/*
 * Live features a template can switch on, per channel:
 *   - "counter": "members" | "boosts" | "voice" | "online"   (set by the layout)
 *   - "tempVoice": true | { "name": "🔊 Salon de {user}", "userLimit": 4 }
 *   - "ticketPanel": true | { "title", "description", "buttonLabel", "categoryId" }
 *   - "rolePanel": { "title", "description", "roles": ["role-ref", ...] }
 *
 * After a setup, the template refs are turned into Discord IDs and stored
 * with the guild setup so the bot can run them later.
 */

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanString = (value, max = 4000) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

const emptyFeatures = () => ({
  counters: [],
  tempVoiceHubs: [],
  ticketPanels: [],
  rolePanels: [],
});

const MAX_ROLE_PANEL_OPTIONS = 25;

const clampLimit = (value) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? Math.min(number, 99) : 0;
};

/**
 * Lists the features declared by a (normalized) template, still using
 * template refs. Used by validation and by the setup summary.
 */
const listTemplateFeatures = (template) => {
  const channels = Array.isArray(template?.channels) ? template.channels : [];

  return {
    counters: channels.filter((channel) => isPlainObject(channel) && channel.counter),
    tempVoiceHubs: channels.filter((channel) => isPlainObject(channel) && channel.tempVoice),
    ticketPanels: channels.filter((channel) => isPlainObject(channel) && channel.ticketPanel),
    rolePanels: channels.filter((channel) => isPlainObject(channel) && channel.rolePanel),
  };
};

const collectSetupFeatures = (template, created) => {
  const features = emptyFeatures();

  if (!template || !created) {
    return features;
  }

  const declared = listTemplateFeatures(template);
  const channelIdOf = (channel) => created.channels?.[channel.id] || null;

  declared.counters.forEach((channel) => {
    const channelId = channelIdOf(channel);

    if (channelId) {
      features.counters.push({ channelId, kind: channel.counter, format: channel.name });
    }
  });

  declared.tempVoiceHubs.forEach((channel) => {
    const channelId = channelIdOf(channel);
    const options = isPlainObject(channel.tempVoice) ? channel.tempVoice : {};

    if (channelId) {
      features.tempVoiceHubs.push({
        channelId,
        categoryId: created.categories?.[channel.categoryId] || null,
        nameFormat: cleanString(options.name, 90) || '🔊 Salon de {user}',
        userLimit: clampLimit(options.userLimit),
      });
    }
  });

  declared.ticketPanels.forEach((channel) => {
    const channelId = channelIdOf(channel);
    const options = isPlainObject(channel.ticketPanel) ? channel.ticketPanel : {};

    if (channelId) {
      features.ticketPanels.push({
        channelId,
        categoryId: created.categories?.[options.categoryId || channel.categoryId] || null,
        title: cleanString(options.title, 256) || '🎫 Besoin d\'aide ?',
        description: cleanString(options.description, 2000)
          || 'Clique sur le bouton ci-dessous pour ouvrir un ticket privé avec l\'équipe.',
        buttonLabel: cleanString(options.buttonLabel, 80) || 'Ouvrir un ticket',
      });
    }
  });

  declared.rolePanels.forEach((channel) => {
    const channelId = channelIdOf(channel);
    const options = isPlainObject(channel.rolePanel) ? channel.rolePanel : {};
    const roleIds = (Array.isArray(options.roles) ? options.roles : [])
      .map((roleRef) => created.roles?.[roleRef])
      .filter(Boolean)
      .slice(0, MAX_ROLE_PANEL_OPTIONS);

    if (channelId && roleIds.length) {
      features.rolePanels.push({
        channelId,
        roleIds,
        title: cleanString(options.title, 256) || '🎭 Choisis tes rôles',
        description: cleanString(options.description, 2000)
          || 'Sélectionne les rôles que tu veux dans le menu ci-dessous. Retire-les de la même façon.',
      });
    }
  });

  return features;
};

module.exports = {
  MAX_ROLE_PANEL_OPTIONS,
  collectSetupFeatures,
  emptyFeatures,
  listTemplateFeatures,
};
