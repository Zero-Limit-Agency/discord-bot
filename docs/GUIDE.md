# Piloter Zero Limit

Les commandes sont réservées aux comptes de `BOT_OWNER_IDS`, y compris après un transfert de propriété. Les clients utilisent les boutons et menus. Un compte administrateur Discord voit les salons masqués. Vérifie les accès avec un compte membre ordinaire.

## Sortir d’une maintenance existante

1. **Sauvegarde le dossier DATA_DIR de WispByte** hors du dépôt, surtout le fichier de maintenance du serveur concerné. Vérifie le serveur et son identifiant, la date de la copie et le nombre de salons enregistrés. Garde aussi une copie des permissions actuelles. Ne relance pas une activation pour recréer un fichier manquant. Ne bascule pas de stockage pendant cette intervention.
2. Vérifie que le premier compte de `BOT_OWNER_IDS` accepte les messages privés du bot. Les pièces jointes de sauvegarde sont confidentielles. Vérifie les permissions du bot, notamment Gérer les salons, Gérer les rôles et Gérer le serveur pour l’accueil.
3. Choisis la sortie selon les changements faits depuis l’activation. Jusqu’à l’étape 4 incluse, le préfixe est `/server maintenance`. Après enregistrement des commandes de l’étape 5, utilise `/maintenance`.

| Objectif | Commande | Effet |
| --- | --- | --- |
| Rétablir les accès sauvegardés | `/maintenance etat:off` | Restaure les permissions, puis les fonctions natives sauvegardées. |
| Conserver les permissions actuelles | `/maintenance etat:off restaurer:non confirmer:oui` | Retire le salon d’information et l’état actif. Les permissions, l’onboarding et l’accueil restent dans leur état actuel. |

**Attention aux anciennes sauvegardes.** Elles ne permettent pas de détecter tous les changements de permissions et ne contiennent pas l’accueil natif. Compare la matrice avant de restaurer. Si tu as refait les permissions, utilise la seconde ligne. Elle peut laisser des salons masqués. Applique alors la nouvelle matrice, vérifie les accès et réactive manuellement les fonctions natives souhaitées.

Les nouvelles sauvegardes permettent de détecter un changement des permissions masquées avant de rouvrir les salons. En cas d’erreur, relis le compte rendu. Une opération Discord peut avoir réussi partiellement. Contrôle les salons concernés avant de réessayer. Ne supprime jamais le fichier de maintenance à la main.

## Pour la prochaine maintenance

Lance `/maintenance etat:on` avec un message facultatif. Vérifie la copie privée et la visibilité réelle des salons. Les administrateurs et certains rôles hors de portée du bot peuvent conserver l’accès. Évite les modifications simultanées depuis le PC et Discord.

À la restauration, les références supprimées sont filtrées. Si Discord refuse la réactivation de l’onboarding, vérifie les sept salons par défaut dont cinq où tout le monde peut écrire. Contrôle aussi l’écran d’accueil. Le guide du serveur et le formulaire de règles restent à gérer dans Discord.

## Passer au stockage partagé

Le mode fichiers reste disponible sans variables Supabase. L’installation du code ne déclenche aucun import. Pour une première migration, prévois une courte interruption des écritures.

1. Arrête les processus qui écrivent. Sauvegarde séparément WispByte et le PC, y compris les anciens réglages maison du fichier privé `.env`. Conserve les originaux. Utilise des copies privées hors du dépôt.
2. Sur le projet Zero Limit vérifié, relis puis applique toi-même une seule fois [la migration du bot](../supabase/migrations/202612210001_discord_bot.sql). N’ajoute pas le schéma privé aux schémas exposés. Vérifie les droits des fonctions et le caractère privé du bucket.
3. Sur le PC, ajoute `SUPABASE_URL` sans barre finale et `SUPABASE_SERVICE_ROLE_KEY`. Pour importer le serveur maison, reprends son `GUILD_ID` et ses anciennes variables de WispByte. La commande lit les variables du processus dans lequel tu la lances. Sans les clés, la simulation fait uniquement l’inventaire local.
4. Commence par la copie de **WispByte**. Examine chaque ligne avant de lancer la seconde commande.

```powershell
npm run data:import -- --from "Dossier-WispByte"
npm run data:import -- --from "Dossier-WispByte" --apply
npm run data:import -- --from "Dossier-WispByte"
npm run data:import -- --from "Dossier-PC"
```

5. Le mode écriture ajoute les données absentes. Une différence suspend les ajouts pour tout le serveur concerné et renvoie le code 2. Les autres serveurs sans conflit peuvent être importés. Compare manuellement les divergences et garde les deux sources. N’applique la copie PC que pour des ajouts vérifiés. Une interruption peut laisser une partie des ajouts en base. Relance la simulation avant toute reprise.
6. Après contrôle, configure les deux mêmes variables sur WispByte. Garde `BOT_OWNER_IDS`, `PROTECTED_GUILD_IDS`, les secrets et les paramètres techniques. Vérifie le profil maison importé avant de retirer les anciennes valeurs de salons, rôles, site et réseaux. Redémarre une seule instance. Contrôle les journaux, deux serveurs distincts et les bannières. Le bot demande toutes les 15 secondes environ ce qui a changé, et ne télécharge que ça.
7. Si Supabase coupe un moment, le bot continue avec les réglages en mémoire et enregistre les changements à son retour. Ne le redémarre pas pendant la coupure, sinon les changements en attente sont perdus. Si la connexion échoue durablement, arrête les écritures et vérifie le projet, les droits et les révisions. Une copie locale ancienne ne contient pas les changements faits en base. Ne retire pas les clés pour forcer un retour aux fichiers sans réconciliation.

