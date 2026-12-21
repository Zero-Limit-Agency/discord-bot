# Passation : bot Discord Zero Limit

Tu reprends le suivi du bot Discord **Zero Limit**. Une autre session Claude Code a beaucoup travaillé dessus. Voici tout ce qui a été fait, décidé et constaté, pour que tu puisses continuer sans rien redécouvrir. Réponds-moi en français.

## 1. Où est le code

- **Dépôt :** `Zero-Limit-Agency/discord-bot`, copie de travail dans `D:\St0ckage\Dev\discord-bot`.
- **Branche :** `claude/kind-mayer-6sz1i1`. Pousser **uniquement** sur cette branche, **ne pas créer de pull request**.
- **Derniers commits poussés :**
  - `d8718ab` : multilingue ;
  - `104f621` : mode « structure seule » et commandes réservées au propriétaire ;
  - `e0a6c4d` : notifications YouTube (`/youtube`).
- **Ancienne copie locale :** `D:\St0ckage\OneDrive\Documents\GitHub\discord-bot`. **Ne jamais la modifier ni la supprimer.** Le meilleur en a déjà été récupéré.
- **Ne pas toucher** au dépôt séparé du site `z0agency`.
- **Environnement :** Windows, PowerShell 5.1, Node 24, discord.js 14. Git n'est pas dans le PATH : il est livré avec GitHub Desktop (`%LOCALAPPDATA%\GitHubDesktop\app-*\resources\app\git\cmd\git.exe`). Les fichiers sont en CRLF.

## 2. Règles à respecter

- **Ne jamais afficher, copier ni committer le token** ou un autre secret du `.env`. C'est moi qui édite le `.env`. Pour vérifier une variable, vérifier seulement sa présence, jamais sa valeur.
- **Me demander avant de supprimer quoi que ce soit** sur un serveur Discord.
- **Aucun appel payant à l'API Claude sans mon accord.**
- **Serveur de test :** `1583855718283477054`. **L'ancien serveur `1496726248284749904` ne doit pas être touché.**
- **Marque :** « **Zero Limit** ». « Zero Limit Agency » n'existe plus.
- **Couleurs :** identité sombre, premium, bleue : bleu principal `#0461EA`, bleu clair `#31A5F8`.
- **AGENTS.md :**
  - code modulaire (commands / events / embeds / services / utils) ;
  - solutions simples ;
  - logs clairs ;
  - le bot doit démarrer même sans les variables optionnelles.

## 3. Le modèle commercial (décidé)

- **Moi seul** construis des serveurs Discord pour des clients payants, puis je leur **transfère la propriété**. Personne d'autre n'utilise le bot.
- **L'IA ne sert qu'à la création** du serveur : soit l'API Claude, soit mon LM Studio local.
- **Toutes les commandes sont réservées à mon ID** via `BOT_OWNER_IDS` (déjà configuré dans le `.env`).
- **Par défaut, le bot construit la structure seule.** Le serveur livré fonctionne sans le bot, donc **pas besoin d'hébergement 24/7** : je lance le bot sur mon PC quand je construis.
- **Fonctions « en direct »** (tickets, menus de rôles, vocaux temporaires, compteurs, statut du site) : plus tard, peut-être via DraftBot que je configurerai moi-même pour le client.
- **Plus tard, peut-être :** un panel web client pour gérer les permissions, et un hébergement si la demande existe.
- **Hébergement, si un jour il faut du 24/7 :**
  - **Vercel ne convient pas** : c'est du serverless, alors qu'un bot Discord a besoin d'une connexion permanente, et les constructions durent plusieurs minutes.
  - **Pistes :** Hetzner (~4–5 €/mois), Railway (~5 $/mois), Oracle Cloud gratuit (carte demandée, capacité limitée).
- **Juridique :** pas une priorité pour l'instant.

## 4. Ce que fait le bot aujourd'hui

### Construction de serveurs
- **`/server templates`, `/server preview`, `/server setup`** : rôles, catégories, salons, permissions, messages et réglages du serveur, avec bouton de confirmation, option reset et rollback automatique en cas d'échec.
  - Options : `style`, `couleur` (thèmes) et `fonctions`. `fonctions` vaut non par défaut, c'est-à-dire structure seule ; la valeur par défaut est réglée par `LIVE_FEATURES=false`.
- **`/server modifier`** : modifie un serveur déjà construit, en langage naturel (`demande:`) ou via template, style ou couleur. Affiche un aperçu de ce qui sera créé, changé ou supprimé, puis demande confirmation.
- **`/server status`** : ce qui a été construit (date en français).
- **`/fonctions`** : branche les fonctionnalités du bot sur un serveur existant non construit par lui (règlement → rôle par réaction, staff, tickets avec reprise de la numérotation, logs, bienvenue, compteur, vocaux temporaires). Ne crée ni ne supprime aucun salon. Utilisé pour NOW eSport. `reactions` ajoute des réactions automatiques aux nouveaux messages d'un salon, `planning` règle la commande **`/planning`** (image ou fichier importé → message du planning avec les dates de la semaine, le rôle mentionné et la couleur du serveur).
- **`/build prompt:`** : génère un brouillon de template avec l'IA (pipeline d'agents : architecte, contenu, planificateur de fonctions, évaluateur de qualité). Les brouillons apparaissent dans `/server templates`.
- **Profils par serveur :** chaque serveur a son propre nom, sa couleur, son pied d'embed, son logo, son message de bienvenue, son site surveillé et sa langue. Le contenu s'adapte à chaque client, pas « Zero Limit » partout.
- **`/config`** (`voir / couleur / nom / pied / logo / profil / bienvenue / site / langue / reinitialiser`) règle ce profil (`profil` = nom, icône et bannière du bot lui-même sur le serveur, gardés par Discord). Les panneaux déjà postés sont mis à jour.
- **Multi-serveurs :** un seul bot pour tous les clients. Seul le serveur « maison » (`GUILD_ID`) garde les posts Zero Limit (`/rules-post`, `/how-to-use-post`, `/links-post`) et l'accueil Zero Limit.

