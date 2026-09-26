# FID-42 — Niveaux de fidélité historisés

## Périmètre

- Base : `014aef073763fbc1a2d0c3ce3196f07f72917435`.
- Branche : `feature/FID-42-loyalty-tiers`.
- Jira : FID-42, In Progress, parent FID-7.
- ADR-008 acceptée par Mahir le 26 septembre 2026 ; FID-42 implémente uniquement les tiers.
- Hors périmètre : challenges, streaks, vues/simulations d'engagement complètes et FID-76.

## Décisions

- Les unités qualifiantes proviennent des Activities `ACCEPTED`, nettes de leurs
  `ActivityReversal`, sur la fenêtre inclusive `[asOf - 365 jours, asOf]` déterminée par la date
  source `activity.occurred_at`.
- Le solde, les redemptions, les expirations et les autres débits ledger n'interviennent jamais.
- Les règles de tier appartiennent à une `ProgramVersion` et une version publiée ou retirée reste
  immutable.
- Les assignments sont historisés ; une contrainte PostgreSQL interdit deux assignments actifs
  pour un même couple Membership/programme.
- Le schéma minimal de bénéfice V1 est borné aux RewardGrants lors de l'entrée dans un tier.
- L'écart minimal au modèle préparatoire est l'ajout de `program_id`, `program_version_id` et
  `created_at` sur `tier_assignment`, plus `created_at`/`updated_at` sur `tier_definition`. Ces
  colonnes rendent l'unicité active, l'explication par version et l'audit de matérialisation directs.
- Le verrouillage suit Membership → ProgramVersion/TierDefinition → TierAssignment actif →
  RewardGrant. La contrainte partielle PostgreSQL reste la barrière finale contre deux assignments
  actifs.
- La projection Customer utilise une fonction `SECURITY DEFINER` étroite qui vérifie le Customer et
  la propriété de la Membership ; aucun accès RLS brut aux Activity n'est ouvert.
- Aucun écran Business dédié n'est ajouté : les API B11 et le client généré sont prêts, tandis que
  la vue Engagement complète reste explicitement réservée à FID-45.

## État

- Sources de vérité et implémentations FID-28/29/31/32/33/35 relues.
- Statut documentaire ADR-008 mis à jour avant l'implémentation métier.
- Migration 0030, domaine/application, réévaluation Activity/Reversal, outbox, RewardGrant V1,
  API Business, projection Customer, OpenAPI/client et documentation implémentés.
- FID-43, FID-44, FID-45 et FID-76 ne sont pas modifiés.

## Validation

- Migration complète 0001→0030 et `migrate:status` : succès sur base PostgreSQL vierge dédiée.
- Tests ciblés : domaine, DB/RLS/concurrence/replay/grant, API Business et API Customer : succès.
- `pnpm generate:api-client` et `pnpm check:api-client` : succès.
- `pnpm install --frozen-lockfile` : succès (pnpm 10.34.5).
- `pnpm check` : succès, 126 fichiers / 810 tests.
- `pnpm build` : succès, 12 tâches Turbo.

## Risques et handoff

- Préserver les changements locaux préexistants dans `apps/business/next-env.d.ts` et les fichiers
  non suivis `5432` / `6379` ; ils ne font pas partie de FID-42.
