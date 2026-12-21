const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { Client, GatewayIntentBits } = require('discord.js');
const config = require('../src/config');
const store = require('../src/services/store');
const { run, json } = require('../src/services/actions/plan');
const { state } = require('../src/services/actions/state');

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    guild: { type: 'string' }, apply: { type: 'boolean' }, expect: { type: 'string' },
    confirm: { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help || !positionals.length) {
    console.log('zl state | backup | apply plan.json --guild ID [--out fichier] [--apply --expect révision --confirm id,id]');
    return;
  }
  const [action, file] = positionals;
  if (!['state','backup','apply'].includes(action) || !/^[0-9]{5,25}$/.test(values.guild)) throw new Error('Action ou serveur invalide.');
  const plan = action === 'apply' ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  if (plan && plan.guildId !== values.guild) throw new Error('Le plan vise un autre serveur.');
  if (!config.discordToken) throw new Error('DISCORD_TOKEN requis.');
  if (values.out && fs.existsSync(values.out)) throw new Error('Fichier de sortie déjà présent.');
  if (values.apply && values.out) throw new Error('Utilise la sortie standard en exécution.');
  console.log = console.error;
  await store.start();
  const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [], repliedUser: false } });
  try {
    const ready = new Promise(resolve => client.once('clientReady', resolve));
    await client.login(config.discordToken);
    await ready;
    const guild = await client.guilds.fetch(values.guild);
    await Promise.all([guild.channels.fetch(), guild.roles.fetch(), guild.emojis.fetch(), guild.members.fetchMe()]);
    const result = plan ? await require('../src/services/draftTemplateStore').inGuild(guild.id, () => run(guild, plan, values)) : await state(guild, action === 'backup');
    const output = json(result) + '\n';
    if (values.out) fs.writeFileSync(values.out, output, { flag: 'wx', mode: 0o600 });
    else process.stdout.write(output);
    if (result.failure) process.exitCode = 1;
  } finally { client.destroy(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
