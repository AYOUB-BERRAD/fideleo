# FID-31 — US-018 — Fiabilité des traitements asynchrones

## Source de vérité

- Jira : FID-31 — `US-018 - Fiabilité des traitements asynchrones`, parent FID-4.
- Le ticket Jira est succinct ; le cadrage fonctionnel canonique est `docs/backlog-ep-04.md` / US-018, complété par `docs/03-architecture.md`, `docs/05-data.md`, FID-17 et FID-30.
- Dépendances bloquantes vérifiées : FID-17 / US-004 Done ; FID-30 / US-017 Done.
- Base Git obligatoire : `main@0e5ba93bc03898a4c2475f1cc69c7738edfc07ae`.
- Branche : `feature/FID-31-async-reliability`.

## Objectif

Livrer l’infrastructure V1 qui rend les commandes et traitements asynchrones robustes aux retries et aux crashes : idempotence de commande durable, outbox transactionnelle PostgreSQL, dispatcher avec lease/reprise, déduplication transactionnelle des consommateurs et intégration BullMQ comme transport reconstruisible.

FID-31 livre l’infrastructure technique. Il ne crée aucune Activity et ne calcule aucun gain métier : FID-29 / US-016 utilisera ensuite ces primitives avec le ledger FID-30.

Aucune garantie réseau `exactly once` n’est revendiquée. La correction métier vient des contraintes PostgreSQL, des clés d’idempotence, des receipts consommateurs et des transactions locales.

## Critères US-018

- Commande et outbox écrites atomiquement.
- Receipts consommateurs écrits dans la même transaction que leur effet métier.
- Dispatcher avec lease et reprise après crash.
- Crash après commit avant enqueue : événement repris.
- Double livraison : aucun effet métier supplémentaire.
- Même clé d’idempotence avec corps différent : conflit stable 409 au niveau futur HTTP/application.

## Architecture déjà acceptée

Respecter `docs/03-architecture.md` :

1. une commande authentifiée valide l’idempotence puis écrit métier + ledger éventuel + outbox dans une transaction PostgreSQL ;
2. la réponse ne devient succès qu’après commit ;
3. un dispatcher durable réclame les événements avec lease, enqueue un job BullMQ portant `event_id`, puis marque la livraison ;
4. un crash entre enqueue et marquage peut produire un doublon ;
5. chaque consommateur déduplique `(consumer_name,event_id)` dans la même transaction que son effet ;
6. Redis/BullMQ n’est jamais la source de vérité métier ; une perte Redis doit être reconstruisible depuis PostgreSQL/outbox.

Réutiliser les enveloppes événement versionnées de FID-17. Ne créer pas un second format d’événement incompatible.

## Migration

Créer uniquement :

`0013_fid_31_async_reliability.sql`

Ne modifier aucune migration `0001→0012`, maintenant mergée.

## Tables minimales attendues

### idempotency_record

Table tenant-scoped pour commandes Business V1.

Minimum recommandé :

- `id uuid` ;
- `tenant_id uuid` ;
- `command_name text` ;
- `idempotency_key text` ;
- `request_hash text` ou `bytea` ;
- état borné permettant de distinguer traitement/completed si réellement nécessaire ;
- `result_ref` ou réponse sérialisée bornée si nécessaire au replay ;
- timestamps utiles ;
- éventuelle expiration uniquement pour housekeeping, sans affaiblir l’unicité pendant la fenêtre contractuelle.

Unicité obligatoire au minimum :

`UNIQUE(tenant_id, command_name, idempotency_key)`.

La même clé + même hash doit rejouer le résultat déterministement sans nouvel effet. Même clé + hash différent doit échouer avec une erreur stable traduisible en HTTP 409.

Ne stocker aucune PII arbitraire dans cette table. Ne persister pas le body brut si le hash et une référence de résultat suffisent.

### outbox_event

Minimum :

- `id uuid` = event_id ;
- `tenant_id uuid` pour le scope FID-31 V1 ;
- `event_type` ;
- `event_version` ;
- `aggregate_type` ;
- `aggregate_id` ;
- `aggregate_version` ;
- `occurred_at` ;
- `payload jsonb` validé par le contrat versionné ;
- `created_at`.

