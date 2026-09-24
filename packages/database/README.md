# Database

Le modèle logique reste dans `docs/data-model.json` et l’ERD. Aucune migration métier n’est
présente ou simulée en L0.

Les fichiers SQL sont ordonnés dans `migrations/` avec le format `NNNN_description.sql`. Le runner
vérifie leur checksum, sérialise les exécutions avec un advisory lock et enregistre les versions dans
la table technique globale `fideleo_schema_migrations`.

```bash
pnpm --filter @fideleo/database migrate:status
pnpm --filter @fideleo/database migrate
```

Ces commandes utilisent `DATABASE_MIGRATION_URL`, jamais le rôle runtime. Le rôle de migration
possède les futurs objets ; `fideleo_app` ne doit être ni owner, superuser, ni `BYPASSRLS`. Les
migrations métier devront ajouter explicitement grants, RLS, contraintes composites, rollback et
tests PostgreSQL avant le branchement d’un endpoint métier.

## FID-19 — tenant onboarding

`0002_fid_19_tenant_onboarding.sql` crée uniquement `tenant` et `audit_event`. L'unicité du slug et
le schéma JSONB de marque sont contraints par PostgreSQL. Le rôle runtime peut créer/lire les deux
ressources et ne peut modifier que le statut et les horodatages de suspension du tenant ; il ne peut
ni modifier, ni supprimer, ni tronquer l'audit.

Les migrations appliquées sont immuables et il n'existe pas de commande `down`. Avant application,
le rollback consiste à ne pas déployer la version. Après application, toute correction ou retrait
doit être une nouvelle migration forward-only qui préserve d'abord les tenants et audits existants ;
les tables ne doivent pas être supprimées automatiquement.

## FID-20 — store management

`0003_fid_20_store_management.sql` ajoute la table `store`, la contrainte unique
`(tenant_id, code)`, les contraintes d'état, de marque et d'horaires, puis étend les valeurs autorisées
de l'audit pour les mutations magasin. La fonction immuable `fideleo_store_hours_valid` protège la
structure des sept jours, le format des heures et l'absence de chevauchement en complément des
validations domaine/API. Le rôle runtime ne peut ni supprimer un magasin, ni modifier son code ou
son tenant, ni altérer l'historique d'audit.

La migration ne met pas en place de RLS : celle-ci appartient explicitement à FID-22 et dépend de
l'acceptation de l'ADR correspondant. Avant application, le rollback reste l'absence de déploiement ;
après application, toute correction doit prendre la forme d'une nouvelle migration forward-only.

## FID-21 — Staff et autorisations

`0004_fid_21_staff_access.sql` ajoute les identités Staff globales, les memberships tenant et les
scopes magasins explicites. Les FK composites empêchent de rattacher un scope à un membership ou un
magasin d'un autre tenant. PostgreSQL contraint les cinq rôles, les états de révocation et les formes
de scope : Owner est tenant-wide ; Cashier et Analyst exigent des magasins explicites.

WorkOS ne remplace pas ces tables comme source d'autorisation métier. Le rôle runtime peut les lire et
effectuer les mutations métier prévues, mais ne peut supprimer une identité ou un membership. La
migration ne crée ni contexte tenant ni politique RLS, réservés à FID-22. Le rollback reste
forward-only après application.

## FID-22 — Isolation tenant

`0005_fid_22_tenant_isolation.sql` active et force la RLS sur `tenant`, `audit_event`, `store`,
`staff_membership` et `staff_store_scope`. Les politiques comparent la frontière de chaque ligne à
`fideleo_current_tenant_id()` ; une valeur absente ou invalide produit `NULL` et ne rend donc aucune
ligne tenant-owned accessible. `staff_user` reste volontairement globale.

`withTenantTransaction` est l'unique frontière runtime pour les accès tenant-owned. Elle ouvre la
transaction, pose `app.tenant_id` avec `set_config(..., true)`, puis commit ou rollback avant de
restituer la connexion au pool. Tout futur endpoint, job, export ou traitement asynchrone qui accède
à des données tenant-owned doit passer explicitement son tenant à cette frontière ; un `pool.query`
direct n'est adapté qu'aux tables réellement globales ou aux sondes techniques.

