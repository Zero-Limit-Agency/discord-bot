const values = list => [...(list?.values() || [])];
const ids = list => values(list).map(item => item.id ?? item);
const notice = 'Le guide du serveur et le formulaire de règles doivent être gérés dans Discord.';

async function capture(guild) {
  if (guild.features && !guild.features.includes('COMMUNITY')) return {};
  const data = {};
  const form = await guild.fetchOnboarding?.();
  if (form) {
    data.onboarding = {
      enabled: form.enabled, mode: form.mode, defaultChannels: ids(form.defaultChannels),
      prompts: values(form.prompts).map(({ id, type, title, singleSelect, required, inOnboarding, options }) => ({
        id, type, title, singleSelect, required, inOnboarding,
        options: values(options).map(({ id, title, description, channels, roles, emoji }) => ({
          id, title, description, channels: ids(channels), roles: ids(roles),
          emoji: emoji && { name: emoji.name, id: emoji.id, animated: emoji.animated },
        })),
      })),
    };
  }
  try {
    const screen = await guild.fetchWelcomeScreen?.();
    if (screen) data.welcome = {
      enabled: screen.enabled, description: screen.description,
      welcomeChannels: values(screen.welcomeChannels).map(({ channelId, description, emoji }) =>
        ({ channel: channelId, description, emoji: emoji?.id || emoji?.name })),
    };
  } catch (error) {
    if (error.code !== 10069 && error.status !== 404) throw error;
  }
  return data;
}

async function suspend(guild, data) {
  if (data.onboarding?.enabled) await guild.editOnboarding({ ...data.onboarding, enabled: false });
  if (data.welcome?.enabled) await guild.editWelcomeScreen({ enabled: false });
}

async function restore(guild, data, notes) {
  if (!data) return notes.push('Ancienne sauvegarde, onboarding et écran d’accueil inchangés.');
  const exists = id => guild.channels.cache.has(id);
  const form = data.onboarding;
  if (form?.enabled) {
    const prompts = form.prompts.map(prompt => ({
      ...prompt,
      options: prompt.options.map(option => ({
        ...option, channels: option.channels.filter(exists),
        roles: option.roles.filter(id => {
          const role = guild.roles.cache.get(id);
          if (role && !require('./rolePanelService').isSelfAssignable(role)) throw new Error('Rôle non autorisé dans le parcours.');
          return Boolean(role);
        }),
      })).filter(option => option.channels.length || option.roles.length),
    })).filter(prompt => prompt.options.length);
    const next = { ...form, prompts, defaultChannels: form.defaultChannels.filter(exists) };
    try {
      await guild.editOnboarding(next);
    } catch (error) {
      if (error.status !== 400 && error.code !== 50035) throw error;
      await guild.editOnboarding({ ...next, enabled: false });
      notes.push('Onboarding enregistré désactivé. Discord a refusé la réactivation. Vérifie les 7 salons par défaut dont 5 ouverts en écriture à @everyone.');
    }
  }
  if (data.welcome?.enabled) {
    const welcomeChannels = data.welcome.welcomeChannels.filter(item => exists(item.channel));
    const next = { ...data.welcome, welcomeChannels };
    try {
      await guild.editWelcomeScreen(next);
    } catch (error) {
      if (error.status !== 400 && error.code !== 50035) throw error;
      await guild.editWelcomeScreen({ ...next, enabled: false });
      notes.push('Écran d’accueil enregistré désactivé après refus de Discord.');
    }
  }
}

module.exports = { capture, suspend, restore, notice };