Préserver l’unicité logique FID-17 / modèle préparatoire : un même événement métier ne doit pas être écrit plusieurs fois. Une clé du type `(aggregate_type,aggregate_id,aggregate_version,event_type)` est acceptable si cohérente avec les contrats existants.

Le payload outbox doit être minimal et sans PII par défaut.

### outbox_delivery

Représente le travail durable de livraison d’un événement vers un consumer/queue.

Minimum recommandé :

- `id uuid` ;
- `event_id` ;
- `consumer_name` ou destination bornée ;
- `status` borné (`PENDING`, `LEASED`, `ENQUEUED` ou équivalent) ;
- `attempt_count` ;
- `available_at` / due date ;
- `lease_owner nullable` ;
- `lease_expires_at nullable` ;
- `enqueued_at nullable` ;
- dernier code d’erreur technique borné si utile, jamais stack/PII brute.

Unicité : `(event_id, consumer_name)`.

### consumer_receipt

Minimum :

- `event_id` ;
- `consumer_name` ;
- `processed_at` ;
- éventuelle référence de résultat non-PII.

Unicité obligatoire : `(event_id, consumer_name)`.

Le receipt et l’effet métier doivent être commités dans la même transaction PostgreSQL.

## RLS et privilèges

Les tables tenant-owned doivent suivre les invariants FID-22 :

- `ENABLE ROW LEVEL SECURITY` ;
- `FORCE ROW LEVEL SECURITY` ;
- runtime `NOSUPERUSER` / `NOBYPASSRLS` ;
- FK composites tenant-safe lorsque pertinent ;
- contexte Business : `fideleo_current_customer_id() IS NULL` + tenant transactionnel attendu.

Les primitives worker/dispatcher nécessitant une vue multi-tenant ne doivent PAS obtenir `BYPASSRLS` silencieusement. Prévoir un rôle/process ops/worker explicitement borné ou des fonctions `SECURITY DEFINER` étroites qui ne retournent que les lignes réclamées, avec `search_path=pg_catalog`, aucun EXECUTE PUBLIC et validations strictes.

Ne donne jamais au runtime applicatif un UPDATE arbitraire permettant de voler/terminer n’importe quelle delivery cross-tenant.

## Idempotence de commande

Créer un port/application helper clair, par exemple `executeIdempotentCommand`, qui permet au futur FID-29 de faire dans UNE transaction :

1. vérifier/insérer la clé d’idempotence ;
2. détecter même clé / hash différent ;
3. exécuter l’effet métier ;
4. écrire l’outbox correspondante ;
5. enregistrer le résultat rejouable ;
6. commit.

Un crash avant commit ne doit rien laisser de partiel.

Un crash après commit doit permettre au retry de récupérer le résultat déjà persisté sans rejouer l’effet métier.

Le hash doit être calculé sur une représentation canonique/normalisée du DTO validé, pas sur un JSON brut dont l’ordre de propriétés ferait varier le digest.

Ne crée pas encore d’endpoint FID-29. Le comportement 409 peut être formalisé au niveau error/application contract et testé sans exposer une fausse commande métier.

## Outbox transactionnelle

Fournir une primitive permettant d’insérer `outbox_event` et ses deliveries dans la même transaction que l’effet métier appelant.

Ne pas faire :

- commit métier ;
- puis INSERT outbox dans une seconde transaction.

Le test critique doit provoquer un rollback après écriture métier/outbox préparée et vérifier que ni effet ni événement ne survivent.

Un second test doit committer effet + outbox puis simuler l’absence d’enqueue ; le dispatcher doit reprendre l’événement depuis PostgreSQL.

## Dispatcher / lease

Implémenter un dispatcher dans `apps/worker` ou packages partagés adaptés.

Le claim doit être concurrent-safe, typiquement via `FOR UPDATE SKIP LOCKED` et une lease expirante.

Invariants :

