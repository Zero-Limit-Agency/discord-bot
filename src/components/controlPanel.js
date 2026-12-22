const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelSelectMenuBuilder, FileUploadBuilder, LabelBuilder,
  MessageFlags, ModalBuilder, PermissionFlagsBits, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { isBotOwner } = require('../utils/permissions');
const { createGuildProfileMessage } = require('../embeds/guildProfileEmbed');
const { listColorThemes } = require('../services/colorThemes');
const { LANGUAGES, t, resolveGuildLanguage } = require('../i18n');
const { getGuildBinding, updateGuildSetup } = require('../services/guildSetupStore');
const { updateGuildProfile } = require('../services/guildProfileStore');
const privateChannel = require('../utils/privateChannel');
const { EXPIRING_LINK_ERROR, isExpiringLink, removeGuildImage, saveGuildImage } = require('../services/guildImageStore');
const store = require('../services/store');

const ephemeral = { flags: MessageFlags.Ephemeral };
const row = (...items) => new ActionRowBuilder().addComponents(...items);
const button = (key, label, style = ButtonStyle.Secondary) => new ButtonBuilder()
  .setCustomId('zl:' + key).setLabel(label).setStyle(style);
const menu = (key, label, options) => new StringSelectMenuBuilder()
  .setCustomId('zl:' + key).setPlaceholder(label).addOptions(options);

// Bind methods to the original Discord interaction, including its response state.
function adapt(i, name, values) {
  const options = new Proxy(i.options || {}, {
    get(target, key) {
      if (key === 'getSubcommand') return () => name;
      if (values) return field => values[field] ?? null;
      return typeof target[key] === 'function' ? target[key].bind(target) : target[key];
    },
  });
  return new Proxy(i, { get(target, key) {
    if (key === 'options') return options;
    return typeof target[key] === 'function' ? target[key].bind(target) : target[key];
  } });
}

function show(i) {
  return i.reply({ ...ephemeral, ...createGuildProfileMessage(i.guild), components: [
    row(button('look', 'Apparence', ButtonStyle.Primary), button('profil', 'Identité du bot'), button('bienvenue', 'Bienvenue'), button('site', 'Site')),
    row(menu('theme', 'Couleur des messages', listColorThemes().map(({ label, value }) => ({ label, value })))),
    row(menu('langue', 'Langue', Object.entries(LANGUAGES).map(([value, entry]) => ({ label: entry.label, value })))),
    row(button('voir', 'Voir les fonctions'), button('reset', 'Réinitialiser', ButtonStyle.Danger)),
  ] });
}

function announce(i) {
  return i.reply({ ...ephemeral, content: 'Où publier l’annonce ?', components: [
    row(new ChannelSelectMenuBuilder().setCustomId('zl:destination').setChannelTypes(0, 5).setPlaceholder('Salon de publication')),
  ] });
}

const forms = {
  look: ['Apparence', ['nom', 'Nom affiché', 80], ['pied', 'Pied de page', 120], ['hex', 'Code couleur #0461EA', 7], ['logo', 'Logo', 'file'], ['lien', 'Lien HTTPS du logo', 500]],
  profil: ['Identité du bot', ['nom', 'Pseudo', 32], ['icone', 'Avatar', 'file'], ['banniere', 'Bannière', 'file']],
  bienvenue: ['Bienvenue', ['titre', 'Titre', 256], ['message', 'Message', 1500], ['image', 'Bannière', 'file'], ['style', 'Style (carte ou classique)', 10]],
  site: ['Site surveillé', ['lien', 'Adresse HTTPS', 500, true]],
  annonce: ['Annonce', ['title', 'Titre', 256, true], ['message', 'Message', 4000, true], ['image', 'Image HTTPS', 500], ['color', 'Couleur #0461EA', 7], ['mention', 'Mention', 'mention']],
  depot: ['Publier le planning', ['image', 'Image ou PDF', 'file', true], ['debut', 'Premier jour (JJ.MM)', 10], ['message', 'Message', 1500]],
};

function modal(name, context = '') {
  const [title, ...fields] = forms[name];
  const form = new ModalBuilder().setCustomId('zl:submit:' + name + context).setTitle(title);
  for (const [key, label, type, required = false] of fields) {
    const item = new LabelBuilder().setLabel(label);
    if (type === 'file') item.setFileUploadComponent(new FileUploadBuilder()
      .setCustomId(key).setRequired(required).setMinValues(required ? 1 : 0).setMaxValues(1));
    else if (type === 'mention') item.setStringSelectMenuComponent(new StringSelectMenuBuilder()
      .setCustomId(key).addOptions({ label: 'Aucune', value: 'none', default: true },
        { label: '@here', value: 'here' }, { label: '@everyone', value: 'everyone' }));
    else item.setTextInputComponent(new TextInputBuilder().setCustomId(key).setRequired(required)
      .setMaxLength(type).setStyle(type > 500 ? TextInputStyle.Paragraph : TextInputStyle.Short));
    form.addLabelComponents(item);
  }
  return form;
}

