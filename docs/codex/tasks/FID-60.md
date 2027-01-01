# FID-60 — Risque de départ d'un client, avec son explication

## Goal

Sur la fiche client, le commerçant voit si un habitué s'éloigne et pourquoi.

## Scope

- Champ `departureRisk` de `GET /tenants/{tenantId}/memberships/{membershipId}/customer-360`.
- Section « Risque de départ » de la fiche : niveau, repère sur 100, faits, date.
- Hors périmètre : relance automatique, tri de la liste par risque, apprentissage automatique.

## Dependencies

- Jira : FID-60. ADR-010 (avenant du 1er janvier 2027). Aucune migration.

## Durable decisions

- Moins de 60 jours d'adhésion ou moins de 3 passages : « Pas encore assez d'historique », sans score.
- Calcul à la lecture, rien n'est stocké. Même définition du passage net que les résultats.

## Verification

- `packages/domain/src/insights/departure-risk.test.ts`
- `packages/database/src/customer-360-freshness.database.integration.test.ts`
- `apps/api/src/customer-360.e2e.test.ts`, `apps/business/browser-tests/customers-console.spec.tsx`

## Risks / deferred work

- Seuils à calibrer avec de vrais clients ; H1 ignore le rythme propre de chacun.
