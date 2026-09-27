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
- Une TierDefinition publiée fige sa RewardVersion. La primitive spécifique `TIER` accepte cette
  version après passage à `RETIRED`, mais vérifie toujours publication historique, tenant, unité,
  assignment et même LoyaltyProgram. La primitive générique FID-35 reste inchangée.
- L'archivage d'une Reward référencée par une TierDefinition `PUBLISHED` applicable est refusé avec
  le conflit historique FID-34 `REWARD_VERSION_PROTECTED`; la promesse n'est ni remplacée ni ignorée.
- La borne inclusive implique une échéance technique à `occurred_at + 365 jours + 1 microseconde`.
  `tier_reevaluation_state` la matérialise et le worker la traite par lots en verrouillant d'abord la
  Membership. Un curseur opaque amorce aussi les Memberships historiques sans scan global des
  Activities à chaque boucle.
- Les entrées numériques sont bornées de bout en bout à `int4` pour rank et `bigint` pour threshold.
  La fonction SQL valide les chaînes avant tout cast et retourne `P4201` en cas de dépassement.
- Toute publication de ProgramVersion réinitialise le backfill borné, même sans tier. Les
  Memberships portant un assignment actif restent candidates afin que le worker ferme l'ancien
  assignment et converge vers `null` avec un unique `tier.changed`.
- Les benefits de tier sont accordés uniquement si la Membership est `ACTIVE` au moment de la
  transition. La projection reste historisée pour `SUSPENDED`/`CLOSED`, sans grant et sans rollback
  d'une Activity ou d'un RETURN ; la primitive directe conserve une garde `P3502`.

## État

- Sources de vérité et implémentations FID-28/29/31/32/33/35 relues.
- Statut documentaire ADR-008 mis à jour avant l'implémentation métier.
- Migrations 0030 et additives 0031/0032, domaine/application, réévaluation Activity/Reversal et
  temporelle, outbox, RewardGrant V1 figé, API Business, projection Customer, OpenAPI/client et
  documentation implémentés. Le SHA de 0030 reste
  `aa99193250e1cf0c96810e9a2169afa251b4113f4df5c2db2257861a6d7dc262`; le SHA de 0031 reste
  `211e5377ef7c62040c6afd98212406fcd05a008d43b94e1945af029ae209513c`.
- FID-43, FID-44, FID-45 et FID-76 ne sont pas modifiés.

## Validation

- Migration complète 0001→0032, seconde exécution et `migrate:status` : succès sur base PostgreSQL
  vierge dédiée, aucune migration en attente.
- Tests ciblés second review : 11 fichiers / 83 tests, incluant DB tiers, concurrence worker,
  RewardGrants, Activity/RETURN et API : succès.
- `pnpm generate:api-client` et `pnpm check:api-client` : succès.
- `pnpm install --frozen-lockfile` : succès (pnpm 10.34.5).
- `pnpm check` : succès, 127 fichiers / 820 tests.
- `pnpm build` : succès, 12 tâches Turbo.

## Risques et handoff

- Préserver les changements locaux préexistants dans `apps/business/next-env.d.ts` et les fichiers
  non suivis `5432` / `6379` ; ils ne font pas partie de FID-42.
