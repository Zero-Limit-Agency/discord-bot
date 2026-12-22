const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const logger = require('../utils/logger');
const storage = require('./store');
const { deleteGuildBuildJobs, listGuildBuildJobs } = require('./buildJobService');

/*
 * Everything the bot keeps about one server, to show it and to delete it on
 * request (/server oublier). Nothing is changed on Discord.
 */

const KINDS = {
  'guild-setups': 'Configuration (salons, rôles, tickets, compteurs)',
  'guild-profiles': 'Personnalisation (nom, couleur, bienvenue, langue)',
  'guild-templates': 'Modèle du serveur',
  maintenance: 'Sauvegarde des permissions (maintenance)',
  'welcome-banners': 'Bannière de bienvenue',
  logos: 'Logo',
};

const draftsFolder = (guildId) => path.join(config.dataDir, 'drafts', guildId);

const describeGuildData = (guildId) => {
  const jobs = listGuildBuildJobs(guildId).length;
  const drafts = fs.existsSync(draftsFolder(guildId)) ? fs.readdirSync(draftsFolder(guildId)).length : 0;
  return [
    ...Object.entries(KINDS).filter(([kind]) => storage.holds(kind, guildId)).map(([, label]) => label),
    ...(storage.grouped('temp-voice')[guildId] ? ['Vocaux temporaires en cours'] : []),
    ...(storage.grouped('youtube-subscriptions')[guildId] ? ['Chaînes YouTube suivies'] : []),
    ...(drafts ? [`Brouillons de modèles : ${drafts}`] : []),
    ...(jobs ? [`Historique des créations par l'IA : ${jobs}`] : []),
  ];
};

/** Reason why the data must stay for now, or null. */
const eraseBlocker = (guildId, isMember) => {
  if (!/^[0-9]{5,25}$/.test(guildId)) return 'Identifiant de serveur invalide.';
  if (guildId === config.guildId) return 'C\'est ton serveur principal : ses données ne se suppriment pas avec cette commande.';
  if (listGuildBuildJobs(guildId).some((job) => ['queued', 'running'].includes(job.status))) return 'Une création par l\'IA est en cours sur ce serveur. Attends qu\'elle se termine.';
  // Without the snapshot, the hidden channels could never be restored.
  if (isMember && storage.get(guildId, 'maintenance')) return 'Ce serveur est en maintenance : termine-la d\'abord avec `/maintenance etat:off`, sinon les permissions des salons seraient perdues.';
  return null;
};

const eraseGuildData = async (guildId, isMember) => {
  const blocker = eraseBlocker(guildId, isMember);
  if (blocker) throw new Error(blocker);
  await storage.erase(guildId);
  fs.rmSync(draftsFolder(guildId), { recursive: true, force: true });
  deleteGuildBuildJobs(guildId);
  logger.warn('Server data erased', { guildId });
};

module.exports = { describeGuildData, eraseBlocker, eraseGuildData };