function readFields(i, name) {
  const values = {};
  for (const [key, , type] of forms[name].slice(1)) {
    if (type === 'file') values[key] = i.fields.getUploadedFiles(key)?.first();
    else if (type === 'mention') values[key] = i.fields.getStringSelectValues(key)[0];
    else values[key] = i.fields.getTextInputValue(key)?.trim() || null;
  }
  return values;
}

async function appearance(i, values) {
  if (values.hex && !/^#?[a-f0-9]{6}$/i.test(values.hex)) return i.reply({ ...ephemeral, content: 'Code hexadécimal invalide.' });
  if (values.lien && !/^https:\/\//.test(values.lien)) return i.reply({ ...ephemeral, content: 'Adresse HTTPS requise.' });
  if (isExpiringLink(values.lien)) return i.reply({ ...ephemeral, content: EXPIRING_LINK_ERROR });
  await i.deferReply(ephemeral);
  const logo = values.logo ? await saveGuildImage('logos', i.guildId, values.logo) : null;
  if (logo?.error) return i.editReply({ content: logo.error });
  if (!logo && values.lien) removeGuildImage('logos', i.guildId);
  const result = updateGuildProfile(i.guildId, draft => {
    if (values.nom) draft.branding.name = values.nom;
    if (values.pied) draft.branding.footer = values.pied;
    if (values.hex) draft.branding.color = parseInt(values.hex.replace('#', ''), 16);
    if (logo) {
      draft.branding.logoFile = logo.file;
      delete draft.branding.logoUrl;
    } else if (values.lien) {
      draft.branding.logoUrl = values.lien;
      delete draft.branding.logoFile;
    }
    return draft;
  }, i.user.id);
  if (!result.ok) throw new Error(result.error);
  await store.flush(i.guildId);
  await require('../services/featurePanels').refreshFeaturePanels(i.guild);
  return i.editReply(createGuildProfileMessage(i.guild));
}

async function postPlanningPanel(i, channel) {
  const label = t(resolveGuildLanguage(i.guild), 'planning.publish');
  const message = await channel.send({ components: [row(button('planning', label, ButtonStyle.Primary))] });
  updateGuildSetup(i.guildId, current => ({ ...current, bindings: { ...current.bindings,
    planningPanel: { channelId: channel.id, messageId: message.id } } }));
}

async function route(i) {
  const [, action, name, id] = i.customId.split(':');
  const refuse = () => i.reply({ ...ephemeral, content: 'Accès refusé ou panneau expiré.' });
  if (!i.guildId) return refuse();
  const staff = action === 'planning' || (action === 'submit' && name === 'depot');
  if (staff) {
    const saved = getGuildBinding(i.guildId, 'planningPanel');
    const target = getGuildBinding(i.guildId, 'planning');
    if (!saved || saved.channelId !== i.channelId || saved.messageId !== (action === 'planning' ? i.message?.id : id)
      || !privateChannel(i.guild, i.channel) || !i.channel.permissionsFor(i.member)?.has(PermissionFlagsBits.ViewChannel)
      || !i.guild.channels.cache.has(target?.channelId)) return refuse();
    if (action === 'planning') return i.showModal(modal('depot', ':' + saved.messageId));
    return require('../commands/planning').execute(adapt(i, null, { ...readFields(i, name), staffPanel: true }));
  }
  if (!isBotOwner(i.user.id)) return refuse();
  const config = (key, values) => require('../commands/config').execute(adapt(i, key, values));
  if (action === 'voir') {
    const profile = createGuildProfileMessage(i.guild);
    return i.reply({ ...ephemeral, ...profile, embeds: [...profile.embeds, require('../commands/fonctions').buildSummary(i.guild)] });
  }
  if (action === 'reset') return i.reply({ ...ephemeral, content: 'Réinitialiser uniquement le profil de ce serveur ?',
    components: [row(button('confirm', 'Confirmer la réinitialisation', ButtonStyle.Danger))] });
  if (action === 'confirm') return config('reinitialiser', {});
  if (action === 'theme') return config('couleur', { valeur: i.values[0], roles: false });
  if (action === 'langue') return config('langue', { valeur: i.values[0] });
  if (action === 'destination') return i.showModal(modal('annonce', ':' + i.values[0]));
  if (['look','profil','bienvenue','site'].includes(action)) return i.showModal(modal(action));
  if (action !== 'submit' || !i.isModalSubmit() || !Object.hasOwn(forms, name)) return refuse();
  const values = readFields(i, name);
  if (name === 'look') return appearance(i, values);
  if (name === 'annonce') {
    const channel = i.guild.channels.cache.get(id);
    if (!channel || !['none','here','everyone'].includes(values.mention)) return refuse();
    return require('../commands/announce').execute(adapt(i, null, { ...values, channel }));
  }
  return config(name, values);
}

async function handle(i) {
  try {
    await store.as(i.user.id, () => route(i));
    await store.flush(i.guildId);
  } catch (error) {
    require('../utils/logger').error('Panneau indisponible', { guildId: i.guildId, error: error.message });
    const data = { ...ephemeral, content: error.code === 'STORE_PENDING' ? `⏳ ${error.message}` : 'Opération interrompue. Vérifie les réglages avant de réessayer.' };
    return i.deferred || i.replied ? i.followUp(data) : i.reply(data);
  }
}

module.exports = { show, announce, adapt, handle, modal, postPlanningPanel };
