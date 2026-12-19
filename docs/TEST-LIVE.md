# Tests en direct sur Discord

Checklist à suivre sur ton PC, dans l'ordre. Chaque étape dit quoi faire et ce que tu dois voir.
Serveur de test : `1583855718283477054`. **Ne jamais utiliser l'ancien serveur `1496726248284749904`.**

## 0. Préparer
1. GitHub Desktop : **Fetch origin** puis **Pull origin** sur la branche `claude/kind-mayer-6sz1i1` (ou `main` une fois fusionnée).
2. `npm install`, puis `npm run verify-safe` : la dernière ligne doit dire que toutes les vérifications passent.
3. `.env` : `DISCORD_TOKEN`, `CLIENT_ID`, `GUILD_ID`, `BOT_OWNER_IDS` remplis, `DISCORD_TEMPLATE_EXECUTION_ENABLED=true`.
4. Sur le serveur de test : bot **Administrateur**, son rôle **tout en haut** de la liste.
5. Active le **mode Communauté** sur le serveur de test (Paramètres du serveur → Activer la communauté). Sans lui, l'Onboarding est ignoré et les forums deviennent des salons textuels.

## 1. Démarrage
- `npm run register-commands` → `Slash commands registered scope=guild count=10`.
- `node src/index.js` → `Commands loaded count=10`, `Bot connected to Discord`, `YouTube watcher started`.

## 2. Construction en structure seule
1. Vider le serveur de test (ou partir d'un serveur neuf).
2. Contrôle sans rien créer : `npm run live-setup -- --guild 1583855718283477054 --template communaute-esport --check`.
3. `/server preview template:communaute-esport` → l'aperçu s'affiche, « structure seule », aucun compteur, ticket ou vocal temporaire annoncé.
4. `/server setup template:communaute-esport reset:True` → confirmer → la progression va jusqu'au bout, statut **succès**.
5. À vérifier sur le serveur :
   - les catégories et salons sont là, avec le style choisi ;
   - Staff, VIP et Tickets sont **invisibles** pour un membre normal (clic droit sur un salon → Modifier → Permissions) ;
   - aucun panneau ticket ou menu de rôles n'a été posté, aucun compteur ni salon de statut ;
   - les réglages du serveur (vérification, salon AFK, notifications) sont appliqués.
6. `/server status` → modèle, date en français, nombre de rôles, catégories et salons.
7. Fonctions natives de Discord (elles marchent même bot éteint) :
   - Paramètres du serveur → **AutoMod** : 4 règles (anti-spam, anti-mentions, anti-invitations, mots interdits), alertes dans `logs`. Test : avec un compte non staff, écris `discord.gg/test` dans `général` → message bloqué, alerte dans `logs`.
   - Paramètres du serveur → **Onboarding** : les questions « À quels jeux joues-tu ? » et « Quelles notifications veux-tu ? ». S'il est indiqué comme désactivé, active-le et note le message affiché par Discord.
   - Forums `suggestions`, `bugs`, `candidatures` : les tags existent, « tag obligatoire » est coché, les tags Acceptée/Refusée/Résolu sont réservés au staff.

## 3. Commandes réservées au propriétaire
Avec un **autre compte** (un ami, ou un second compte) invité sur le serveur de test :
- taper `/server status` → réponse privée « Les commandes de ce bot sont réservées à son propriétaire. » ;
- l'autocomplétion de `/server preview template:` reste vide.

## 4. Profil et langue
1. `/config voir` → le profil du serveur s'affiche.
2. `/config couleur valeur:rouge` → les embeds suivants passent en rouge.
3. `/config langue` en anglais → les textes vus par les membres passent en anglais ; les écrans d'administration restent en français.
4. `/config reinitialiser` pour revenir à l'état de départ.

## 5. Modifier un serveur construit
1. `/server modifier style:etoiles` → aperçu des changements → confirmer → les noms changent de style.
   Discord limite les renommages à 2 par salon toutes les 10 minutes : attends avant de relancer.
2. `/server modifier demande:ajoute un pôle Valorant` → **utilise l'IA**. Avec LM Studio : gratuit. Avec l'API Claude : payant, à lancer seulement si tu l'as décidé.

## 6. YouTube
1. `/youtube ajouter chaine:@une-chaine salon:#annonces` → confirmation, aucune ancienne vidéo postée.
2. `/youtube tester` → aperçu privé de l'annonce.
3. `/youtube liste` → la chaîne apparaît.
4. La vraie notification arrive au plus tard 5 minutes après la prochaine vidéo, si le bot est allumé.

## 7. Commandes globales (pour les serveurs clients)
À faire une seule fois, quand tout le reste est validé :
1. Aperçu sans rien envoyer : `npm run register-commands -- --global --dry-run`.
2. `npm run register-commands -- --global`.
3. Sur un autre serveur où le bot est invité, les commandes apparaissent (jusqu'à 1 heure d'attente) ; `/rules-post`, `/how-to-use-post` et `/links-post` restent uniquement sur ton serveur maison (`GUILD_ID`).
4. Les commandes ne sont pas proposées en message privé avec le bot.

## Si quelque chose ne va pas
Note l'étape, copie les lignes `[ERROR]` ou `[WARN]` du terminal (jamais le `.env`), et envoie-les à Claude.
