# FID-74 — Onboarding commerçant autonome

## Périmètre livré

- Wizard Business `/onboarding` en six étapes : Enseigne, Magasin, Programme, Avantage, Équipe,
  Review.
- Brouillon tenant-scoped PostgreSQL, partagé entre Owners et reprenable sur un autre appareil.
- Création/relecture des vraies ressources Store, LoyaltyProgram/ProgramVersion et
  Reward/RewardVersion; aucune table métier parallèle.
- BrandConfiguration reprise du tenant puis appliquée au premier Store, avec aperçu immédiat.
- Program POINTS ou VISITS, règle simple existante et preview serveur FID-28.
- Reward DRAFT, unité cohérente et stock premier magasin explicitement illimité ou borné.

## Concurrence et publication

`merchant_onboarding.version` est exposée par `ETag` et exigée par `If-Match`. Un seul draft actif
existe par tenant. Les IDs préalloués et persistés rendent les créations rejouables après une perte
de réponse. La publication explicite utilise les checkpoints `NONE`, `PROGRAM_PUBLISHED`,
`REWARD_PUBLISHED`, `COMPLETED`, relit les vraies versions et reprend après un crash entre Program
et Reward. Aucun changement d'étape ne publie.

## Sécurité et instrumentation

Les routes exigent un Owner actif, `tenant.manage` et une session sensible sur mutation. RLS est
forcée et les fonctions SQL étroites remplacent tout CRUD runtime direct. `started_at`,
`current_step`, `updated_at` et `completed_at` permettent de calculer temps d'activation et drafts
non terminés par étape, sans inventer une règle d'abandon.

## Validation

- Contrats stricts, migration fresh/upgrade/rerun et privilèges/RLS.
- API/PostgreSQL : reprise multi-appareil, conflits 412, matérialisation/replay, POINTS, VISITS,
  preview réel, readiness, publication explicite, reprise partielle et concurrence x20,
  isolation tenant, second Owner, non-Owner et Owner révoqué.
- Browser : nominal mobile, confirmation, clavier, reprise serveur et conservation des saisies.
- `pnpm check` : 123 fichiers, 792 tests passés; contrats OpenAPI et client généré reproductibles.
- `pnpm build` : 12 tâches réussies; route `/onboarding` incluse dans le build Next.js.
- Playwright Component Business : 17 tests passés, dont 3 parcours FID-74.

## Limites et handoff

Le socle ne fournit pas d'invitation Staff réelle : l'étape Équipe ne collecte aucun e-mail et
propose uniquement de différer. Aucun upload de logo n'est ajouté; seule une URL HTTPS validée est
acceptée. Le code Store et le nom racine du Reward deviennent immuables après création selon les
domaines existants; le wizard les verrouille alors au lieu de simuler une édition.
