# FID-30 — US-017 — Journal des points et soldes de fidélité

## Source de vérité

- Jira : FID-30 — `US-017 - Journal des points et soldes de fidélité`, parent FID-4.
- Le ticket Jira ne porte pas de description détaillée ; le cadrage fonctionnel canonique est `docs/backlog-ep-04.md` / US-017, complété par `docs/04-domain.md`, `docs/05-data.md`, `docs/erd-loyalty.md`, FID-28 et les ADR acceptés.
- Dépendances bloquantes vérifiées : FID-15 / US-002 Done ; FID-22 / US-009 Done ; FID-28 / US-015 Done.
- Base Git obligatoire : `main@ae2b467b8054e6a5cbe3131f296548ff3d11247e`.
- Branche : `feature/FID-30-loyalty-ledger`.

## Objectif

Livrer le socle comptable de fidélité V1 : un compte d'unités par Membership et programme, un ledger PostgreSQL append-only dont chaque écriture porte une provenance stable, et une projection de solde strictement reconstruisible depuis ce ledger. Les unités sont des entiers `bigint` et représentent uniquement `POINTS` ou `VISITS` ; elles ne sont jamais une devise ni un wallet financier.

FID-30 construit le moteur de persistance et de reconstruction. Il ne crée aucune Activity et ne calcule aucun gain métier : US-016/FID-29 utilisera ce socle plus tard. Il ne construit pas non plus l'outbox/idempotency infrastructure US-018/FID-31.

## Critères US-017

- Écritures source et comptes unitaires.
- `bigint` pour toutes les quantités/projections de fidélité.
- Provenance stable et explicable de chaque écriture.
- Le rôle applicatif ne peut ni UPDATE, ni DELETE, ni TRUNCATE le ledger.
- Une reconstruction du solde donne exactement la somme du ledger.
- Des écritures concurrentes ne perdent aucune entrée et ne divergent pas la projection.

## Modèle attendu

S'appuyer sur `docs/erd-loyalty.md` et n'ajouter que le minimum FID-30.

### loyalty_account

Base préparatoire :

- `id uuid` ;
- `tenant_id uuid` ;
- `membership_id uuid` ;
- `program_id uuid` ;
- `unit POINTS | VISITS` ;
- `version bigint` ;
- timestamps utiles.

Unicité obligatoire : `(tenant_id, membership_id, program_id)` et `(tenant_id,id)`.

Le compte est tenant-owned. Les FKs Membership/Program doivent être composites et tenant-safe.

Le `unit` doit être cohérent avec le mode du programme/version utilisé par les futurs appelants. Ne définir aucune politique de migration POINTS↔VISITS dans FID-30 ; si un appel tente d'utiliser une unité incompatible avec un compte existant, refuser explicitement.

### ledger_entry

Base préparatoire :

- `id uuid` ;
- `tenant_id uuid` ;
- `account_id uuid` ;
- `entry_kind` minimal et explicitement documenté ;
- `quantity bigint NOT NULL` ;
- `source_key text NOT NULL` ;
- `actor_ref text` ou équivalent minimal non-PII si utile ;
- `reason text` ou code borné si nécessaire ;
- `occurred_at timestamptz` ;
- `recorded_at timestamptz`.

Unicité minimale : `(tenant_id, account_id, source_key)` et `(tenant_id,id)`.

Ne crée pas `activity`, `activity_reversal`, `point_lot` ni `ledger_allocation` dans FID-30. Ne crée pas une fausse FK Activity avant que la table Activity existe réellement.

## Projection de solde

Le ledger est la source de vérité. Le solde opérationnel peut être matérialisé pour performance, mais il doit rester une projection reconstruisible.

Préférence : une projection minimale au niveau `loyalty_account` (`balance` ou nom explicite) avec `version`, mise à jour atomiquement dans la même transaction que l'INSERT ledger. Si le modèle actuel suggère une autre projection plus simple, la documenter et préserver ces invariants :

