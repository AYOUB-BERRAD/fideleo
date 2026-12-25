# Fideleo

Plateforme SaaS premium de fidélisation, monolithe modulaire TypeScript.
**État : squelette technique, pas une V1 métier fonctionnelle.**

## Gouvernance

Confluence : https://qliktable.atlassian.net/wiki/spaces/FID
Lire docs/00-governance.md, docs/02-scope.md, docs/08-adrs.md et docs/12-handoff.md.
13 Epics / 56 items préparés dans backlog.json ; aucun ticket Jira Fideleo créé tant que le projet dédié n’est pas accessible. Aucun dépôt GitHub cible accessible dans la session de préparation.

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
Customer est global ; Membership et ledger sont tenant-scoped. Pas de paiement, wallet financier, Missions, Collections ou Parrainage. Aucun Kafka, Kubernetes, Temporal ou ClickHouse.

## Versions

Versions directes exactes vérifiées via métadonnées npm. React/React Native suivent bundledNativeModules.json d’Expo 57.0.22. Le lockfile verrouille les dépendances transitives. Ces choix de versions sont une baseline de préparation à réévaluer dans l’ADR-012, pas une validation fournisseur ou sécurité complète.

Les numéros US/EP sont des identifiants de préparation. Les URLs Confluence et le manifeste de publication servent à reprendre sans doublons.
