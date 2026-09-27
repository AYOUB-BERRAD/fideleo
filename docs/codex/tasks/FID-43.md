# FID-43 — Challenges datés

## Périmètre

- Base : `bf20a3a4db206fdf2444d7aabf1fd4e53e4c821e` (`main` après merge FID-42).
- Branche : `feature/FID-43-dated-challenges`.
- Jira : FID-43, In Progress, parent FID-7.
- Référence backlog : US-030 — Configurer et calculer les challenges datés.
- ADR-008 acceptée par Mahir le 26 septembre 2026.
- Dépendances préparatoires : US-015, US-018, US-019, US-022.
- Hors périmètre : streaks FID-44, vues/simulations d'engagement complètes FID-45, Missions,
  Collections, Parrainage, campagnes et automations.

## Sources de vérité

Lire avant implémentation :
- `AGENTS.md`, `CODEX_HANDOFF.md`, `docs/12-handoff.md`.
- `docs/02-scope.md`, en particulier RG-07 et RG-09.
- `docs/04-domain.md`, `docs/data-model.json`, `docs/09-screens.md`.
- `docs/adr-008.md`.
- Les implémentations FID-28/FID-31/FID-32/FID-35/FID-42 déjà présentes sur `main`.

Jira fait foi pour le besoin, ADR-008 pour les choix structurants acceptés, et le code/migrations/tests
pour l'état réellement implémenté.

## Besoin Jira

### Exigences
- Objectifs sur activités valides.
- Contributions dédupliquées.
- Bonus non récursif.

### Critères d'acceptation
- Une activité contribue une seule fois.
- Un gain bonus ne se qualifie pas comme visite.
- Un challenge hors période n'accorde pas de droit.

## Modèle préparatoire à confronter au code réel

Le snapshot `docs/data-model.json` prévoit :
- `challenge` : tenant, ProgramVersion, version, nom, métrique, cible, période datée,
  RewardVersion optionnelle, bonus_units et statut.
- `challenge_progress` : une projection par challenge/Membership avec progression, complétion et
  version.
- `challenge_contribution` : Activity source, quantité et éventuelle compensation liée à un
  ActivityReversal.

Ne recopier ce modèle que s'il respecte les invariants déjà livrés. Adapter minimalement les colonnes
nécessaires aux contraintes, à l'idempotence, à l'audit et à la concurrence.

## Invariants obligatoires

1. Une règle de challenge appartient à une ProgramVersion et devient immutable après publication.
   La configuration ne modifie jamais une version publiée ou retirée.
2. La période est explicite et valide ; les calculs utilisent l'horodatage métier de l'Activity.
   Employer une convention d'intervalle déterministe cohérente avec les autres contrats temporels
   (préférer `[startsAt, endsAt)` si aucune source acceptée ne la contredit) et la tester aux bornes.
3. Seules les Activities réellement `ACCEPTED` et qualifiées par la règle contribuent. Aucun
   événement bonus, RewardGrant, LedgerEntry ou effet dérivé ne doit être transformé en Activity
   synthétique pour réentrer dans le moteur.
4. Une Activity source ne contribue qu'une fois à un même challenge/Membership, y compris sous
   retries ou concurrence. PostgreSQL porte la barrière d'unicité finale.
5. Les RETURN/CORRECTION applicables compensent la métrique de manière idempotente et traçable ;
   la progression nette ne devient jamais négative.
6. La transition vers la complétion est unique et atomique avec `challenge.completed` / le contrat
   d'événement retenu, les éventuels bonus et les éventuels droits Reward. Un replay ne double aucun
   effet.
7. `bonus_units` est un gain explicitement balisé `CHALLENGE` et ne crée pas de nouvelle visite.
   Réutiliser le ledger append-only et ses invariants ; ne jamais éditer une écriture historique.
8. Si une RewardVersion est utilisée comme droit de challenge, préserver les invariants FID-35 :
   tenant/programme cohérents, version admissible selon la promesse figée, Membership éligible,
   unicité métier de la source et aucun double grant. Ne pas affaiblir la primitive générique.
9. Un Activity hors période ne modifie ni progression, ni bonus, ni RewardGrant, ni outbox de
   complétion.
10. Après compensation sous le seuil, l'historique de la complétion reste explicable. Les droits
    non consommés doivent être réévalués conformément à RG-09 sans supprimer l'historique ni
    invalider rétroactivement une Redemption déjà `FULFILLED`. Ne pas rendre RewardGrant mutable
    par facilité : préférer une compensation/garde append-only étroite si le code existant l'exige.
11. Le verrouillage et les contraintes doivent rendre deux traitements concurrents équivalents à une
    seule transition effective.
12. Respecter RLS, tenant scope, Membership ownership et les conventions d'erreurs/HTTP existantes.

## API et projections

Implémenter le minimum vertical nécessaire à US-030 et préparer C12/B12 sans livrer les écrans
complets de FID-45 :
- configuration/listing Business des challenges d'une ProgramVersion DRAFT puis lecture historique ;
- lecture Business de la progression d'une Membership autorisée ;
- projection Customer-scoped de ses challenges/progressions ;
- OpenAPI et client généré cohérents.

Suivre les conventions de routes et permissions déjà utilisées par Programs, Tiers et Customer
Loyalty. Ne pas ajouter un endpoint public permettant de forcer une complétion ou un grant.

## Traitement

- Raccorder le moteur après Activity acceptée et après RETURN/CORRECTION, dans la transaction ou le
  mécanisme durable cohérent avec l'architecture existante.
- Toute écriture métier + audit + outbox associée doit être atomique.
- Si un worker/backfill est réellement nécessaire pour une échéance temporelle, le rendre borné,
  cursor-based et idempotent ; ne pas introduire de scan global périodique sans justification.
- Conserver le traitement offline-first et PostgreSQL-first déjà établi ; aucune nouvelle
  infrastructure.

## Tests de risques minimum

Couvrir au minimum :
- même Activity rejouée deux fois ;
- deux workers/transactions concurrents autour de la dernière contribution ;
- Activity exactement aux deux bornes de période ;
- Activity hors période ;
- bonus challenge qui n'augmente pas un challenge de visites ;
- RETURN/CORRECTION partiel et total, replay de reversal ;
- passage sous le seuil après complétion, droit non consommé et droit déjà consommé ;
- RewardVersion cross-tenant/cross-program refusée ;
- Membership SUSPENDED/CLOSED au moment d'un effet secondaire ;
- isolation RLS tenant A/B ;
- publication immuable ;
- bornes numériques jusqu'à PostgreSQL ;
- replay d'outbox/effet sans double bonus, double grant ou double `challenge.completed`.

## Validation attendue

- migrations fraîches depuis 0001 jusqu'à la nouvelle migration, rerun et `migrate:status` propres ;
- tests ciblés domaine/application/database/API/worker ;
- `pnpm generate:api-client` puis `pnpm check:api-client` ;
- `pnpm check` ;
- `pnpm build`.
- CI GitHub verte avant demande de merge.

## Contraintes de livraison

- Zero auto-deploy.
- Ne pas merger automatiquement.
- Ne pas modifier FID-44/FID-45/FID-76.
- Préserver tout changement local ou fichier non suivi qui n'appartient pas à FID-43.
- PR finale liée à FID-43 et ADR-008 avec résumé, migrations, invariants, tests, risques résiduels et
  SHA final.