- `balance == SUM(ledger_entry.quantity)` pour le compte ;
- une commande de rebuild peut remettre la projection exactement à la somme ;
- aucune API/client ne peut rendre la projection autoritaire sur le ledger ;
- aucune modification directe runtime du solde hors primitive canonique de posting/rebuild.

La reconstruction doit être testable sur PostgreSQL réel, y compris après corruption volontaire de la projection par le rôle owner/migration puis rebuild.

## Primitive canonique de posting

Ne donne pas au runtime un INSERT brut sur `ledger_entry` si cela permet de désynchroniser la projection.

Créer une primitive étroite et transactionnelle, idéalement une fonction PostgreSQL `SECURITY DEFINER` ou mécanisme équivalent, par exemple `fideleo_post_loyalty_entry(...)`, avec :

- `search_path` verrouillé ;
- aucun EXECUTE pour PUBLIC ;
- EXECUTE uniquement au rôle runtime nécessaire ;
- vérification du contexte tenant et absence de perspective Customer tenant-wide ;
- verrou `FOR UPDATE` du compte ;
- validation account/tenant ;
- validation quantité/entry_kind ;
- unicité/provenance `source_key` ;
- INSERT ledger ;
- mise à jour atomique projection/version ;
- résultat borné (`entryId`, `accountVersion`, `balance`) sans donnée cross-tenant.

Le rôle runtime ne doit pas posséder les droits permettant de reproduire l'opération partiellement : pas d'INSERT ledger brut sans projection et pas d'UPDATE projection sans ledger.

FID-31 ajoutera l'idempotence de commande/outbox/retries distribués. FID-30 peut et doit avoir l'unicité locale `source_key` du ledger, mais ne crée pas `idempotency_receipt`, inbox/outbox, BullMQ ou dispatcher.

## Append-only réel

Le ledger doit être immuable pour `fideleo_app` :

- `UPDATE ledger_entry` impossible ;
- `DELETE ledger_entry` impossible ;
- `TRUNCATE ledger_entry` impossible ;
- pas de fonction runtime générique permettant de modifier une ancienne écriture.

Les corrections futures seront de nouvelles écritures compensatoires ; FID-30 ne met pas encore en œuvre retours/corrections métier US-019.

## Quantités / bigint

- PostgreSQL : `bigint` pour quantité, balance et version.
- TypeScript : ne jamais convertir silencieusement un `bigint` arbitraire en `number`.
- Toute future surface JSON doit être lossless selon les conventions FID-17.
- Tester des valeurs > `Number.MAX_SAFE_INTEGER` au niveau DB/domaine/repository.
- Rejeter zéro si une écriture nulle n'a aucun sens.
- `observed_minor` et `currency` appartiennent à Activity/FID-29, pas à FID-30.

## Types d'écriture FID-30

Choisir le plus petit vocabulaire nécessaire pour démontrer le ledger générique sans implémenter les tickets futurs.

Ne pas figer prématurément : expiration, retour, dette, allocation FIFO, reward/redemption ou sémantique ActivityAccepted.

Si un type `CREDIT`/`DEBIT` générique est retenu, documenter qu'il s'agit d'une primitive ledger interne et ne pas exposer d'endpoint arbitraire permettant au staff de fabriquer des débits/crédits. Toute règle sur solde négatif/dette relevant d'ADR-006 ne doit pas être inventée tant qu'il reste proposé.

## RLS / isolation

`loyalty_account` et `ledger_entry` sont tenant-owned :

- `ENABLE ROW LEVEL SECURITY` ;
- `FORCE ROW LEVEL SECURITY` ;
- runtime `NOSUPERUSER` / `NOBYPASSRLS` ;
- FKs composites tenant-safe ;
- `tenant_id` immuable.

Les policies Business doivent conserver la règle introduite en FID-22/FID-24/FID-26/FID-28 : `fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id()` si compatible avec les helpers existants.

Tests adversariaux obligatoires : Tenant A/B, aucun contexte, Customer+Tenant, pool `max=1` après rollback, cross-tenant account/FK/source.

## Compte et Membership

Un compte appartient à une Membership et un programme du même tenant.

Ne crée pas de compte pour : Membership inexistante, Membership d'un autre tenant, programme d'un autre tenant ou unité incompatible.

