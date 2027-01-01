# Fideleo

Plateforme SaaS premium de fidélisation, monolithe modulaire TypeScript.
**État au 1er janvier 2027 : prêt pour un premier commerce pilote, pas encore hébergé.**

Livré : inscription du commerçant, carte de fidélité Google Wallet (Apple Wallet prêt, éteint sans
compte Passinstance), pages client en français, arabe et darija, caisse sur téléphone avec ou sans
réseau, récompenses, niveaux, défis et séries, relances sur la carte, avis Google, résultats, risque
de départ, segments, annuaire, site public et console superadmin. Mise en production :
[docs/runbooks/MISE-EN-PRODUCTION.md](docs/runbooks/MISE-EN-PRODUCTION.md).

Pas livré : envoi de messages WhatsApp et d'e-mails réels (fournisseur à choisir), automations
configurables, mesure des campagnes, logiciel de caisse réel, assistant IA, application mobile dans
les magasins d'applications.

## Gouvernance

Confluence : https://qliktable.atlassian.net/wiki/spaces/FID
Lire docs/00-governance.md, docs/02-scope.md, docs/08-adrs.md et docs/12-handoff.md.
Jira : https://qliktable.atlassian.net/browse/FID. Un fichier par ticket livré dans docs/codex/tasks. backlog.json est la préparation d'origine, pas l'état du code.

## Démarrage du socle

Node 24.24.0 et pnpm 10.34.5.

```
pnpm install --frozen-lockfile
pnpm check
pnpm build
pnpm --filter @fideleo/api start
```

Guide local complet : [docs/development.md](docs/development.md).
Liveness : GET http://127.0.0.1:3001/v1/health/live. Readiness PostgreSQL + Redis : GET http://127.0.0.1:3001/v1/health/ready.
État agrégé des workers : GET http://127.0.0.1:3001/v1/health/operations ; procédure de reprise :
`docs/runbooks/OPS-WORKER-STALLED.md`.
Business : `pnpm --filter @fideleo/business dev`. Mobile : `pnpm --filter @fideleo/customer dev`.
API/worker `dev` compile en watch ; démarrer le processus compilé séparément. Le worker distribue
l'outbox FID-31 et son poller PostgreSQL-first traite les expirations FID-33. Les réglages sont
`OUTBOX_*`, `EXPIRATION_*` et `TIER_REEVALUATION_*`; SIGTERM arrête proprement la boucle et
ferme PostgreSQL, Redis et le contexte Nest.
Infra locale facultative : `docker compose -f infra/compose.yaml up -d`. Docker/PostgreSQL réel doivent être vérifiés dans l’environnement d’implémentation. Credentials uniquement de démonstration locale ; pas de secrets réels.

## Frontières

apps/business (Next), apps/customer (Expo), apps/api (Nest/Fastify), apps/worker (Nest/BullMQ).
packages/domain, application, database, contracts, config, api-client, design-tokens, ui-web, ui-native.
Customer est global ; Membership et ledger sont limités à un commerce. Pas de paiement, wallet financier, Missions, Collections ou Parrainage. Aucun Kafka, Kubernetes, Temporal ou ClickHouse.

## Versions

Versions directes exactes vérifiées via métadonnées npm. React/React Native suivent bundledNativeModules.json d’Expo 57.0.22. Le lockfile verrouille les dépendances transitives. Les correctifs de sécurité des dépendances transitives sont dans `pnpm-workspace.yaml` (`pnpm audit`).

Les numéros US/EP sont des identifiants de préparation. Les URLs Confluence et le manifeste de publication servent à reprendre sans doublons.
