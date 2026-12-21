# Vérifications manuelles sur Discord

Réserver ces essais à un serveur fictif vide, avec une application de test et un stockage séparé. Les commandes suivantes accèdent à Discord. Ne jamais les exécuter sur un serveur client.

## Préparation

1. Installer la branche à tester avec `npm ci` et exécuter `npm run verify-safe`.
2. Régler les variables techniques suivant le README. Utiliser uniquement des identifiants de test. Vérifier la hiérarchie du bot et le mode Communauté.
3. Vérifier l’aperçu de l’enregistrement puis enregistrer sur le serveur de test. Lancer `node index.js`.
4. Tester la sauvegarde en message privé, la sortie normale et la sortie sans restauration sur deux cycles distincts. Comparer les permissions et l’accueil avant et après.

## 2. Construction en structure seule
1. Partir d’un serveur neuf.
2. Contrôle sans rien créer : `npm run live-setup -- --guild <id-fictif> --template communaute-esport --check`.
3. `/server preview template:communaute-esport` → l'aperçu s'affiche, « structure seule », aucun compteur, ticket ou vocal temporaire annoncé.
4. `/server setup template:communaute-esport` → confirmer → la progression va jusqu'au bout, statut **succès**.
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
1. `/config → Voir les fonctions` → le profil du serveur s'affiche.
2. `/config → thème rouge` → les embeds suivants passent en rouge.
3. `/config → langue` en anglais → les textes vus par les membres passent en anglais ; les écrans d'administration restent en français.
4. `/config → Réinitialiser → confirmer` pour revenir à l'état de départ.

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
