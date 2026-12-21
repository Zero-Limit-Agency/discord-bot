# Piloter Zero Limit depuis le PC

Node 20+, `npm ci`, token du bot dans le fichier local `.env`. Le token donne les droits du bot. Restreindre l’accès au PC. Ne jamais transmettre ce fichier ni les sorties privées à un service externe. Aucun serveur HTTP. Le script se connecte comme client temporaire, sans charger les gestionnaires du bot. Toutes les commandes sauf l’aide consultent Discord, y compris les simulations. Elles ne sollicitent aucun modèle IA.

Utiliser les mêmes `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` que sur WispByte après import. Sans les deux, le stockage est local et indépendant. Ne pas utiliser cette copie pour piloter une maintenance commencée ailleurs.

## Lecture et sauvegarde

```powershell
npm run --silent zl -- state --guild 100001
npm run --silent zl -- backup --guild 100001 --out sauvegarde-privee.json
```

Remplacer les exemples fictifs par des identifiants sous forme de chaînes. Le fichier de sortie doit être nouveau et situé hors dépôt. État JSON du serveur, rôles, salons et permissions, fonctions, profil, modèle local, maintenance, onboarding, accueil, AutoMod, abonnements et vocaux suivis. La sauvegarde inclut les images des emojis en base64. Les permissions sont des entiers en chaîne. Il s’agit d’un inventaire structurel. Les messages, fils, membres, fichiers de bienvenue et secrets ne sont pas sauvegardés par cette commande. Conserver séparément les données du bot.

## Protocole pour un assistant

1. Lire l’état et sauvegarder. Préparer un JSON UTF-8 séparé, sans commentaire. Ne mettre dans le plan que les changements demandés.
2. Simuler avec la commande ci-dessous. Examiner chaque objet avant modification, les données proposées, les permissions et la liste des suppressions. Le champ `after` d’une édition contient le correctif demandé. Les identifiants des créations ne sont connus qu’après exécution.
3. Obtenir l’autorisation humaine, en particulier pour chaque suppression. Activer `DISCORD_TEMPLATE_EXECUTION_ENABLED=true` dans le processus du PC. Reprendre la révision exacte. Ne jamais approuver automatiquement une nouvelle révision.
4. Si l’état ou le plan change, la révision devient invalide. Relire le serveur. Les objets référencés doivent déjà exister au début du plan. Créer en lots séparés et relire les identifiants entre lots.
5. Contrôler `completed`, `failure` et le code de sortie. Au premier échec, les étapes suivantes sont abandonnées. Les changements Discord déjà réalisés peuvent subsister. Vérifier l’état avant toute reprise. Le service de construction possède son propre rollback. Aucun verrou distribué ne couvre les changements Discord simultanés.

```powershell
npm run --silent zl -- apply plan.json --guild 100001
npm run --silent zl -- apply plan.json --guild 100001 --apply --expect REVISION
```

## Plan de création

```json
{
  "guildId": "100001",
  "actions": [
    {"op":"role.create","data":{"name":"Lecteur","permissions":[]}},
    {"op":"category.create","data":{"name":"Accueil"}},
    {"op":"channel.create","data":{"name":"actualites","type":0}}
  ]
}
```

Les salons sans parent héritent de la visibilité par défaut. Pour créer un salon privé utiliser un parent privé déjà vérifié ou un modèle avec permissions initiales. Une catégorie porte le type 4, un salon texte 0, un vocal 2 et les annonces 5.

## Plan de réglages

```json
{
  "guildId": "100001",
  "actions": [
    {"op":"permissions","id":"100002","data":[{"id":"100003","allow":["ViewChannel"],"deny":["SendMessages"]}]},
    {"op":"profile","data":{"branding":{"color":287210,"name":"Exemple"},"language":"fr"}},
    {"op":"feature","data":{"name":"bienvenue","channelId":"100002"}},
    {"op":"feature","data":{"name":"reactions","channelId":"100002","emojis":["✅"]}},
    {"op":"embed.post","id":"100002","data":{"title":"Accueil","description":"Bienvenue !","color":287210}}
  ]
}
```

Une matrice par salon. Chaque ligne cible un rôle de ce serveur. Les entrées non citées, notamment celles des membres, sont conservées. Chaque liste fournie remplace le côté correspondant du rôle ciblé. Utiliser les noms discord.js comme ViewChannel ou les chaînes décimales. Le rôle public a pour identifiant celui du serveur.

| Action | Paramètres |
|---|---|
| role.create, role.edit | name, color, hoist, mentionable, permissions. Pour une édition, id à côté de op. |
| channel.create, channel.edit, category.create, category.edit | name, topic, parent, type, nsfw, userLimit, bitrate, rateLimitPerUser selon le type. |
| embed.post, embed.edit | id du salon et data au format embed Discord. Ajouter messageId pour remplacer les embeds d’un message du bot. Aucune mention. |
| feature | name et channelId. bienvenue, logs (everything), reglement (messageId, roleId, emoji), tickets (categoryId, transcriptsChannelId, staffRoleIds), vocal (nameFormat, userLimit), compteur (kind, format), planning (roleId, title, updateTitle, style), publier, reactions (emojis). |
| profile | branding (name, color, footer, logoUrl), welcome (title, message, enabled, style, bannerUrl), language, site (url). |
| onboarding | Format Guild.editOnboarding de discord.js, enabled, mode, defaultChannels et prompts avec options, roles et channels. Fournir l’ensemble des questions si modifiées. |
| welcome | Format Guild.editWelcomeScreen, enabled, description et welcomeChannels avec channel, description et emoji. |
| automod.create, automod.edit | Options AutoModerationRuleManager de discord.js, name, eventType, triggerType à la création, triggerMetadata, actions et enabled. id pour une édition. |
| setup, modify | Seuls dans le plan. data contient templateSlug, style et theme. liveFeatures à la création. confirmed obligatoire sur adoption avec modèle explicite. Aucun reset. |
| maintenance.on, maintenance.off | Seuls dans le plan. message facultatif à l’entrée. restore vaut true par défaut. false laisse les permissions et l’accueil en place. Confirmer la suppression du salon de maintenance à la sortie. |

Exemple de configuration native à adapter à la totalité des réglages voulus avant soumission.

```json
{"guildId":"100001","actions":[
  {"op":"welcome","data":{"enabled":false,"description":"Bienvenue","welcomeChannels":[{"channel":"100002","description":"Commencer ici"}]}},
  {"op":"automod.create","data":{"name":"Anti-spam","eventType":1,"triggerType":3,"actions":[{"type":1}],"enabled":true}}
]}
```

## Suppressions

Les opérations role.delete, category.delete et channel.delete prennent id. Le serveur protégé refuse ces opérations. La liste de confirmation reproduit exactement le tableau deletions, dans l’ordre et sans espaces. Une suppression de salon détruit son historique.

```json
{"guildId":"100001","actions":[{"op":"channel.delete","id":"100002"}]}
```

```powershell
npm run --silent zl -- apply retrait.json --guild 100001 --apply --expect REVISION --confirm 100002
```