La migration ajoute aussi des FK composites aux cibles polymorphes de `audit_event`, afin qu'un audit
de magasin ne puisse jamais référencer un magasin d'un autre tenant. Elle réaffirme que
`fideleo_app` est `NOSUPERUSER NOBYPASSRLS`. Comme les migrations précédentes, son rollback est
forward-only après application.

## FID-26 — QR Customer

`0009_fid_26_customer_qr.sql` ajoute `customer_qr_token`, globale et inaccessible directement au
rôle runtime, ainsi que `qr_operation_context`, tenant-owned avec RLS activée et forcée. Le token brut
n'est jamais persisté : la table conserve un SHA-256 de 32 octets, les dates d'émission/expiration et
les jalons exclusifs de révocation ou consommation. Les fonctions SQL SECURITY DEFINER d'émission,
révocation et consommation sont les seuls accès runtime à cette table globale.

Le contexte de résolution référence par FK composites le tenant/store, la StaffMembership et la
Membership éventuelle. Le rôle runtime peut seulement le lire et l'insérer sous contexte tenant ;
UPDATE, DELETE et TRUNCATE sont révoqués. La consommation conditionnelle du token et l'insertion du
contexte partagent la transaction du repository, de sorte qu'un échec d'insertion restaure le token
et que des scans concurrents ne produisent qu'un contexte.

## FID-27 — export et effacement Customer

`0010_fid_27_customer_data_rights.sql` ajoute deux tables globales sans PII :
`customer_export_grant` (grant temporaire de dix minutes, sans snapshot) et
`customer_erasure_journal` (événements immuables `REQUESTED`/`APPLIED`). Le rôle runtime ne possède
aucun accès table direct; les fonctions SECURITY DEFINER vérifient `app.customer_id`, verrouillent le
Customer et bornent création, téléchargement, fermeture et effacement. UPDATE, DELETE et TRUNCATE du
journal ne sont pas accessibles au runtime.

Le journal externe minimal s'exporte vers stdout et se rejoue depuis stdin avec le rôle de migration :

```bash
pnpm --silent --filter @fideleo/database erasure-journal:export > erasures.jsonl
pnpm --silent --filter @fideleo/database erasure-journal:replay < erasures.jsonl
pnpm --silent --filter @fideleo/api erasure-journal:resume
```

Chaque ligne contient exactement `schemaVersion`, `customerId` et `erasedAt`. En exploitation, ce
fichier doit être stocké/répliqué séparément de la sauvegarde restaurable et rejoué après restore.
Ces commandes n'implémentent ni stockage externe ni orchestration de backup.

La commande `erasure-journal:resume` utilise `DATABASE_MIGRATION_URL` et les credentials WorkOS
Customer. Elle détecte `REQUESTED` sans `APPLIED`, verrouille chaque Customer et conserve
provider/subject uniquement en mémoire le temps du retry WorkOS. Un 404 provider est un succès;
une panne conserve `REQUESTED` et la PII PostgreSQL pour la tentative suivante. Aucun endpoint HTTP
n'expose cette opération.

## FID-28 — programmes versionnés

`0011_fid_28_versioned_programs.sql` ajoute `loyalty_program`, `program_version` et `earning_rule`,
toutes tenant-owned avec RLS activée et forcée. Les policies exigent un contexte Business
(`app.customer_id` absent) et le `app.tenant_id` transactionnel. Les uniques partielles garantissent
un programme ACTIVE par tenant et une version PUBLISHED par programme; les FKs composites refusent
les rattachements cross-tenant.

Les triggers rendent les snapshots PUBLISHED/RETIRED et leurs règles immutables et empêchent aussi
de rendre le mode d'un DRAFT incompatible avec ses règles existantes. Le runtime ne peut ni écrire
directement les colonnes de lifecycle, ni supprimer une version historique, ni tronquer les tables.
La publication passe exclusivement par `fideleo_publish_program_version`, une fonction
`SECURITY DEFINER` sans droit `PUBLIC` qui vérifie le contexte Business/tenant, verrouille le
programme et la cible, contrôle la précondition et les règles, puis retire/publie atomiquement.

