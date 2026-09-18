# FID-33 — US-020 — Expiration FIFO et reconstruction fidélité

## Source de vérité

- Jira : `FID-33` — US-020 — Expiration FIFO et reconstruction fidélité.
- Parent : `FID-4` / EP-04 — Moteur de fidélité et ledger.
- Backlog canonique : `docs/backlog-ep-04.md` / US-020.
- Règles produit : `docs/02-scope.md`, notamment RG-05 et RG-08.
- Architecture/data : `docs/03-architecture.md`, `docs/04-domain.md`, `docs/05-data.md`, `docs/06-security.md`, `docs/07-api.md`, `docs/erd-loyalty.md`, `docs/data-model.json`.
- ADR : ADR-005 et ADR-006 acceptés.
- Dépendances : FID-30 / US-017 Done, FID-31 / US-018 Done, FID-32 / US-019 Done.
- Base Git : `main@60a2d7bd5ffb4b0c3b0252bece00302ab9071455`.
- Branche : `feature/FID-33-fifo-expiration-reconciliation`.

## Objectif

Livrer le socle V1 de lots et d'expiration sans réécrire le ledger :

- un lot immuable par CREDIT ;
- allocations positives des DEBITs vers les lots ;
- consommation FIFO par `expires_at`, puis `created_at`, puis `id` ;
- expiration idempotente des quantités restantes non réservées ;
- holds internes protégeant une quantité jusqu'à leur échéance ;
- dette FID-32 absorbée par les CREDITs futurs avant disponibilité ;
- reconstruction/rapprochement ops des comptes et lots ;
- worker PostgreSQL-first, concurrent-safe et rejouable.

Le ledger FID-30 reste la seule vérité comptable. Les lots, allocations et holds expliquent la disponibilité et l'expiration ; ils ne remplacent jamais `SUM(ledger_entry.quantity)`.

## Critères US-020

1. Rejouer une expiration ne crée aucun second DEBIT.
2. Une quantité réservée reste protégée jusqu'à la fin du hold.
3. La reconstruction du solde et des lots respecte les retours partiels et la dette.
4. Les opérations concurrentes ne surconsomment, ne surexpirent et ne surréservent jamais.

## Hors scope strict

FID-33 ne construit pas :

- catalogue Reward / RewardVersion ;
- Redemption HTTP ou parcours client de remise ;
- stock reward ;
- fulfillment magasin ;
- paiement, wallet ou FX ;
- campagne/challenge/tier/streak ;
- POS fournisseur réel.

Les holds sont une primitive interne générique destinée aux futurs redemptions, sans endpoint public de réservation dans FID-33.

## Migration

Créer uniquement :

`packages/database/migrations/0016_fid_33_fifo_expiration_reconciliation.sql`

Ne modifier aucune migration `0001` à `0015`.

La migration doit fonctionner sur une base contenant déjà des comptes et écritures FID-29/FID-32. Elle doit backfiller les projections de lots/allocation de manière transactionnelle et échouer explicitement si un invariant historique est impossible à reconstruire.

## Activation de la politique d'expiration

`program_version.expires_after_days` existe déjà mais FID-28 le forçait à `NULL`.

FID-33 doit :

