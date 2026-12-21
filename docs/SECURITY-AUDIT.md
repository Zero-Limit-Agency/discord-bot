# Zero Limit — sécurité après les étapes 2 et 3

Les références initiales, la méthode et les scénarios figurent dans [le rapport initial](AUDIT-INITIAL.md) de la PR #4. Lignes relevées sur le code de l’étape 3. Revue défensive et tests simulés, sans accès à Discord ou au système de fichiers de production.

| Gravité | Point de contrôle | Changement et limites |
|---|---|---|
| Critique | src/events/interactionCreate.js 68, 115 | Contrôle propriétaire obligatoire pour l’exécution et les suggestions, même avec une liste vide. Les boutons membres sont séparés. Les permissions Discord peuvent toujours masquer une commande. |
| Critique | src/services/rolePanelService.js 30–36, memberRoleService.js 36, src/commands/fonctions.js 57, discordLiveExecutionAdapter.js 520 | Rôle modifiable, sans privilège de gestion, sans rôle géré, public ou staff configuré. Vérification au clic et à l’arrivée. Options natives contrôlées avant envoi. Discord peut ensuite conserver un rôle dont un administrateur modifie les droits. Revoir aussi les accès par salon. |
| Élevée | src/services/maintenanceService.js 49–64 et 260–306 | Blocage sur lecture impossible, copie privée, réessai, actualisation du cache, détection des permissions modifiées pour les nouveaux snapshots. Les anciennes sauvegardes ne permettent pas cette comparaison. |
| Élevée | src/components/index.js 20–43, src/services/ticketService.js 117–136, 192–222, 345–410 | Suffixes stricts, vérification du propriétaire de la copie, aucun repli sur le premier panneau, verrou local d’ouverture. Les archives configurées doivent être inaccessibles à la base publique. En cas d’échec de lecture ou d’archivage, le salon reste ouvert. Une copie privée refusée peut manquer. Une sélection par rôle hors staff reste à vérifier manuellement. |
| Élevée | src/services/serverLogService.js 42–91, buildDebugFiles.js 19–110 | File bornée et vérification de visibilité. Texte, auteurs, liens de fichiers et activités peuvent rester dans Discord jusqu’à suppression. Pas de purge garantie des MP. Garder les salons privés, désactiver les logs détaillés sans besoin, définir les durées, utiliser NODE_ENV=production. Les brouillons sont ignorés par Git. |
| Moyenne | src/index.js 48–50, src/commands/server.js 192, 359, 567 | Mentions désactivées par défaut, exceptions explicites pour les notifications voulues. Confirmations limitées à l’auteur et aux identifiants attendus. |
| Moyenne | src/utils/download.js 1–31, src/services/siteStatus.js 68–77 | Origine CDN, délai, taille en flux, type et signature pour images et PDF. Décodage UTF-8 strict du brief. Nom de fichier local contrôlé. HTTPS et refus des redirections pour le statut. Risque résiduel lié à la résolution DNS privée, filtrer aussi les sorties sur l’hébergeur. |
| Moyenne | src/services/ai/aiClient.js 32–57, claudeProvider.js 66–85 | Consigne de séparation des données, plafond d’entrée et budget de 12 générations en dix minutes par commande. Le secours peut doubler les requêtes. Claude exige une clé et ALLOW_PAID_AI=true, sans nouvelle tentative du SDK. Limite de 32 000 jetons en sortie par appel. Ne pas traiter la sortie IA comme une autorisation, relire les permissions et suppressions. |
| Moyenne | src/events/messageCreate.js 8–12, autoReactionService.js 84–108 | Réactions prioritaires, publication asynchrone et quota par salon en mémoire. Les redémarrages et processus multiples nécessitent toujours les limites de Discord. |

## Contrôles de livraison

- Analyse de 103 commits accessibles et 729 blobs au départ, sans secret confirmé. Aucun historique réécrit. Les références client et chemins locaux identifiés ont été retirés de la version courante. Une exposition ultérieure impose une rotation immédiate.
- Audit npm initial sans alerte connue. Aucune nouvelle dépendance. Refaire le contrôle du verrou à chaque mise à jour.
- Suite hors ligne sur Node 20 avec blocage des connexions. Les tests couvrent notamment permissions, absence de propriétaire, menus mal formés, note, téléchargements simulés et refus d’appel payant.
- Le stockage partagé, la gestion des conflits entre machines et la séparation des paramètres maison relèvent de l’étape 4. Conserver des sauvegardes privées indépendantes avant changement de stockage.