- plusieurs dispatchers concurrents ne traitent pas la même delivery active en parallèle ;
- une lease expirée redevient réclamable ;
- `attempt_count` augmente de manière cohérente ;
- après enqueue réussi, la delivery est marquée ;
- si le process crash après claim avant enqueue, la lease expire et la delivery repart ;
- si le process crash après enqueue avant mark, une seconde livraison est acceptable car le consommateur doit dédupliquer.

Ne crée pas de boucle agressive sans backoff. Prévoir `available_at`/retry borné ou politique simple documentée.

## BullMQ

BullMQ est un transport, pas la vérité.

Le job doit porter au minimum :

- `eventId` ;
- `consumerName` ;

et éventuellement `tenantId` opaque si nécessaire, mais le consumer doit relire l’événement durable depuis PostgreSQL plutôt que faire confiance à un payload Redis comme source de vérité.

Utiliser un `jobId` stable dérivé de event/consumer si cela simplifie les doublons, mais ne pas considérer BullMQ comme le mécanisme d’idempotence métier principal.

Une perte Redis/queue doit être récupérable en rescannant les deliveries PostgreSQL non finalisées.

## Consumer receipt transactionnel

Créer une primitive `consumeEventOnce` ou équivalent :

1. ouvrir une transaction tenant-scoped ;
2. relire et valider l’outbox event ;
3. tenter d’insérer le receipt `(event_id,consumer_name)` ;
4. si receipt déjà présent : retourner `alreadyProcessed` sans effet ;
5. sinon exécuter l’effet métier avec le MÊME client/transaction PostgreSQL ;
6. commit receipt + effet ensemble.

Test réel obligatoire avec un effet non trivial. Pour éviter d’inventer Activity/FID-29, le test peut utiliser le socle FID-30 comme effet : poster une ledger entry de test depuis le callback transactionnel, puis livrer le même event 12 fois et prouver une seule écriture/variation de balance.

Ne créer aucun consumer métier de production fictif uniquement pour le test.

## Crash/recovery tests obligatoires

### A. Commit puis crash avant enqueue

- transaction métier simulée commitée avec outbox/delivery ;
- aucun job n’est enqueued ;
- dispatcher démarre ensuite ;
- delivery réclamée et job envoyé ;
- aucun événement perdu.

### B. Crash après claim avant enqueue

- claim d’une delivery ;
- aucun mark/enqueue ;
- laisser expirer ou avancer l’horloge de lease ;
- autre dispatcher la réclame ;
- un seul état durable final correct.

### C. Crash après enqueue avant mark

- enqueue réussi ;
- ne pas marquer la delivery ;
- nouvelle réclamation/enqueue possible ;
- consumer reçoit deux fois ;
- receipt garantit un seul effet métier.

### D. Double livraison massive

12 livraisons simultanées du même `(event_id,consumer_name)` :

- exactement 1 receipt ;
- exactement 1 effet métier ;
- 11 retours `alreadyProcessed` ou équivalent déterministe ;
- aucun deadlock non géré ;
- tenant B inchangé.

### E. Même idempotency key, body différent

- première commande réussie ;
- retry même clé + même body : même résultat, aucun nouvel effet/outbox ;
- retry même clé + body différent : erreur stable `IDEMPOTENCY_KEY_REUSED` ou équivalent ;
- futur mapping HTTP : 409 ;
- résultat original reste intact.

## Sécurité / PII

Ne stocker aucun access token, bearer, email, provider subject, payload HTTP brut ou stack technique sensible dans idempotency/outbox/delivery/receipt.

Les logs worker peuvent contenir : event_id, consumer_name, tenant_id opaque, attempt, lease id, statut ; jamais des PII du payload.

Les erreurs persistées doivent être des codes bornés / catégories, pas `error.stack` ou réponse fournisseur brute.

## Contrats FID-17

Réutiliser `domainEventMetadataSchema` et les schémas d’événements versionnés existants.

Si de nouveaux schémas techniques sont nécessaires :

- les versionner ;
- garder les bigint lossless sous forme décimale string dans JSON ;
- ajouter tests de payload invalide ;
- ne pas introduire une rupture non versionnée.