### Multilingue
- `/build` et `/server modifier` comprennent : français, anglais, italien, espagnol, suédois, polonais, allemand, néerlandais et russe.
- Les textes vus par les membres suivent la langue du serveur (`/config langue`).
- Les réponses privées suivent la langue du membre.
- Les écrans d'administration restent en français.
- Un serveur construit par le bot reste en français par défaut, même si Discord indique en-US.
- **Code :** `src/i18n/` (`t()`, `localize()`, `resolveGuildLanguage()`, `resolveMemberLanguage()`, lexique de détection).

### Verrou propriétaire
- Si `BOT_OWNER_IDS` est rempli, tout autre utilisateur reçoit en privé « Les commandes de ce bot sont réservées à son propriétaire. » L'autocomplétion lui renvoie une liste vide.
- Les boutons des membres (tickets, rôles) continuent de fonctionner.

### Mode structure seule
- En structure seule, le template est nettoyé : pas de panneaux de tickets ou de rôles, pas de vocaux temporaires, pas de compteurs ni de salon de statut.
- Le message de bienvenue n'est pas envoyé par le bot sur ces serveurs.
- `/server modifier` conserve ce mode.

### Notifications YouTube (`/youtube`), gratuit
- **`/youtube ajouter chaine:@pseudo salon:#annonces [mention:@rôle]`**, plus `retirer`, `liste` et `tester` (aperçu privé, sans mention).
- **Source :** le flux RSS public de YouTube, sans clé API. Accepte un @pseudo, un lien de chaîne ou un ID `UC…`.
- **Annonces :** vidéos et Shorts sont distingués, dans la langue et aux couleurs du serveur. Les vidéos déjà en ligne au moment de l'ajout ne sont jamais postées. 3 vidéos au maximum par vérification, 25 chaînes par serveur.
- **Vérification toutes les 5 minutes** (`YOUTUBE_CHECK_INTERVAL_MS`). **Le bot doit être allumé**, et il rattrape les vidéos manquées à son retour.
- **Fichiers :**
  - `src/services/youtubeFeed.js`, `youtubeStore.js`, `youtubeWatcher.js` ;
  - `src/embeds/youtubeVideoEmbed.js` ;
  - `src/commands/youtube.js` ;
  - données dans `DATA_DIR/youtube-subscriptions.json`.
- **X et TikTok :** pas d'API gratuite. Le flux X via rss.app renvoie 402. **Abandonné pour l'instant** : utiliser DraftBot ou Pingcord, après vérification sur leur site.

## 5. Lancer et vérifier

- **Installer :** `npm install`.
- **Vérifier hors ligne** (aucun appel Discord ni IA) : `npm run verify-safe`. Au dernier passage :
  - résultat : sortie 0 ;
  - 21/21 builder, 21/21 fonctionnalités serveur, 4/4 fournisseurs IA ;
  - budget des embeds OK ;
  - `scripts/verifyBuildBriefs.js` et `scripts/verifyBuildQuality.js` en sortie 0 également.
- **Enregistrer les commandes :** `npm run register-commands` (10 commandes sur le serveur de test). Pour les serveurs clients, l'enregistrement global (`--global`) reste à faire.
- **Démarrer :** `node src/index.js`. Le log doit montrer « Bot connected » et « YouTube watcher started ».
- **Exécution réelle :** `DISCORD_TEMPLATE_EXECUTION_ENABLED=true` est nécessaire pour que `/server setup` et `/server modifier` modifient vraiment un serveur.
- **Inviter le bot :** de préférence avec la permission Administrateur, son rôle placé tout en haut de la liste.

## 6. Ce qui n'a PAS encore été vérifié en vrai sur Discord

- Une construction en structure seule sur un vrai serveur.
- Le refus des commandes pour un autre compte que le mien.
- `/config langue` et `/server modifier` en direct.
- Une première vraie notification `/youtube`.
- Un vrai appel à l'API Claude : jamais fait, il faut mon accord.

## 7. Petits points connus

- Au démarrage, une erreur s'affiche pour l'ancien flux X (rss.app, 402). C'est sans conséquence, et ça disparaît si je retire `SOCIAL_FEEDS_JSON` du `.env`.
- Le bot s'arrête quand je ferme la session ou le PC. C'est normal en mode structure seule.

## 8. Pistes pour la suite (rien n'est lancé)

1. Mes tests en direct de la liste ci-dessus.
2. L'enregistrement global des commandes pour les serveurs clients.
3. Plus tard : un panel web client, un hébergement 24/7 si besoin, la page de politique sur `bot.zerolimit.agency`.
