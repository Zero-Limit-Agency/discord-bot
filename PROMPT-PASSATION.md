# Passation Zero Limit

Les consignes actuelles figurent dans AGENTS.md et le guide de déploiement. Historique technique anonymisé.

- **Couleurs :** identité sombre, premium, bleue : bleu principal `#0461EA`, bleu clair `#31A5F8`.
- **AGENTS.md :**
  - code modulaire (commands / events / embeds / services / utils) ;
  - solutions simples ;
  - logs clairs ;
  - le bot doit démarrer même sans les variables optionnelles.

## Exploitation

Zero Limit construit les serveurs et transfère leur propriété. Le compte du propriétaire du bot garde seul les commandes via BOT_OWNER_IDS. Les clients utilisent les panneaux. Le mode structure seule permet une livraison autonome. Les fonctions permanentes nécessitent le bot en ligne.

Le README décrit le démarrage. Consulter [le guide](docs/GUIDE.md) pour la maintenance et les imports, [la CLI](docs/CLI.md) pour le pilotage local et [les vérifications manuelles](docs/TEST-LIVE.md) pour les essais sur un serveur fictif. Garder les données et les secrets hors du dépôt.

Avant toute livraison, exécuter `npm run verify-safe`. Préserver les données de WispByte et les configurations existantes. Une fusion sur main déclenche le déploiement. Les migrations, les actions Discord et tout recours à une API payante demandent une décision explicite de l’opérateur.