FID-31 n’a normalement pas besoin de modifier OpenAPI HTTP car aucune nouvelle route métier publique n’est requise.

## Hors périmètre

Ne pas implémenter :

- FID-29 Activity / calcul des gains ;
- endpoint d’enregistrement de visite/POS ;
- expiration/FIFO/retours/dette/allocations ADR-006 ;
- campagnes ou automations métier ;
- intégration POS réelle ;
- webhook externe spécifique ;
- Kafka/Kubernetes/Temporal ;
- microservice séparé ;
- politique métier de DLQ nécessitant une UI d’exploitation non spécifiée.

Une mécanique minimale de statut FAILED/retry exhausted peut exister si nécessaire, mais ne pas inventer un produit d’exploitation complet.

## Tests RLS / concurrence

Tester PostgreSQL réel :

- Tenant A/B ;
- aucun contexte ;
- Customer+Tenant ;
- cross-tenant event/delivery/receipt refusés ;
- worker claim ne fuit pas le payload d’un autre tenant à un caller tenant-scoped ;
- pool `max=1` + rollback ne fuit aucun contexte ;
- 12 dispatcher claims concurrents ;
- lease expiration ;
- 12 consumer deliveries concurrentes ;
- duplicate idempotency request concurrent.

## Migration / runtime privileges

Le rôle `fideleo_app` ne doit pas posséder des droits CRUD bruts permettant de contourner les primitives :

- pas de mutation arbitraire `idempotency_record` ;
- pas d’INSERT outbox séparé utilisable sans transaction métier si cela casse les invariants ;
- pas d’UPDATE direct de lease/delivery cross-tenant ;
- pas d’INSERT receipt séparé pouvant marquer un event traité sans effet.

Préférer des repositories avec transaction client explicite et/ou des fonctions SQL étroites selon les frontières existantes. Toute fonction `SECURITY DEFINER` doit verrouiller le `search_path`, révoquer PUBLIC et revalider le scope.

## Validation finale

Exécuter réellement :

- `pnpm install --frozen-lockfile` ;
- `pnpm check` ;
- `pnpm build` ;
- tests PostgreSQL réels ;
- migrations 0001→0013 sur PostgreSQL 18 vierge ;
- second migrate ;
- migration status `pending=[]` ;
- Redis 7 réel ;
- tests BullMQ/dispatcher pertinents ;
- secret scan ;
- architecture boundaries ;
- contrats événement FID-17 ;
- probes compilées ;
- CI GitHub PostgreSQL 18 + Redis 7.

Ne donner aucun nombre de tests inventé.

## Documentation

Mettre à jour seulement ce qui change réellement :

- `docs/03-architecture.md` ;
- `docs/05-data.md` ;
- éventuellement un ERD/platform doc si réellement présent ;
- `packages/database/README.md` ;
- documentation worker si ajoutée ;
- ce handoff `docs/codex/tasks/FID-31.md`.

Ne modifie pas OpenAPI si aucune surface HTTP ne change.

## PR

Quand tout est vert :

- mettre à jour ce handoff avec l’état durable réel ;
- commit/push sur la branche existante ;
- ouvrir une PR vers `main` ;
- ne pas merger.

Corps PR obligatoire :

`Jira: FID-31`

`ADR: ADR-005`

Mentionner que FID-31 implémente la fiabilité asynchrone PostgreSQL + BullMQ sans garantie network exactly-once et sans Activity/FID-29.

Le handoff final doit donner :

- migration 0013 ;
- tables exactes ;
- schéma idempotency ;
- outbox/delivery ;
- lease dispatcher ;
- BullMQ adapter ;
- receipt consumer ;
- garanties transactionnelles ;
- crashes simulés ;
- concurrence 12x ;
- RLS/privilèges ;
- tests exacts ;
- migrations ;
- CI ;
- SHA ;
- PR ;
- risques/reprises restantes.

Aucun merge sans revue indépendante puis instruction explicite `GO merge FID-31`.

## État durable livré

