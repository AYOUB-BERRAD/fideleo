# FID-61 — Retour à 30 jours, comparaison des magasins et export (écran B18)

## Goal

Le commerçant voit si ses nouveaux clients reviennent vraiment, compare ses magasins et garde une
copie de ses chiffres.

## Scope

- `GET /tenants/{tenantId}/results/analytics` et trois ajouts sur `/resultats` : tuile « Retour à 30
  jours », tableau « Comparer les magasins » (dès deux magasins), « Télécharger en CSV ».
- Correction : un passage annulé ne compte plus dans les résultats.
- Couvre aussi les définitions d'indicateurs de FID-59 (calcul direct, sans table d'agrégats).

## Dependencies

- Jira : FID-61 et FID-59. ADR-019 §6. Aucune migration.

## Durable decisions

- Seules les cohortes dont les 30 jours sont écoulés comptent ; la période affichée est la leur.
- Un manager limité ne voit que ses magasins, à l'écran comme dans l'export.
- L'export ne contient que des comptes : il ne demande donc pas d'audit d'export de données client.

## Verification

- `packages/domain/src/insights/results.test.ts`, `packages/application/src/business-results.test.ts`
- `packages/database/src/business-results.database.integration.test.ts`
- `apps/api/src/business-results.e2e.test.ts`
- `apps/business/app/resultats/**`, `apps/business/browser-tests/results.spec.tsx`

## Risks / deferred work

- Calcul en direct : à revoir au-delà de 10 000 passages sur 90 jours (ADR-019).
- Comparaison avec la période précédente et récompenses débloquées : non couvertes.