`expires_after_days` est physiquement présent pour le modèle mais une contrainte impose
`expires_after_days IS NULL` et le runtime ne possède aucun droit UPDATE sur cette colonne : aucune
règle ADR-006 proposée n'est implémentée par FID-28. Comme `0011` n'est pas encore mergée, toute base
locale ayant appliqué une version antérieure de cette migration doit être recréée après un changement
de checksum. Le rollback après application reste forward-only; aucune migration 0001→0010 n'est
modifiée.

## FID-30 — comptes et ledger

`0012_fid_30_loyalty_ledger.sql` ajoute `loyalty_account` et `ledger_entry`, tenant-owned avec RLS
activée et forcée. Les FKs composites lient le compte à Membership et LoyaltyProgram dans le même
tenant. Les quantités, le solde projeté et la version utilisent `bigint`; l'adaptateur PostgreSQL les
convertit explicitement depuis les chaînes `pg` vers le type TypeScript `bigint`.

`fideleo_app` possède seulement `SELECT` sur ces tables. La création/récupération d'un compte passe
par `fideleo_ensure_loyalty_account`; le posting passe par `fideleo_post_loyalty_entry`, qui vérifie
le contexte Business, verrouille le compte, traite la `source_key` locale puis insère le ledger et
met à jour balance/version atomiquement. Ces fonctions `SECURITY DEFINER` verrouillent leur
`search_path` et ne sont pas exécutables par `PUBLIC`. Aucun endpoint HTTP ne les expose.

Le runtime ne peut ni INSERT/UPDATE/DELETE/TRUNCATE directement le ledger, ni modifier directement
le solde. `fideleo_rebuild_loyalty_account` est réservé au rôle propriétaire/migration pour remettre
la projection à la somme exacte du ledger; il ne modifie aucune écriture et n'incrémente pas la
version de posting. Après application, tout rollback reste forward-only. FID-30 n'implémentait
encore aucun lot FIFO, retour, dette, expiration ou allocation.

## FID-31 — idempotence, outbox et receipts

`0013_fid_31_async_reliability.sql` ajoute `idempotency_record`, `outbox_event`,
`outbox_delivery` et `consumer_receipt`. `PostgresAsyncCommandExecutor` réserve la clé, expose le
même `PoolClient` au callback métier, écrit les événements/deliveries et finalise le résultat avant
un unique commit. Un replay de même hash retourne le résultat stocké; un autre hash lève
`IDEMPOTENCY_KEY_REUSED`. Le hash SHA-256 porte sur le DTO validé rendu en JSON canonique (clés
objet triées récursivement), jamais sur le body HTTP brut.

Le rôle worker distinct utilise seulement les fonctions bornées de claim `FOR UPDATE SKIP LOCKED`,
mark/retry et consommation. Il n'a aucun accès table direct. `consumeEventOnce` verrouille la
delivery, réserve le receipt, pose le contexte tenant transactionnel, exécute le callback avec le
même client, puis finalise receipt et delivery avant commit. Un rollback du callback retire aussi
le receipt. Les envelopes sont relues et validées par les contrats FID-17.

Une delivery enqueued n'est finale qu'après receipt. Son délai de visibilité permet la reprise si
Redis perd le job; le doublon éventuel est absorbé par le receipt. Il s'agit d'un transport
at-least-once avec effet local exactly-once, pas d'une garantie network exactly-once. Aucun endpoint
HTTP ni mécanisme de purge n'est ajouté.

## FID-29 — Activity et gains

`0014_fid_29_activity_earnings.sql` ajoute `activity` avec FKs composites tenant-safe, unicité
`(tenant_id,source,source_ref)` et RLS Business activée/forcée. `fideleo_app` ne peut que lire la
table; l'insertion ACCEPTED passe par `fideleo_insert_accepted_activity`. Les triggers différés
refusent au commit une Activity sans CREDIT `activity:<id>` ou sans outbox `activity.accepted`, ainsi
qu'un crédit Activity sans ligne source correspondante.

`PostgresActivityCommandGateway` utilise `PostgresAsyncCommandExecutor` et son unique `PoolClient`.
Il prend un advisory lock transactionnel sur l'identité source, relit ou insère l'Activity, appelle
`PostgresLoyaltyLedgerTransaction` client-scoped, puis écrit l'event sans delivery tant qu'aucun
consumer réel n'est défini. `fideleo_complete_idempotent_replay` rattache une nouvelle clé au
résultat d'une même source déjà commitée sans dupliquer l'outbox. Aucun retour, dette, expiration,
lot ou allocation ADR-006 n'est ajouté.

