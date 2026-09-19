# FID-35 — Grants de fidélité / droits individuels à récompense

## Périmètre

US-022 livre `RewardGrant`, une attribution interne idempotente, la lecture Customer paginée et
l'écran C10. Les réservations/libérations FID-36, les remises/nonce/consommations FID-37, les
producteurs tiers/challenges automatiques et toute mutation ledger/FIFO/hold/stock sont exclus.

Sources relues : Jira FID-35 et ses commentaires, EP-05/US-022, Domain Model, ERD Rewards et
ADR-007 Confluence accepté. Le stock reste attaché à Reward/Store conformément à FID-34 fusionné,
malgré l'ancien snapshot ERD qui le rattachait à RewardVersion. Le registre Git peut encore afficher
ADR-006 « Proposé » alors que Confluence consigne son acceptation; FID-35 ne modifie aucun statut
d'ADR.

## Invariants et choix techniques

- Migration unique `0018_fid_35_reward_grants.sql`; aucune migration 0001→0017 n'est modifiée.
- Le grant est tenant-owned, immutable et unique par
  `(tenant_id,membership_id,source_type,source_ref)`. Cette identité ne contient ni clé HTTP, ni
  delivery/request UUID, ni RewardVersion.
- Une première attribution exige Membership ACTIVE, Reward ACTIVE et la RewardVersion publiée
  explicitement demandée. Même source/même version/dates rejoue le résultat; une différence est un
  conflit. Le replay conserve version et dates, y compris après retrait, nouvelle publication ou
  échéance.
- L'état V1 persistant est `ACTIVE`. La validité dérivée est `NOT_YET_VALID` avant `granted_at`,
  `VALID` sur `[granted_at,expires_at)` et `EXPIRED` exactement à l'échéance; `NULL` est sans
  échéance. Les gardes domaine et SQL ne réservent rien.
- L'adaptateur interne combine l'idempotence FID-31 et un verrou advisory transactionnel sur la
  source durable. Grant, audit et outbox `reward.granted` v1 sont atomiques. Le payload ne contient
  ni PII ni `source_ref`; aucun consumer fictif n'est enregistré.
- Les FK Membership/RewardVersion sont composites tenant-safe. RLS est activée/forcée;
  `fideleo_app` n'a aucun CRUD table et n'exécute que des fonctions étroites `SECURITY DEFINER`,
  `search_path=pg_catalog`, sans `EXECUTE PUBLIC`.
- `GET /v1/me/memberships/{membershipId}/reward-grants` vérifie session Customer, propriété et
  Membership ACTIVE. La projection étroite restitue uniquement la version du grant, même RETIRED,
  sans élargir le catalogue Customer aux autres versions historiques ou DRAFTs.
- C10 affiche contenu historique, coût bigint sous forme de chaîne, unité, conditions, dates,
  validité et pagination. Aucun bouton de réservation ou état FID-36/FID-37 n'est simulé.

## État réel

Le domaine, le cas d'usage, l'adaptateur PostgreSQL, la migration, l'événement, le contrat OpenAPI,
le client généré, le contrôleur Customer et C10 sont implémentés sur
`feature/FID-35-reward-grants`. Aucun producteur automatique n'est raccordé : seuls les futurs
producteurs internes autorisés peuvent appeler le service d'attribution.

## Validation

- `pnpm install --frozen-lockfile` : vert avec Node 24.19.0 et pnpm 10.34.5.
- PostgreSQL 18 / Redis 7 locaux dédiés : migrations vierges 0001→0018 vertes; second `migrate`
  et `migrate:status` retournent chacun `applied=[]`, `pending=[]`.
- `pnpm check` : vert, 80 fichiers et 521 tests; secret scan, frontières d'architecture,
  OpenAPI, client généré, lint, typecheck et format inclus. Les tests FID-35 comprennent 7 tests
  PostgreSQL, 2 API/e2e, 1 migration, 3 domaine, 2 application et 4 C10.
- `pnpm --filter @fideleo/business test:browser` : 1 parcours B10 passé; C10 est couvert par ses
  tests de projection/états React Native, sans prétendre à un parcours mobile E2E non disponible.
- `pnpm build` : vert, 12/12 tâches. Deux générations successives du client conservent l'empreinte
  `329cfba63e337db3ebe6eba7546b026d4175e2ab579a60bfa5b5fbdea85f3565`, sans diff Git.
- OpenAPI v1 compatible avec la base FID-34 `5e50cd3adc200f30d10fa26bcd023f671be64e88`.
- GitHub Actions PR #23, run `35471676907`, tentative 1 : quality gate complet vert en 3 min 30 s;
  API compilée `live=200`, `ready=200`, mutation anonyme `401`, worker arrêté proprement par
  SIGTERM.

## Risques et prochaine reprise

La disponibilité de stock ou d'unités ne fait pas partie de la validité d'un grant. FID-36 devra
réutiliser le garde dans sa transaction, puis gérer comptes, FIFO, stock et réservation durable de
10 minutes selon ADR-007. FID-37 restera responsable du nonce et de la remise. La recette intégrée
FID-34 demeure une réserve distincte; FID-35 ne change pas son statut Jira.
