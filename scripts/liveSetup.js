/**
 * Builds a server from a template on a real Discord guild, without slash commands.
 *
 *   npm run live-setup -- --guild <id> --template <slug> [--style <style>] [--theme <couleur>] [--reset] [--check | --apply] [--confirm <id>]
 *
 * --check only reads the guild (channels, roles, bot position) and runs the
 * preparation (dry run, permissions, preflight). Nothing is created or deleted.
 */
const { ChannelType, Client, GatewayIntentBits } = require('discord.js');
const config = require('../src/config');
const logger = require('../src/utils/logger');
const { prepareServerSetup, runServerSetup } = require('../src/services/serverSetupService');

const parseArgs = (argv) => {
  const args = { guild: null, template: null, style: null, theme: null, reset: false, check: true, rollback: true };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`Missing value for ${arg}.`);
      }
      index += 1;
      return value;
    };

    switch (arg) {
      case '--guild': args.guild = next(); break;
      case '--template': args.template = next(); break;
      case '--style': args.style = next(); break;
      case '--theme': args.theme = next(); break;
      case '--reset': args.reset = true; break;
      case '--check': args.readOnly = true; break;
      case '--apply': args.check = false; break;
      case '--confirm': args.confirm = next(); break;
      case '--no-rollback': args.rollback = false; break;
      default: throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!args.guild || !/^\d{17,20}$/.test(args.guild)) {
    throw new Error('--guild <id> is required (numeric Discord ID).');
  }

  if (!args.check && (args.readOnly || (args.reset && args.confirm !== args.guild))) {
    throw new Error('Options incompatibles ou --confirm <id> manquant pour le nettoyage.');
  }
  if (!args.check && !args.template) {
    throw new Error('--template <slug> is required.');
  }

  return args;
};

const printList = (title, items) => {
  console.log(`\n${title} (${items.length})`);
  if (!items.length) {
    console.log('  (aucun)');
    return;
  }
  for (const item of items) {
    console.log(`  - ${item}`);
  }
};

const describeGuild = (guild) => {
  const channels = [...guild.channels.cache.values()]
    .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
    .map((channel) => `${ChannelType[channel.type] || channel.type} · ${channel.name}${channel.parent ? ` (dans ${channel.parent.name})` : ''}`);
  const roles = [...guild.roles.cache.values()]
    .sort((a, b) => b.position - a.position)
    .map((role) => `${role.position} · ${role.name}${role.managed ? ' [géré]' : ''}`);
  const me = guild.members.me;

  console.log(`\nServeur : ${guild.name} (${guild.id}) · ${guild.memberCount} membres`);
  printList('Salons', channels);
  printList('Rôles (du plus haut au plus bas)', roles);

  if (me) {
    const highest = me.roles.highest;
    const topPosition = Math.max(...guild.roles.cache.map((role) => role.position));
    console.log(`\nBot : ${me.user.tag} · administrateur=${me.permissions.has('Administrator')} · rôle le plus haut="${highest.name}" position=${highest.position}/${topPosition}`);
  }
};

const printResultLines = (title, lines) => {
  if (lines && lines.length) {
    printList(title, lines);
  }
};

const store = require('../src/services/store');
const main = async (args) => {
  await store.start();
  if (!args.check && require('../src/services/maintenanceService').readMaintenanceState(args.guild)) {
    throw new Error('Maintenance active. Utilise la commande avec confirmation sur le serveur.');
  }

  if (!config.discordToken) {
    throw new Error('Missing DISCORD_TOKEN in environment variables.');
  }

  if (!args.check && !config.discordTemplateExecutionEnabled) {
    throw new Error('Live creation is disabled. Set DISCORD_TEMPLATE_EXECUTION_ENABLED=true in .env.');
  }

  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  let exitCode = 0;

  try {
    const ready = new Promise((resolve) => client.once('clientReady', resolve));
    await client.login(config.discordToken);
    await ready;

    const guild = await client.guilds.fetch(args.guild);
    await guild.channels.fetch();
    await guild.roles.fetch();
    await guild.members.fetchMe();

    describeGuild(guild);

    if (!args.template) {
      return 0;
    }

    console.log(`\nPréparation : template=${args.template} style=${args.style || '(modèle)'} couleur=${args.theme || '(modèle)'} reset=${args.reset}`);
    const prepared = await prepareServerSetup({
      guild,
      templateSlug: args.template,
      style: args.style,
      theme: args.theme,
      reset: args.reset,
    });

    if (!prepared.ok) {
      console.log(`\nStatut : préparation refusée (étape ${prepared.stage})`);
      printResultLines('Erreurs', prepared.errors);
      printResultLines('Avertissements', prepared.warnings);
      return 1;
    }

    console.log('\nRésumé du plan :', JSON.stringify(prepared.summary));
    printResultLines('Salons supprimés par --reset', (prepared.resetPlan?.toDelete || []).map((channel) => channel.name));
    printResultLines('Avertissements de préparation', prepared.warnings);

    if (args.check) {
      console.log('\n--check : rien n\'a été modifié sur le serveur.');
      return 0;
    }

    let lastLogged = 0;
    const result = await runServerSetup({
      guild,
      prepared,
      rollbackOnFailure: args.rollback,
      userId: client.user.id,
      onProgress: ({ done, total, label }) => {
        if (done === total || done - lastLogged >= 10) {
          lastLogged = done;
          console.log(`  ${done}/${total} · ${label}`);
        }
      },
    });

    if (!result.ok) {
      console.log('\nStatut : la construction n\'a pas pu démarrer');
      printResultLines('Erreurs', result.errors);
      printResultLines('Avertissements', result.warnings);
      return 1;
    }

    const { run } = result;
    console.log(`\nStatut final : ${run.finalStatus}`);
    console.log('Résumé :', JSON.stringify(run.summary));
    if (result.resetResult) {
      const resetResults = result.resetResult.results || [];
      const resetFailed = resetResults.filter((entry) => !entry.ok);
      console.log(`Nettoyage : ${resetResults.length - resetFailed.length} salon(s) supprimé(s), ${resetFailed.length} échec(s)`);
      resetFailed.forEach((entry) => console.log(`  - ${entry.name} : ${entry.error}`));
    }
    if (run.rollback?.attempted) {
      console.log(`Rollback : ${run.rollback.results.length} ressource(s) supprimée(s)`);
    }
    console.log(`Configuration enregistrée : ${result.setupSave?.ok ? 'oui' : 'non'}`);
    printResultLines('Erreurs', result.errors);
    printResultLines('Avertissements', result.warnings);
    if (result.debugFilePath) {
      console.log(`Fichier de debug : ${result.debugFilePath}`);
    }

    exitCode = run.finalStatus === 'success' ? 0 : 1;
  } finally {
    await client.destroy();
    await store.flush();
  }

  return exitCode;
};

module.exports = { parseArgs };
if (require.main === module) Promise.resolve().then(() => {
  const args = parseArgs(process.argv.slice(2));
  return require('../src/services/draftTemplateStore').inGuild(args.guild, () => main(args));
})
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    logger.error('Live setup failed', { error: error.message });
    process.exitCode = 1;
  });