## FID-32 — retours, corrections et dette

`0015_fid_32_returns_corrections_debt.sql` ajoute `activity_reversal`, append-only et tenant-owned.
La primitive `fideleo_insert_activity_reversal` verrouille compte puis Activity, exige une Activity
`ACCEPTED`, borne la somme des quantités positives au gain initial et conserve motif/acteur. Le
gateway client-scoped réutilise ensuite `PostgresLoyaltyLedgerTransaction` pour poster exactement un
`DEBIT` `adjustment:<reversalId>`, puis écrit `loyalty.adjusted` dans l’outbox de la même commande
FID-31.

Des triggers différés rendent reversal, débit et événement indissociables au commit. Le runtime a
seulement SELECT sur `activity_reversal` et EXECUTE sur la fonction étroite; RLS est activée/forcée,
et toute mutation/suppression/troncature brute est refusée. `balance` reste la vérité; `available`
et `debt` sont dérivés sans table supplémentaire. FIFO, lots, allocations, holds et expiration
restent FID-33.

## FID-33 — FIFO, holds, expiration et reconstruction

`0016_fid_33_fifo_expiration_reconciliation.sql` crée `point_lot`, `ledger_allocation`,
`loyalty_hold` et `loyalty_hold_allocation`, toutes tenant-owned sous RLS activée/forcée. Les lots et
allocations sont append-only ; les holds ne changent d'état que par les fonctions étroites. Le
runtime ne peut effectuer aucun INSERT/UPDATE/DELETE/TRUNCATE brut sur ces tables.

`fideleo_post_loyalty_entry` reste l'unique primitive de posting. Sous verrou compte, elle crée un
lot par CREDIT, absorbe les reliquats de dette, solde les expirations exigibles avant un DEBIT et
alloue FIFO selon `expires_at NULLS LAST, created_at, id`. Une hold utilise le même ordre compte →
lots → holds/allocations. La date d'un CREDIT Activity est calculée depuis la ProgramVersion figée :
`occurred_at + expires_after_days * interval '1 day'`.

Le worker appelle uniquement `fideleo_process_loyalty_expirations(now,batch)`, fonction
`SECURITY DEFINER` sans EXECUTE PUBLIC. Elle claim les comptes par `FOR UPDATE SKIP LOCKED` et écrit
chaque tranche sous clé `expiration:<lotId>:<cursor>` avec ledger, allocation, idempotency record et
outbox `loyalty.expired` atomiques. PostgreSQL décide de l'effet ; Redis ne sert qu'au transport
at-least-once de l'outbox.

Le backfill transactionnel crée les lots non expirants et rejoue les DEBITs FIFO sans modifier le
ledger. La commande `pnpm --filter @fideleo/database loyalty:reconcile -- <tenantId> <accountId>`
appelle la primitive ops-only de rapprochement ; elle est refusée à `fideleo_app` et
`fideleo_worker`.

## FID-34 — catalogue versionné et stock magasin

`0017_fid_34_reward_catalog_stock.sql` crée `reward`, `reward_version` et
`reward_store_stock`. Le stock est stable par récompense/magasin, donc indépendant d'une
publication de version. `fideleo_app` ne possède que `SELECT`; les mutations passent par les
fonctions `fideleo_*reward*` à contexte tenant vérifié, `search_path=pg_catalog`, audit et outbox
dans la transaction idempotente applicative. Les trois tables ont RLS activée et forcée.

Une fixture simulant une réservation FID-36 modifie `reserved_quantity` uniquement avec le rôle
owner de test. Aucun rôle runtime ni endpoint FID-34 ne peut modifier ce compteur ; la future
primitive FID-36 devra l'écrire sous verrou et préserver `reserved_quantity <= remaining_quantity`.

## FID-35 — grants de récompense

`0018_fid_35_reward_grants.sql` ajoute `reward_grant`, immutable et unique par
tenant/Membership/source. `fideleo_app` ne possède aucun accès table brut. L'adaptateur interne
utilise l'idempotence FID-31 puis une clé advisory transactionnelle de source; la première livraison
écrit grant, audit et `reward.granted` v1, et les livraisons suivantes relisent le résultat durable.