Ne modifie pas le lifecycle Membership.

FID-27 permet qu'un Customer soit effacé tout en conservant Membership/identifiants opaques. Le ledger ne doit donc stocker aucune PII Customer et doit rester cohérent après désidentification.

## Concurrence

Tester PostgreSQL réel avec au moins 12 postings simultanés sur le même compte, chacun avec une `source_key` distincte :

- 12 lignes ledger exactement ;
- aucune écriture perdue ;
- `balance`/projection égale la somme exacte ;
- `version` cohérente ;
- tenant B inchangé.

Tester également plusieurs appels simultanés avec la même `source_key` : aucune double écriture. Le comportement exact peut être conflit stable ou retour de l'écriture existante, mais il doit être déterministe et documenté. Ne prétends pas que cela remplace US-018/FID-31.

## Rebuild

Créer une primitive interne/ops de reconstruction d'un compte ou d'un tenant, non exposée publiquement, qui :

1. verrouille le compte ;
2. calcule `SUM(quantity)` du ledger ;
3. réécrit uniquement la projection mutable ;
4. ne modifie aucune `ledger_entry` ;
5. est idempotente ;
6. fonctionne tenant-scoped avec le rôle ops approprié.

Tester : projection volontairement altérée par le rôle owner -> rebuild -> égalité exacte avec SUM ledger -> second rebuild sans effet supplémentaire.

## API / application

FID-30 est un socle technique. Ne crée pas d'endpoint public ou Staff permettant de poster arbitrairement une écriture ledger.

Exposer des ports/application services internes clairs que FID-29 pourra appeler ultérieurement :

- ensure/get loyalty account ;
- post ledger entry ;
- read/reconstruct balance ;
- rebuild projection ops séparé.

N'ajoute un endpoint de lecture Customer/Business que s'il est explicitement requis par les contrats existants ; sinon garde la surface HTTP inchangée.

## ADR-006

ADR-006 reste **PROPOSÉ**. FID-30 ne doit pas l'annoncer comme accepté.

Ne pas implémenter : lots de gains FIFO, expiration, retours/compensations partielles métier, dette, holds/réservations ou politique de solde négatif issue d'ADR-006.

Le ledger append-only et les unités entières requis explicitement par US-017 peuvent être livrés sans accepter ces politiques futures.

## Hors périmètre

Ne pas implémenter :

- FID-29 / Activity / calcul des gains ;
- FID-31 / outbox, inbox, receipts, dispatcher, BullMQ métier ;
- retours/corrections métier ;
- lots/allocations/expiration ;
- rewards/redemptions ;
- tiers/challenges/streaks ;
- POS réel ;
- paiement/wallet/devise Fideleo ;
- Missions, Collections, Parrainage.

## Migration

Migration additive attendue : `0012_fid_30_loyalty_ledger.sql` ou nom équivalent explicite.

Ne modifier aucune migration `0001` à `0011`, maintenant mergées sur `main`.

## Documentation

Mettre à jour uniquement si réellement impacté : `docs/04-domain.md`, `docs/05-data.md`, `docs/erd-loyalty.md`, `docs/07-api.md` uniquement si surface HTTP change, `packages/database/README.md` et ce handoff.

## Tests obligatoires

Au minimum :

1. création/ensure compte POINTS ;
2. création/ensure compte VISITS ;
3. unicité account Membership+Program ;
4. cross-tenant membership/program refusés ;
5. unité incompatible refusée ;
6. posting ledger valide ;
7. `source_key` stable/unique ;
8. quantité zéro/invalide refusée ;
9. bigint > Number.MAX_SAFE_INTEGER conservé exactement ;
10. `balance == SUM(ledger)` ;
11. UPDATE ledger runtime refusé ;
12. DELETE ledger runtime refusé ;
13. TRUNCATE ledger runtime refusé ;
14. insertion ledger brute runtime refusée si elle bypass la projection ;
15. mutation directe projection runtime refusée ;
16. 12 postings concurrents distincts => aucune perte ;
17. postings concurrents même source => aucune double ligne ;
18. rebuild après divergence artificielle owner ;
19. second rebuild idempotent ;
20. Tenant A/B ;
21. aucun contexte ;
22. Customer+Tenant ;
23. pool reuse rollback ;
24. Customer effacé / Membership opaque n'introduit aucune dépendance PII ;
25. migrations 0001→0012 PostgreSQL 18 vierge ;
26. second migrate/status `pending=[]` ;
27. non-régression FID-19→FID-28.