Les brouillons et travaux de génération restent sur leur machine. Pour récupérer un ancien brouillon, identifie son serveur avant de le copier dans `DATA_DIR/drafts/<id>/`. N’écrase jamais un fichier existant.

## Réglages quotidiens

Après déploiement, contrôle `npm run register-commands -- --global --dry-run` puis, une fois la liste approuvée, enlève `--dry-run`. Vérifie les commandes locales si certaines anciennes commandes restent visibles. L’enregistrement remplace la liste dans chaque portée ciblée.

- Ouvre `/config` puis **Voir les fonctions**. Apparence règle le nom, le pied de page, le logo et la couleur. Envoie le logo comme fichier (2 Mo maximum) : le bot le garde et le joint à ses messages. Les liens de fichiers Discord sont refusés, car ils expirent. Sans la permission Joindre des fichiers, l’icône du serveur est utilisée. Identité du bot ajuste son profil sur ce serveur. Réinitialiser demande confirmation et concerne le profil enregistré.
- Dans Bienvenue, adapte le texte et l’image. Utilise `/bienvenue` pour choisir le salon. Règle la langue dans le menu. `/announce` ouvre la sélection du salon puis le formulaire.
- Utilise `/tickets` par panneau. Vérifie les rôles staff et réserve le salon de transcripts au personnel autorisé. `retirer_staff:oui` retire les rôles configurés pour les prochains tickets. Contrôle les anciens tickets séparément.
- Utilise `/reglement` avec le message, la réaction et un rôle sans pouvoir de modération. Branche `/logs` sur un salon privé. Définis la durée de conservation des journaux, transcripts et copies privées. Aucune purge automatique générale n’est assurée.
- Configure `/compteur`, `/vocal`, `/reactions` et `/publier` salon par salon. Les réactions précèdent la publication. La limite locale est de dix publications par heure et par salon. Un redémarrage remet ce compteur local à zéro.
- Dans `/planning-config`, choisis le salon de destination et un salon privé pour le panneau du staff. Contrôle qui voit le panneau. Le calendrier suit Europe/Paris. Le propriétaire peut aussi utiliser `/planning`.
- Pour débrancher une fonction, choisis `actif:non` et indique le salon ou panneau concerné lorsque la fonction en accepte plusieurs. Vérifie ensuite le résumé et les anciens messages Discord.

## Alertes privées

Le bot envoie un message privé au premier compte de `BOT_OWNER_IDS` quand une fonction casse sur un serveur : tickets, bienvenue, rôle du règlement, vocaux, compteurs, logs, planning, YouTube, stockage. Le message donne le serveur, la fonction et la raison. Le même problème n’est renvoyé qu’après 6 heures. Il faut accepter les messages privés du bot. `OWNER_ALERTS=false` coupe les alertes. Si le bot est complètement arrêté, il ne peut pas prévenir : la page de statut sert à ça.

## Supprimer les données d’un client

`/server oublier` montre ce que le bot garde sur le serveur, puis supprime après confirmation. Avec `serveur:<ID>`, la commande marche aussi pour un serveur que le bot a quitté. Discord ne change pas. Si le bot est encore sur le serveur, ses fonctions s’y arrêtent.

- Le serveur principal, un serveur en maintenance et un serveur avec une création IA en cours sont refusés.
- Avec Supabase, une ligne vide avec l’identifiant du serveur reste, pour que les autres copies du bot voient la suppression.
- Restent à supprimer à la main : les transcriptions dans les salons du client, les sauvegardes reçues en message privé, les copies sur ton PC, les anciennes sauvegardes de WispByte et les journaux de l’hébergeur.

## Construction et modifications

Sur un serveur existant, utilise les commandes directes. `/server status` permet de vérifier son état. Sur un serveur adopté, un modèle explicite et une confirmation sont nécessaires à la modification. Lis l’aperçu en entier, surtout les créations. Laisse la suppression désactivée. Si les réglages changent entre-temps, recommence l’aperçu.

Réserve `/server setup` aux serveurs à construire. Prévisualise avec `/server preview`. Le nettoyage et `/server effacer` peuvent supprimer des ressources et leur historique. Renseigne `PROTECTED_GUILD_IDS` avant tout déploiement. Une sauvegarde de structure ne récupère pas les messages supprimés.

Pour travailler depuis le PC, suis [le protocole CLI](CLI.md). Même une simulation de plan lit Discord. Garde les sauvegardes privées et contrôle les suppressions une à une. N’autorise jamais une API IA payante sans validation du coût et du contenu transmis.