- supprimer uniquement dans `0016` la contrainte FID-28 qui impose `NULL` ;
- accepter `NULL` (jamais d'expiration) ou un entier strictement positif borné techniquement ;
- permettre la modification uniquement sur DRAFT ;
- conserver l'immutabilité PUBLISHED/RETIRED ;
- snapshotter la valeur dans la ProgramVersion utilisée par l'Activity ;
- ne jamais appliquer rétroactivement une nouvelle durée à un CREDIT historique.

Sémantique V1 explicite :

`lot.expires_at = ledger_entry.occurred_at + expires_after_days * interval '1 day'`

Il s'agit d'une durée écoulée exacte en UTC. `NULL` signifie sans expiration. Toute future sémantique « fin de journée locale » nécessitera une décision explicite distincte ; ne l'invente pas silencieusement.

## Compatibilité OpenAPI v1

Le contrat v1 actuel expose un champ requis `expiresAfterDays` typé uniquement `null`. Le widening direct vers `integer|null` est considéré breaking par le gate FID-17.

Ne contourne pas le checker et ne fragilise pas v1.

Stratégie compatible attendue :

- conserver dans la réponse v1 le champ historique `expiresAfterDays: null`, marqué deprecated ;
- ajouter de façon additive un champ optionnel `expirationPolicy` :
  - `{ "kind": "NEVER" }`, ou
  - `{ "kind": "AFTER_DAYS", "days": <entier positif> }` ;
- accepter `expirationPolicy` comme champ optionnel dans Create/PATCH DRAFT ;
- mapper cette structure vers le vrai `ProgramVersion.expiresAfterDays` interne ;
- régénérer le client sans rupture de la baseline v1.

Ne crée pas `/v2` uniquement pour ce ticket. Documenter clairement la dette de dépréciation du placeholder `expiresAfterDays` pour une future v2.

## Modèle SQL minimal

### `point_lot`

Lot tenant-owned, un par CREDIT :

- `id uuid` ;
- `tenant_id uuid` ;
- `account_id uuid` ;
- `credit_entry_id uuid` ;
- `granted_quantity bigint > 0` ;
- `expires_at timestamptz NULL` ;
- `created_at timestamptz`.

Contraintes :

- `UNIQUE(tenant_id,id)` ;
- `UNIQUE(tenant_id,credit_entry_id)` ;
- FKs composites tenant-safe vers compte et ledger ;
- défense SQL garantissant que le ledger référencé est un CREDIT positif du même compte et que `granted_quantity = credit.quantity` ;
- champs structurels immuables pour les rôles runtime.

Malgré le nom historique `point_lot`, le lot porte l'unité du compte et doit fonctionner pour POINTS comme VISITS.

### `ledger_allocation`

Allocation append-only d'un DEBIT vers un lot :

- `id uuid` ;
- `tenant_id uuid` ;
- `account_id uuid` ;
- `debit_entry_id uuid` ;
- `point_lot_id uuid` ;
- `quantity bigint > 0` ;
- `created_at timestamptz`.

Contraintes :

- `UNIQUE(tenant_id,id)` ;
- `UNIQUE(tenant_id,debit_entry_id,point_lot_id)` ;
- FKs composites tenant-safe ;
- même compte pour debit et lot ;
- somme des allocations d'un DEBIT `<= abs(debit.quantity)` ;
- somme des allocations d'un lot `<= granted_quantity` ;
- append-only runtime.

Un DEBIT utilisateur/expiration doit être entièrement alloué. Un DEBIT d'ajustement FID-32 peut rester partiellement non alloué : le reliquat représente la dette à absorber par de futurs CREDITs.

### Holds internes

Créer une primitive générique minimale, sans Reward/Redemption :

#### `loyalty_hold`

- `id uuid` ;
- `tenant_id uuid` ;
- `account_id uuid` ;
- `source_key text` durable ;
- `quantity bigint > 0` ;
- `status ACTIVE | RELEASED | EXPIRED` ;
- `expires_at timestamptz` ;
- `created_at`, `updated_at`, `released_at`/`expired_at` selon le modèle retenu.

#### `loyalty_hold_allocation`

- `hold_id` ;
- `point_lot_id` ;
- `quantity bigint > 0` ;
- tenant/account cohérents ;
- unicité hold/lot ;
- historique non supprimé par runtime.

Une hold ACTIVE est valide sur l'intervalle `[created_at, expires_at)`. À `now == expires_at`, elle ne protège plus la quantité.

Le statut est opérationnel et peut évoluer uniquement par fonctions étroites. Aucun CRUD table brut pour le runtime.

## Ordre de verrouillage

Toujours respecter :

`account -> lots (ordre FIFO) -> holds/allocations`

Pour une ActivityReversal FID-32, conserver l'ordre existant `account -> Activity` puis lots, sans introduire d'ordre contradictoire.

Documenter et tester les deadlocks/retries. Ne verrouille jamais des comptes de plusieurs tenants dans un ordre non déterministe.

## FIFO

Ordre canonique :

1. `expires_at ASC NULLS LAST` ;
2. `created_at ASC` ;
3. `id ASC`.

Sont disponibles pour une nouvelle dépense/réservation :

- lots non épuisés ;
- lots non expirés à `now` ;
- quantité non déjà allouée ;
- quantité non couverte par une hold ACTIVE.

Une dette globale est prioritaire : si `balance < 0`, aucune nouvelle dépense/hold n'est autorisée même si un lot isolé semble disponible.

## Posting ledger enrichi

FID-30 reste le posting canonique. `0016` peut remplacer `fideleo_post_loyalty_entry`, mais pas créer un second chemin incohérent.

### CREDIT

Dans la même transaction :

1. verrouiller le compte ;
2. insérer/rejouer le CREDIT ;
3. créer exactement un lot ;
4. calculer son échéance depuis la ProgramVersion de l'Activity si la source est `activity:<uuid>` ;
5. absorber d'abord les reliquats de dette non alloués les plus anciens ;
6. mettre à jour balance/version ;
7. conserver l'idempotence source_key existante.

Exemple obligatoire :

- balance `-5` ;
- CREDIT `+7` ;
- le nouveau lot est de 7, mais 5 sont alloués à la dette historique ;
- balance `2`, lot réellement disponible `2`.

### DEBIT ordinaire

- traiter les expirations devenues exigibles avant le calcul de disponibilité ;
- refuser si dette ;
- refuser si quantité > disponible ;
- allouer intégralement FIFO ;
- posting + allocations + projection dans une transaction.

### DEBIT adjustment FID-32

- conserver la possibilité de créer/aggraver une dette validée ;
- allouer FIFO toute quantité actuellement disponible ;
- laisser le reliquat non alloué comme dette ;
- ne jamais modifier le reversal, le CREDIT original ou une allocation existante.

### DEBIT expiration

- cible un lot précis ;
- porte une source déterministe ;
- allocation exacte sur ce lot ;
- ne dépasse jamais le restant non réservé.

## Expiration par tranches

Un lot peut avoir une partie réservée au moment de son échéance. L'expiration doit alors débiter la partie libre immédiatement, puis le reliquat lorsque la hold cesse.

Une seule source `expiration:<lotId>` ne suffit donc pas.

Utiliser une clé stable par tranche, par exemple :

`expiration:<lotId>:<cumulativeExpiredBefore>`

Sous verrou du lot :

- calculer la quantité déjà expirée/allouée ;
- calculer le restant actuellement expirable ;
- si zéro, aucun effet ;
- sinon poster un DEBIT exact avec la clé dérivée du curseur cumulatif ;
- créer l'allocation au lot et l'outbox dans la même transaction.

Un replay après commit constate le nouveau curseur et ne double jamais le débit. Une quantité libérée plus tard produit une nouvelle tranche avec un autre curseur déterministe.

## Worker d'expiration

Étendre `apps/worker` avec un poller d'expiration PostgreSQL-first :

- rôle `fideleo_worker` toujours `NOSUPERUSER NOBYPASSRLS` ;
- aucune lecture/écriture brute globale ;
- fonctions `SECURITY DEFINER`, `search_path=pg_catalog`, sans EXECUTE PUBLIC ;
- claim concurrent-safe (`FOR UPDATE SKIP LOCKED` ou traitement atomique équivalent) ;
- batch borné ;
- plusieurs workers peuvent tourner sans double expiration ;
- panne/crash avant commit : aucun effet ;
- panne après commit : replay sans second débit.

Le worker ne doit pas dépendre de Redis pour la vérité de l'expiration. BullMQ peut orchestrer, mais PostgreSQL et la source_key déterministe font foi.

## Event outbox

Chaque tranche expirée publie atomiquement :

`loyalty.expired` v1

Payload minimal non-PII recommandé :

- `lotId` ;
- `accountId` ;
- `ledgerEntryId` ;
- `quantity` string ;
- `balance` string ;
- `available` string ;
- `debt` string ;
- `expiredAt`.

Aggregate recommandé : `point-lot`, aggregateId = lotId. Utiliser une aggregateVersion stable correspondant à la tranche/cursor pour éviter les collisions d'outbox.

## Holds

Primitive interne attendue :

- réserver une quantité jusqu'à `expiresAt` ;
- lire/rejouer une même source ;
- libérer explicitement ;
- expirer automatiquement à l'échéance.

Création d'une hold :

1. verrouiller le compte ;
2. solder les expirations exigibles ;
3. refuser si dette ;
4. vérifier la disponibilité globale ;
5. allouer FIFO sur lots non expirés/non réservés ;
6. commit atomique.

Même source/contenu : même hold. Même source/contenu différent : conflit stable.

À la fin du hold, les allocations ne protègent plus les lots. Toute quantité dont le lot est déjà arrivé à échéance devient immédiatement éligible au job d'expiration.

Ne crée pas d'endpoint public. Les futurs tickets Reward/Redemption consommeront cette primitive.

## Position canonique

Après règlement des expirations exigibles :

- `balance = SUM(ledger.quantity)` ;
- `debt = max(-balance, 0)` ;
- `activeHolds = SUM(hold allocations ACTIVE à now)` ;
- `available = max(0, balance - activeHolds)`.

La somme des lots non expirés/non alloués/non réservés doit être cohérente avec `available`. Les projections Customer 360 ne font jamais autorité.

Mettre à jour le helper FID-32 sans casser ses usages. Une position sans hold doit conserver le comportement existant.

## Backfill de 0016

Les versions antérieures à FID-33 avaient `expires_after_days = NULL`, donc leurs CREDITs sont non expirants.

La migration doit :

1. créer un lot pour chaque CREDIT existant ;
2. utiliser `granted_quantity = credit.quantity`, `created_at = credit.recorded_at`, `expires_at = NULL` ;
3. rejouer les DEBITs par compte dans l'ordre ledger pour créer les allocations FIFO ;
4. laisser non alloué tout reliquat de dette ;
5. vérifier `account.balance = SUM(ledger.quantity)` ;
6. vérifier que le restant global des lots correspond à `max(balance,0)` ;
7. échouer et rollback intégralement si les données historiques sont incohérentes.

Aucun ledger historique n'est modifié.

## Rapprochement / reconstruction ops

Ajouter une commande ops/interne, sans endpoint HTTP public.

Elle doit au minimum :

- verrouiller un compte ;
- recalculer la balance depuis le ledger ;
- garantir un lot pour chaque CREDIT ;
- valider les bornes des allocations et holds ;
- recalculer le restant logique par lot ;
- vérifier `remaining lots`, dette, holds et disponible ;
- réparer les projections manquantes seulement lorsque le résultat est déterministe ;
- refuser avec un conflit explicite plutôt que réécrire silencieusement une allocation historique contradictoire ;
- être idempotente.

Une reconstruction destructive doit être ops-only et refuser de démarrer avec des holds ACTIVE. Le runtime web/worker ne reçoit jamais de privilège de suppression générale.

Scénario obligatoire de rapprochement :

- CREDIT +10 ;
- DEBIT ordinaire -6 ;
- RETURN -8 : allocation de 4 + dette 4 ;
- CREDIT futur +5 : 4 absorbent la dette, 1 reste disponible ;
- balance = 1 ; debt = 0 ; available = 1 ;
- reconstruction produit exactement le même état et un second passage est sans effet.

## RLS et privilèges

Toutes les nouvelles tables tenant-owned :

- `ENABLE ROW LEVEL SECURITY` ;
- `FORCE ROW LEVEL SECURITY` ;
- Business policy exige `fideleo_current_customer_id() IS NULL` et tenant courant ;
- FKs composites tenant-safe ;
- `fideleo_app` et `fideleo_worker` restent NOSUPERUSER/NOBYPASSRLS.

Le runtime ne peut pas :

- INSERT/UPDATE/DELETE/TRUNCATE lots ou allocations directement ;
- fabriquer une hold ;
- marquer arbitrairement une hold terminée ;
- créer un DEBIT expiration brut ;
- réécrire une allocation FIFO ;
- exécuter la reconstruction ops.

## Concurrence obligatoire

PostgreSQL réel :

1. 12 dépenses concurrentes sur les mêmes lots : aucune surconsommation, somme allouée bornée.
2. 12 holds concurrentes dépassant ensemble le disponible : seules les réservations couvertes réussissent.
3. 12 workers d'expiration sur le même lot : exactement une tranche/debit/event par cursor.
4. expiration en concurrence avec création de hold : résultat sérialisé, jamais quantité à la fois expirée et réservée.
5. hold expirant pendant expiration : quantité protégée strictement avant `expires_at`, expirée à/ensuite.
6. RETURN partiel concurrent avec expiration/spend : invariants compte/lots conservés.
7. pool max=1 après rollback : aucun contexte ni verrou fuit.

## Tests minimum

- expiration désactivée par défaut ;
- expirationPolicy DRAFT valide/invalide ;
- PUBLISHED/RETIRED immuables ;
- lot créé pour CREDIT POINTS et VISITS ;
- un seul lot par CREDIT sous retry ;
- FIFO exact `expires_at,created_at,id` ;
- débit multi-lots ;
- dette partielle puis CREDIT futur ;
- RETURN partiel et reconstruction ;
- hold protège à `expires_at - 1 ms` ;
- hold ne protège plus à `expires_at` ;
- expiration partielle avec hold, puis tranche restante ;
- replay expiration ;
- crash avant/après commit ;
- 12x spend/hold/expiration ;
- backfill comptes positifs, zéro et négatifs ;
- RLS A/B, aucun contexte, Customer+Tenant ;
- cross-tenant FKs ;
- raw mutations runtime refusées ;
- ops rebuild idempotent ;
- migrations `0001→0016`, second migrate/status vides ;
- non-régression FID-28/FID-29/FID-30/FID-31/FID-32.

## Documentation et contrats

Mettre à jour uniquement si impact réel :

- `docs/02-scope.md` si une précision V1 est nécessaire ;
- `docs/04-domain.md` ;
- `docs/05-data.md` ;
- `docs/07-api.md` pour la politique additive ProgramVersion ;
- `docs/erd-loyalty.md` ;
- `packages/database/README.md` ;
- documentation worker/config ;
- ce handoff.

OpenAPI/client : changement additive uniquement, double génération identique, baseline FID-17 verte.

## Validation finale

Exécuter réellement :

- `pnpm install --frozen-lockfile` ;
- `pnpm check` ;
- `pnpm build` ;
- PostgreSQL 18 réel ;
- Redis 7 réel ;
- DB vierge migrations `0001→0016` ;
- second migrate `applied=[]`, `pending=[]` ;
- migration status `pending=[]` ;
- tests worker expiration ;
- tests de concurrence/RLS/reconstruction ;
- secret scan ;
- architecture boundaries ;
- OpenAPI compatibility ;
- double génération client ;
- probes API et worker ;
- CI GitHub.

Ne jamais annoncer des compteurs de tests non réellement observés.

## PR

PR vers `main`, jamais mergée automatiquement.

Corps obligatoire :

`Jira: FID-33`

`ADR: ADR-005, ADR-006`

Mentionner explicitement :

- ledger toujours source de vérité ;
- expiration at-least-once avec effet local idempotent ;
- aucune Reward/Redemption publique dans FID-33 ;
- placeholder OpenAPI v1 `expiresAfterDays` conservé pour compatibilité et `expirationPolicy` ajouté.

## État d'implémentation — 2026-09-18

- Branche et base vérifiées avant écriture :
  `feature/FID-33-fifo-expiration-reconciliation` à
  `b2bb8527d706e16013f257dc51836a9891dc4de2`, avec `origin/main` et merge-base à
  `60a2d7bd5ffb4b0c3b0252bece00302ab9071455`.
- Migration unique ajoutée : `0016_fid_33_fifo_expiration_reconciliation.sql`; aucune migration
  0001–0015 modifiée.
- Le posting FID-30 reste canonique. CREDIT crée un lot et absorbe la dette ; DEBIT ordinaire solde
  les expirations dues puis alloue intégralement FIFO ; adjustment alloue le disponible et conserve
  le reliquat de dette.
- Tables ajoutées : `point_lot`, `ledger_allocation`, `loyalty_hold`,
  `loyalty_hold_allocation`, avec FKs composites, RLS forcée, projections append-only et triggers
  différés de cohérence au commit.
- Ordre appliqué : compte → lots (`expires_at NULLS LAST`, `created_at`, `id`) →
  holds/allocations ; le chemin reversal conserve compte → Activity → lots.
- Expiration PostgreSQL-first par tranches `expiration:<lotId>:<cursor>`, avec DEBIT, allocation,
  idempotency record et `loyalty.expired` v1 atomiques. Le worker claim les comptes par
  `FOR UPDATE SKIP LOCKED` ; Redis ne décide jamais l'effet.
- Primitive hold interne rejouable/libérable/expirable, sans endpoint HTTP. La reconstruction est
  exposée uniquement par CLI ops et ne réécrit jamais le ledger.
- OpenAPI v1 : `expiresAfterDays` reste requis, toujours `null` et déprécié ; le champ optionnel
  additif `expirationPolicy` expose `NEVER` ou `AFTER_DAYS` (1..36500). Aucun `/v2` ajouté.

### Preuves locales observées

- Node `24.19.0`, pnpm `10.34.5`, PostgreSQL `18`, Redis `7-alpine`.
- `pnpm install --frozen-lockfile` : vert.
- Dernière revue teardown démarrée depuis le HEAD imposé
  `362be4bb70fcd4fb9fa4c3b9a1a7f5d57e0ead87`; base et merge-base inchangés à
  `60a2d7bd5ffb4b0c3b0252bece00302ab9071455`.
- Base PostgreSQL `18.6` vierge : migrations 0001→0016 appliquées ; second migrate
  `{"applied":[],"pending":[]}` ; status `{"applied":[],"pending":[]}`. Redis réel observé en
  version `7.4.11`.
- Backfill réel depuis une base arrêtée à 0015 : comptes +10, 0 et -4 reconstruits, aucun ledger
  modifié ; chaque ledger historique reçoit une opération FIFO dans l'ordre legacy
  `recorded_at,id`, avec séquences par compte continues, uniques et démarrant à 1. Le scénario
  +10/-6/RETURN -8 puis CREDIT +5 donne balance 1, debt 0, available 1 ; second rapprochement sans
  effet.
- Ordre post-0016 : `loyalty_fifo_operation` append-only attribue sous verrou compte une séquence
  commune aux CREDIT, DEBIT, adjustment, expiration, création de hold, `HOLD_RELEASE` et
  `HOLD_EXPIRE`. Les replays conservent la séquence existante et chaque transition terminale est
  unique par hold/type. Deux DEBITs et un couple CREDIT/DEBIT au même timestamp avec ordre UUID
  inverse sont rapprochés selon leur ordre de verrou ; hold puis DEBIT et DEBIT puis hold au même
  timestamp sont tous deux acceptés. Douze opérations concurrentes au même timestamp ont produit 24
  séquences compte (12 crédits de seed + 12 débits) uniques et continues, avec allocations dans
  l'ordre de séquence ; rapprochement vert.
- Transitions de hold au même timestamp : DEBIT avant release alloue le lot B protégé tardivement et
  séquence `HOLD_RELEASE` après le DEBIT ; release avant DEBIT libère A et séquence la transition
  avant le DEBIT. Nouvelle hold avant release de l'ancienne utilise B ; release avant nouvelle hold
  réutilise A. La course réelle release/DEBIT produit l'un de ces deux états selon le verrou compte,
  puis le rapprochement passe. Une échéance crée exactement un `HOLD_EXPIRE`; worker, position et
  rapprochement rejoués n'en créent aucun second.
- Adjustment sous hold ACTIVE : retour refusé avec `LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT`; transaction
  entièrement rollbackée (0 reversal, 0 DEBIT, 0 event, 0 idempotency record, balance et hold
  inchangés). Le même retour réussit après release ou à l'expiration exacte de la hold, alloue 10/10 et
  laisse balance/remaining à 0. La course hold/RETURN commit exactement un gagnant : hold gagnante →
  RETURN refusé ; RETURN gagnant → hold refusée faute de disponibilité ; aucun état fantôme et
  rapprochement vert. Un DEBIT ordinaire est aussi refusé physiquement si `balance + quantity < 0`.
- API adjustment sous hold ACTIVE : HTTP 409, code exact
  `LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT` et détail non sensible. Le test e2e observe après refus 0
  reversal, 0 event et 0 idempotency record pour la commande, sans DEBIT supplémentaire ; après
  release, la même requête et la même clé réussissent en 201.
- Position canonique : sous verrou compte, une lecture à la borne exacte d'une hold règle la seconde
  tranche sans worker et retourne balance 0, activeHolds 0, available 0, debt 0. Le scénario produit
  exactement deux DEBITs, deux allocations et deux events ; un worker ultérieur produit zéro tranche.
  Une position sur lot dû sans worker expire une seule fois ; les lectures concurrentes avec six
  workers retournent toutes le snapshot final ; `input_now=NULL` retourne `P3308`.
- Replay d'une hold à son échéance : même id, statut `EXPIRED`, une seule hold et une seule allocation ;
  aucune réactivation. Le helper domaine conserve `assertSpendable(balance, requestedQuantity)` et
  ajoute `assertSpendable(balance, activeHolds, requestedQuantity)` ; 10/7/4 est refusé et 10/7/3
  accepté.
- Rapprochement FIFO : replay attendu indépendant du ledger et des holds par ordre de séquence, lots
  `expires_at NULLS LAST, created_at, id`, puis comparaison exacte des paires, quantités et dates.
  Une hold protège une opération ledger de séquence N seulement si sa création `HOLD` précède N et
  qu'aucun `HOLD_RELEASE`/`HOLD_EXPIRE` ne précède N ; les timestamps valident uniquement le cycle de
  vie.
  Les projections complètes mais affectées au mauvais lot (échéance, tie-break `created_at`, tie-break
  UUID), l'échéance Activity corrompue et la hold non FIFO retournent toutes `P3309`; une projection
  correcte ne modifie ni ledger ni allocation sur deux passages. Le rapprochement règle aussi les
  expirations dues avant de retourner sa position.
- Concurrence 12 dépenses : 6 succès de 2 sur 12 disponibles, 6 refus stables, allocation 12,
  balance 0. Concurrence 12 holds : 6 succès de 2, 6 refus stables, réservation 12. Concurrence 12
  workers : somme des tranches 1, exactement 1 DEBIT, 1 allocation et 1 event.
- Course hold/expiration : allocation ledger + hold active toujours `<= 10`; retry du loser
  `SKIP LOCKED` sans double effet. Course RETURN/expiration/spend : trois opérations commitées,
  balance = somme ledger = 0, zéro lot suralloué, exactement une expiration/event.
- Contrat adjustment 409 : la liste machine-readable annonce désormais explicitement les cinq
  codes, dont `LOYALTY_FIFO_ACTIVE_HOLD_CONFLICT`. Le test de cohérence vérifie la liste exacte ; le
  checker de compatibilité n'accepte un code Problem additif que s'il est déclaré sur la réponse,
  enregistré globalement et autorisé pour le même statut HTTP.
- Teardown du test de backfill : `ownerPool`, `runtimePool` et `workerPool` sont fermés et attendus
  avant suppression ; le test attend jusqu'à 1 s la disparition des sessions PostgreSQL, ne force
  leur terminaison qu'en fallback borné, et ne tolère `57P01` que pendant cette terminaison. Toute
  autre erreur est agrégée et fait échouer le test ; l'absence finale de la base est vérifiée. Dix
  processus Vitest indépendants ont chacun exécuté 1/1 test sans erreur non gérée ni `57P01`, avec
  zéro base `fideleo_fid33_backfill_*` résiduelle après chaque passage.
- `pnpm check` : 69 fichiers, 468 tests verts ; secret scan, frontières d'architecture, lint,
  typecheck, contrats et format inclus.
- `pnpm build` : 12 tâches vertes.
- Compatibilité OpenAPI contre `origin/main` : verte. Deux générations client successives : SHA-256
  identique `65ac7ee5a821a621176d00cbc8299a82916195a7ea541299307f33b9afde6aa5`, diff 0 octet.
- Probes compilés : API live 200, ready 200, création tenant anonyme 401 ; worker démarré puis arrêté
  par SIGTERM avec exit 0.
- PR GitHub : `#19`, https://github.com/mahirattar/fideleo/pull/19, ouverte vers `main` et non
  mergée. Run CI `35331251012` vert dès la tentative 1 en 2 min 53 s sur le commit fonctionnel
  `9be002ac0dfe383aa538f5ff6c796ab0e8270cb9`, incluant métadonnées PR, secret scan,
  compatibilité OpenAPI, migrations, 468 tests, build et probes API/worker.