La lecture Customer appelle une fonction étroite tenant-safe qui projette seulement les versions
liées à ses grants, y compris RETIRED. `fideleo_assert_reward_grant_usable` fournit à FID-36 une
garde temporelle et de scope sans réserver d'unités ou de stock. Aucun producteur automatique,
consumer, redemption ou chemin de mutation du stock n'est ajouté.

## FID-36 — réservations atomiques

`0019_fid_36_atomic_redemptions.sql` ajoute `redemption` avec RLS forcée et mutations runtime
uniquement via fonctions SECURITY DEFINER étroites. La réservation utilise la transaction courante :
compte et lots/hold FIFO, stock magasin, redemption, audit et outbox. Le coût zéro omet la hold sans
omettre le contrôle de dette. L'expiration d'une hold liée coordonne la transition de redemption et
le décrément de stock; `fideleo_release_loyalty_hold` refuse une libération indépendante.

Le rôle worker n'obtient que `fideleo_process_redemption_expirations(integer)`. Le claim est borné,
verrouille les comptes avec `FOR UPDATE SKIP LOCKED` et reste rejouable. Les tables ne sont jamais
mutables directement par `fideleo_app` ou `fideleo_worker`.

`0020_fid_36_review_fixes.sql` place l'instant d'admissibilité après le dernier verrou de stock et
réévalue alors grant, lots, stock et échéance commune hold/redemption. Avant une nouvelle décision,
une primitive interne règle par batch les engagements échus du Reward/Store, tous comptes confondus,
en conservant l'ordre compte → lots FIFO → hold/stock. L'annulation qui franchit l'échéance pendant
une attente adopte l'expiration durable existante sans publier un événement d'annulation fictif.

## FID-37 — fulfillment magasin

`0021_fid_37_store_fulfillment.sql` ajoute le nonce serveur et la transition `FULFILLED`. La
fonction runtime étroite verrouille compte, lots/hold, stock puis redemption, revalide l'échéance,
et transforme les allocations protégées de la hold en allocations du DEBIT canonique sans refaire
le FIFO. L'état, le ledger, la fin de hold, la consommation de stock, l'audit et l'outbox sont une
seule transaction. Le nonce ne dispense jamais du contexte tenant, du scope magasin ou de
`rewards.fulfill`; aucun droit CRUD brut n'est ajouté.

`0022_fid_37_single_use_reward_grants.sql` étend l'index unique du grant à
`status IN ('RESERVED','FULFILLED')`. L'historique Redemption devient la projection durable de
consommation : `CANCELLED`/`EXPIRED` libèrent le slot, `FULFILLED` le conserve définitivement. Le
garde SQL et la projection Customer `consumed` relisent la même vérité PostgreSQL.

## FID-38 — découverte Customer minimale

`0023_fid_38_customer_merchant_directory.sql` n'ajoute aucune table. Elle expose au rôle
`fideleo_app` une unique fonction `SECURITY DEFINER`, sans droit `PUBLIC`, qui projette les tenants
actifs disposant d'un programme actif et publié, leurs magasins actifs et l'éventuelle Membership
du Customer courant. La fonction exige le contexte Customer exact et l'absence de contexte tenant,
borne recherche et pagination, et n'expose ni configuration de marque, ni données Staff, ni données
d'un autre Customer. Cette lecture sert uniquement C04/C05 ; elle ne constitue pas l'annuaire ou la
carte enrichis de FID-73.

## FID-56 — réception POS durable

`0026_fid_56_pos_webhook_inbox.sql` ajoute les connexions POS sans secret en clair, l'inbox validée,
les preuves append-only de hash conflictuel et le quota technique par connexion. Les tables ont RLS
activée et forcée et aucun CRUD runtime; `fideleo_app` appelle seulement trois fonctions étroites
pour résoudre une connexion active, consommer le quota et recevoir atomiquement un événement.

L'identité durable est `(tenant, connection, eventId)`. Un même SHA-256 des octets bruts relit la
même inbox; un autre hash verrouille la ligne, conserve une preuve unique et rend la quarantaine
irréversible. Cette inbox entrante est distincte de l'outbox FID-31 et ne crée aucune Activity avant
le traitement FID-57.
