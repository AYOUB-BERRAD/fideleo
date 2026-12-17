# FID-87 — Tableau de bord des résultats (lot A6)

## Goal

Donner au commerçant des résultats mesurés (passages, clients actifs, retour, nouveaux clients,
récompenses remises), sans gain inventé, pour rattraper Fidelix et Trohet.

## Scope

- In scope : endpoint `GET /tenants/{tenantId}/results`, permission `results.read`, écran
  `/resultats`, entrée dans la navigation et l'accueil.
- Explicitly out of scope : cohortes de retour à 30 jours, export, comparaison de magasins,
  agrégats précalculés (page Analytics B18).

## Dependencies

- Jira : FID-87. US-048, écran B02.
- ADRs : ADR-019 accepté par ayoub le 17/12.

## Durable decisions

- Calcul à la demande sous RLS ; remises comptées par `fideleo_business_results_fulfilled_count`.
- Fuseau : magasin, sinon plus ancien magasin actif, sinon Africa/Casablanca.
- « Tous les magasins » proposé au propriétaire seulement dans l'écran ; l'API l'accepte pour tout
  accès « tous magasins ».

## Current state

- Migration 0058. Domaine `insights/results.ts`, application `business-results.ts`, lecteur
  PostgreSQL `business-results.ts`, contrôleur API, écran Business.

## Verification

- Tests : domaine, permissions, application, intégration PostgreSQL (fuseaux, magasin, isolation),
  e2e API, proxy Business, composant navigateur.

## Risks / deferred work

- Performance à grande échelle (voir ADR-019, réexamen).
