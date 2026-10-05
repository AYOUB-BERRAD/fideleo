# FID-42 — Niveaux de fidélité historisés

## Périmètre

- Base : `014aef073763fbc1a2d0c3ce3196f07f72917435`.
- Branche : `feature/FID-42-loyalty-tiers`.
- Jira : FID-42, Done (vérifié le 5 octobre 2026), parent FID-7. Le correctif ci-dessous reste local et nécessite un ticket de bug distinct.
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


## Correctif de concurrence du worker — réconcilié après PR41 le 5 octobre 2026

### Périmètre et diagnostic

- Worktree isolé `fix/FID-42-tier-worker-deadlock-main`, depuis `main` à
  `527f5af446e0a0cab6fe8b4f1f7380f2461ab364` (PR41 FID-46 mergée).
- Le candidat initial `f243276` et son worktree restent intacts. Sa migration worker numérotée
  localement 0038 devient ici 0040 : la 0038 Customer 360 mergée reste immuable, et 0039 est
  réservée au correctif indépendant de fraîcheur FID-46. Les anciennes bases de test avec la
  0038 worker ne sont ni réutilisées ni réécrites ; la cible d’upgrade est le vrai main 0038.
- Reproduction déterministe sur main, migrations 0001→0038 : le backfill verrouille les états
  par Membership, tandis que le traitement des échéances les parcourt par date. Deux workers
  peuvent former un cycle et recevoir `40P01`. Le lot victime est annulé atomiquement, mais l'erreur
  remontait jusqu'à `WORKER_FATAL` et arrêtait le processus.
- La revue a aussi identifié l'inversion singleton du backfill → programme face à la publication
  programme → singleton. Le correctif couvre les deux ordres, sans modifier les règles de tier.

### Correction

- Migration additive `0040_fid_42_tier_worker_lock_order.sql` ; aucune migration existante
  n’est modifiée. Le runner accepte les versions non contiguës. La branche worker peut être
  validée indépendamment de la 0039 FID-46, sans modifier le comportement de cette dernière.
- Le backfill verrouille la Membership avant l'état. Un membre occupé arrête le lot sans franchir
  son curseur, avec `completed=false`. Les verrous Programme/Version sont non bloquants avant les
  écritures/FK ; une publication concurrente ne peut donc former un cycle avec le singleton.
- `PostgresTierReevaluationProcessor` prépare puis réévalue en deux statements autocommit
  séquentiels. La préparation validée reste durable si la réévaluation échoue ou si le worker
  s'arrête entre les deux phases. La fonction de préparation est accessible au seul rôle worker.
- Seul `40P01` est traduit en conflit transitoire. Le poller journalise un code constant sans SQL ni
  PII, attend `TIER_REEVALUATION_POLL_MS`, puis laisse la boucle reprendre au passage suivant.
  Cette attente s'applique même lorsque les autres pollers travaillent. Les autres erreurs restent
  propagées au traitement fatal existant ; aucune boucle de retries immédiats n'est ajoutée.
- Aucun endpoint, contrat OpenAPI, écran ou règle métier ne change.

### Livraison et exploitation

- Correctif local seulement : aucun ticket/PR créé, aucun push, merge ou déploiement autorisé pour
  cette branche. Préparer un bug séparé rattaché à FID-42/FID-7 ; ne pas rouvrir FID-42 implicitement.
- Lors d'une future livraison autorisée, arrêter les anciens workers, appliquer 0040 avec le rôle
  de migration, puis démarrer le worker corrigé. Le contrat SQL interne sépare désormais prepare
  et due : l'ancien binaire seul ne poursuit plus le backfill après 0040. Un retour applicatif doit
  conserver une préparation compatible ; privilégier une correction en avant, sans supprimer les
  états ni l'historique. Ce point ne constitue pas une autorisation de déploiement.
- Un verrou long peut retarder le curseur global jusqu'au prochain passage. Les échéances déjà
  matérialisées continuent d'être traitées, et aucune Membership n'est abandonnée par le curseur.

### Validation du candidat réconcilié

- Reproduction automatisée du vrai deadlock sur main 0038, puis upgrade 0040 et rerun ;
  préservation vérifiée du checksum 0038 et de la fonction de timeline opaque.
- 11 tests ciblés verts : baseline, concurrence, curseur, publication, droits runtime, rollback,
  traitement des deux phases, temporisation et propagation des erreurs non transitoires.
- Base vierge : 0001→0038 puis 0040 (39 migrations), rerun et statut sans migration restante.
- `pnpm install --frozen-lockfile`, puis `pnpm check` : 913 tests sur 144 fichiers ; contrats,
  types, lint et formatage verts. `pnpm build` : 12 tâches réussies.
- Worker compilé sur PostgreSQL/Redis locaux : injection `40P01`, rollback et reprise après
  temporisation, logs sans détail SQL/PII, SIGTERM code 0 ; `23514` reste fatal avec code 1.
- Compatibilité migrations : 0038→0039→0040 et 0038→0040→0039, rerun et statut vides, checksum
  0038 et définition de timeline opaque conservés. Les 8 tests de fraîcheur FID-46 passent dans
  chaque ordre ; les régressions tiers/poller passent aussi avec les deux migrations.
- Les branches restent séparées. Lors d’une future réunion, réconcilier les listes attendues de
  migrations et le test d’upgrade qui attend actuellement exactement 0040 ; les preuves ci-dessus
  valident les migrations et les comportements conjoints, pas une branche applicative fusionnée.
- Les résultats du candidat initial `f243276` restent conservés dans son worktree et son dossier
  de livraison distincts. Un premier lancement des tests ciblés dans le nouveau worktree n’a pu
  résoudre le package domain encore non compilé ; après compilation des dépendances, les tests
  ont été relancés sans modifier leurs assertions.
- Aucun écran ni parcours HTTP ne change ; pas de nouveau test navigateur nécessaire pour ce
  correctif worker. WorkOS réel n’est pas nécessaire à sa validation locale.
- Pré-revue Codex indépendante : aucun nouveau finding bloquant ; SQL 0040 identique au candidat
  initial hors en-tête, migration 0038 inchangée. Revue finale ancrée au commit dans le dossier de
  livraison local. Aucun outil Gemini/Antigravity utilisé.
