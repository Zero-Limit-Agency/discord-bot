const { MessageFlags, SlashCommandBuilder } = require('discord.js');
const { updateGuildSetup } = require('./guildSetupStore');
const { parseRoleIds } = require('./featureBindingService');
const panel = require('../components/controlPanel');

const reply = (interaction, content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
const single = { bienvenue: ['welcomeChannelId'], reglement: ['rulesReaction', 'memberRoleId', 'rulesChannelId'],
  logs: ['logsChannelId', 'logEverything'], planning: ['planning', 'planningPanel'] };
const channels = { vocal: 'tempVoiceHubs', compteur: 'counters', tickets: 'ticketPanels' };

function disable(id, name, channel) {
  if (!single[name] && !channel) throw new Error('Choisis le salon à débrancher.');
  return updateGuildSetup(id, current => {
    const next = structuredClone(current);
    if (single[name]) {
      for (const key of single[name]) delete next.bindings[key];
    } else {
      const field = channels[name] || ({ reactions: 'autoReactions', publier: 'autoPublish' })[name];
      const group = channels[name] ? next.features : next.bindings;
      group[field] = (group[field] || []).filter(item => (item.channelId || item) !== channel.id);
    }
    return next;
  });
}

function direct(source, spec) {
  const name = spec.name;
  const options = spec.options.map(option => ({ ...option, required: false }));
  if (!options.some(o => o.name === 'actif')) options.push({ name: 'actif', type: 5, description: 'Choisis non pour débrancher cette fonction.' });
  if (name === 'tickets') {
    options.push({ name: 'staff', type: 8, description: 'Ajouter un rôle au staff des tickets.' },
      { name: 'roles', type: 3, description: 'Autres rôles à ajouter (mentions ou identifiants).' },
      { name: 'retirer_staff', type: 5, description: 'Retirer les rôles staff configurés.' });
  }
  if (name === 'planning') options.push({ name: 'prive', type: 7, channel_types: [0], description: 'Salon privé du panneau staff.' });
  const json = { name: name === 'planning' ? 'planning-config' : name, description: spec.description, options };
  return {
    data: { name: json.name, toJSON: () => json },
    async execute(i) {
      const channel = i.options.getChannel(name === 'tickets' ? 'panneau' : 'salon');
      if (i.options.getBoolean('actif') === false) {
        try {
          const result = disable(i.guildId, name, channel);
          return reply(i, result ? 'Fonction débranchée. Les autres réglages sont conservés.' : 'Aucune configuration.');
        } catch (error) { return reply(i, error.message); }
      }
      if (name === 'tickets' && i.options.getBoolean('retirer_staff')) {
        updateGuildSetup(i.guildId, current => ({ ...current, bindings: { ...current.bindings, staffRoleIds: [] } }));
        return reply(i, 'Rôles staff retirés pour les prochains tickets.');
      }
      const missing = spec.options.filter(o => o.required && i.options.get(o.name) == null);
      if (missing.length) return reply(i, 'À préciser pour activer cette fonction — ' + missing.map(o => o.name).join(', '));
      const staff = name === 'tickets' ? [i.options.getRole('staff')?.id, ...parseRoleIds(i.options.getString('roles'))].filter(Boolean) : [];
      if (staff.some(id => id === i.guildId || !i.guild.roles.cache.has(id))) return reply(i, 'Rôle staff invalide.');
      const privateChannel = name === 'planning' && i.options.getChannel('prive');
      if (privateChannel && !require('../utils/privateChannel')(i.guild, privateChannel)) return reply(i, 'Le salon du panneau doit être privé.');
      await source.execute(panel.adapt(i, name));
      if (staff.length) updateGuildSetup(i.guildId, current => ({ ...current, bindings: { ...current.bindings,
        staffRoleIds: [...new Set([...(current.bindings.staffRoleIds || []), ...staff])] } }));
      if (privateChannel) await panel.postPlanningPanel(i, privateChannel);
    },
  };
}

function expand(commands) {
  return commands.flatMap(command => {
    const name = command.data.name;
    if (name === 'fonctions') return command.data.toJSON().options
      .filter(spec => !['voir', 'staff', 'retirer'].includes(spec.name)).map(spec => direct(command, spec));
    if (name === 'server') {
      const json = command.data.toJSON();
      const maintenance = json.options.find(o => o.name === 'maintenance');
      json.options = json.options.filter(o => o !== maintenance);
      return [{ ...command, data: { name, toJSON: () => json } }, {
        data: { name: 'maintenance', toJSON: () => ({ name: 'maintenance', description: maintenance.description, options: maintenance.options }) },
        execute: i => command.execute(panel.adapt(i, 'maintenance')),
      }];
    }
    if (['announce', 'config'].includes(name)) return [{
      data: new SlashCommandBuilder().setName(name).setDescription(name === 'config' ? 'Ouvrir les réglages du serveur.' : 'Composer une annonce.'),
      execute: name === 'config' ? panel.show : panel.announce,
    }];
    return [command];
  });
}
module.exports = { expand, disable };