## Validation finale

Exécuter réellement : `pnpm install --frozen-lockfile`, tests domain/application/database ciblés, PostgreSQL réel pour RLS/append-only/rebuild/concurrence, migrations 0001→0012 sur PostgreSQL 18 vierge, second migrate + status `pending=[]`, secret scan, architecture boundaries, lint/typecheck/format, `pnpm check`, `pnpm build`, probes compilées, OpenAPI/client checks si un contrat est réellement modifié, et CI GitHub PostgreSQL 18 + Redis 7.

Ne donne aucun compteur de tests inventé.

## Livraison

Ouvrir une PR vers `main` avec :

`Jira: FID-30`

`ADR: ADR-005`

Mentionner explicitement dans le corps que `ADR-006` reste proposé et n'est pas implémenté au-delà des invariants explicitement requis par US-017.

Ne pas merger la PR. Le merge intervient uniquement après revue indépendante et instruction explicite `GO merge FID-30`.

Le handoff final doit donner : schéma/migration, unité/account model, ledger entry, primitive canonique de posting, projection/rebuild, source_key, RLS/privilèges, bigint, concurrence, tests exacts, migrations, CI, SHA, PR et risques/reprises.

## État durable livré

- Migration unique `0012_fid_30_loyalty_ledger.sql` : `loyalty_account` et `ledger_entry`, FKs
  composites tenant-safe, RLS Business activée/forcée, `POINTS|VISITS`, quantités/balance/version
  `bigint`, et aucune PII Customer. Les entry kinds internes sont exactement `CREDIT` positif et
  `DEBIT` négatif; aucune règle de dette ou de solde minimal n'est ajoutée.
- `fideleo_app` possède seulement `SELECT` sur les tables et `EXECUTE` sur les fonctions étroites
  d'ensure/posting. `fideleo_post_loyalty_entry`, `SECURITY DEFINER` au
  `search_path=pg_catalog`, vérifie le contexte Business/tenant, verrouille le compte, insère le
  ledger puis incrémente balance/version atomiquement. UPDATE/DELETE/TRUNCATE/INSERT ledger brut et
  UPDATE balance direct sont refusés au runtime.
- `source_key` est unique localement par tenant/compte. Un replay au contenu identique retourne la
  même écriture; un contenu différent est refusé. Ce mécanisme n'est pas l'idempotence distribuée
  FID-31 et n'ajoute ni receipt, ni inbox/outbox.
- `fideleo_rebuild_loyalty_account`, exécutable seulement par le propriétaire/migration ops,
  verrouille le compte et remet `balance` à `SUM(quantity)` sans modifier le ledger ni `version`;
  un second rebuild est sans effet.
- Ports internes : ensure/get compte, posting, lecture de la projection et rebuilder ops séparé.
  Aucun endpoint HTTP ni contrat OpenAPI n'est ajouté.
- Validation locale Node 24.19.0 / pnpm 10.34.5 sur PostgreSQL 18.6 et Redis 7 : base vierge
  0001→0012, second migrate et status `pending=[]`; 11 tests PostgreSQL FID-30 verts, dont bigint
  exact `9007199378197780`, RLS/adversarial, Customer effacé, privilèges, rebuild, 12 postings
  distincts sans perte et 12 retries concurrents d'une même source donnant une ligne; `pnpm check`
  vert sur 56 fichiers / 316 tests réels; `pnpm build` et probes compilées live=200, ready=200,
  requête sans bearer=401.
- ADR-006 reste proposé. FID-30 ne crée aucune Activity, expiration FIFO, retour, dette, lot,
  allocation, reward ou redemption. Le rollback d'une migration appliquée reste forward-only.