- Migration unique `0013_fid_31_async_reliability.sql`. `idempotency_record` contient `id`, scope
  tenant/commande/clé, SHA-256 canonique, état `PROCESSING|COMPLETED`, token de réservation,
  résultat JSONB borné et dates. `outbox_event` contient l'enveloppe FID-17 complète et une FK vers
  la commande. `outbox_delivery` contient destination, état
  `PENDING|LEASED|ENQUEUED|COMPLETED`, attempt/due/lease/enqueue/completion et code d'erreur borné.
  `consumer_receipt` contient `(event_id,consumer_name)`, tenant, token et dates de traitement.
- `PostgresAsyncCommandExecutor` exécute réservation, callback métier via le même `PoolClient`,
  outbox/deliveries et résultat rejouable dans une transaction. Le hash trie récursivement les clés
  d'un DTO JSON validé; valeurs non JSON, objets non simples et cycles sont refusés. Même hash rejoue
  le résultat; un autre hash lève `IDEMPOTENCY_KEY_REUSED` sans modifier l'original.
- Le rôle `fideleo_worker` séparé est `NOSUPERUSER NOBYPASSRLS`, sans droit table brut. Les fonctions
  worker `SECURITY DEFINER`, `search_path=pg_catalog`, sans EXECUTE `PUBLIC`, fournissent claim
  `FOR UPDATE SKIP LOCKED`, mark et retry. Une lease expirée ou une delivery `ENQUEUED` sans receipt
  après son délai de visibilité redevient éligible.
- L'adaptateur BullMQ envoie seulement `{eventId,consumerName}`. Le job id inclut delivery+attempt,
  donc un retry peut produire un doublon transport. `consumeEventOnce` relit et valide l'enveloppe,
  réserve le receipt, pose le tenant, exécute l'effet et finalise receipt/delivery dans une transaction.
- Le correctif de revue sépare strictement l'enqueue BullMQ du mark PostgreSQL. Seul un échec
  d'enqueue tente `QUEUE_UNAVAILABLE`; une perte de lease pendant ce retry laisse la delivery
  récupérable. Après enqueue réussi, une perte de lease au mark est un état ambigu at-least-once
  attendu et non fatal, sans retry mensonger. Toute autre erreur PostgreSQL du mark remonte.
- Les tests PostgreSQL couvrent rollback commande+effet+outbox, commit/replay/mismatch, 12 commandes
  identiques, 12 corps concurrents, 12 claims concurrents, lease expirée, crash commit-avant-enqueue,
  claim-avant-enqueue, enqueue-avant-mark, Redis indisponible/reprise, 12 consommations concurrentes
  avec un posting FID-30 réel, rollback consumer, RLS A/B/no-context/Customer+Tenant/pool max=1 et
  privilèges adversariaux. Les tests Redis 7/BullMQ réels vérifient payload minimal et doublon par
  tentative; aucun consumer métier de production n'est ajouté.
- Validation locale Node 24.19.0, pnpm 10.34.5, PostgreSQL 18 et Redis 7 : base vierge 0001→0013,
  second migrate et status `pending=[]`; `pnpm install --frozen-lockfile`, `pnpm check` (59 fichiers,
  342 tests), `pnpm build` (12 tâches), probes compilées API live=200/ready=200/sans bearer=401 et
  worker démarré puis arrêté par SIGTERM. Les tests de revue couvrent consumer rapide avant mark,
  lease expirée après enqueue, Redis réellement inaccessible et lease perdue avant retry. OpenAPI,
  client généré et migration `0013` sont inchangés.
- FID-29/Activity, calcul de gain, POS, expiration/FIFO, retours/dette, rewards et purge restent hors
  scope. Garantie : transport at-least-once et effet local exactly-once via PostgreSQL; aucune
  garantie network exactly-once.
- Implémentation initiale validée au SHA `16257e6fcf2c368ca09d428e5cc39b4cdf7835ef`. PR GitHub `#15`
  ouverte vers `main`, non mergée : <https://github.com/mahirattar/fideleo/pull/15>. Le run CI
  `35115681832` (`Fideleo quality gate`, PostgreSQL 18 + Redis 7) est terminé avec succès sur ce SHA.
