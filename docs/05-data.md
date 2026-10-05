# 05 — Data Model et ERD complet

## Modèle logique V1
67 tables couvrent identité, tenants, fidélité, rewards, engagement, communication, POS, plateforme et intelligence. Le modèle est proposé pour migration SQL lors du lot L0/L1 ; aucun schéma n’a été déployé.
PK UUID sur id ; timestamps timestamptz ; unités bigint ; JSONB seulement pour payloads/règles à schéma contrôlé. Nullable est indiqué explicitement dans le dictionnaire. Toutes les relations tenant-owned utilisent des FK composites (tenant_id, foreign_id) vers UNIQUE(tenant_id,id), même si l’ERD affiche l’identifiant métier pour lisibilité. Les références globales Customer/Staff et les tables techniques font exception documentée.
Les cardinalités dessinées représentent la FK ; les contraintes UNIQUE du dictionnaire resserrent les relations 1:1 et 0:1. Les index partiels et les contraintes transactionnelles complètent l’ERD. Le fichier Mermaid complet et data-model.json sont inclus dans le dossier de préparation ; les sous-pages présentent le modèle par domaine sans supprimer les références externes.

## Intégrité additionnelle obligatoire
Tenant cohérent sur chaque FK ; account et grant d’une redemption appartiennent à la même membership ; reward et stock correspondent à sa version ; retour et entrée compensée appartiennent au même compte et à la même activité. Empêcher la modification du tenant_id d’une ressource existante.
Débits utilisateur et réservations validés sous verrou de compte ; locks toujours dans l’ordre compte → lots → stock → redemption ; retries bornés des deadlocks. Sommes d’allocations <= gain disponible ; quantité des retours <= quantité qualifiante d’origine. Les réservations périmées sont traitées dans la même transaction avant nouveau calcul.
Toutes les opérations de compensation créent de nouvelles lignes ; ne pas réécrire les allocations déjà consommées. Les colonnes de projection et d’état opérationnel peuvent changer avec version/locks ; ce droit ne s’étend pas au ledger.
Index à prévoir : (tenant_id,membership_id,occurred_at,id), (tenant_id,account_id,recorded_at,id), inbox par statut/date, outbox delivery par due date, stock/reward, consentements par membre/canal/date, coordonnées par HMAC. Pas d’indexation globale du CRM.
Les références polymorphes source_ref, actor_ref et result_ref sont vérifiées par les ports d’application, pas déclarées comme de fausses FK SQL. Les tables techniques à tenant nullable ont des rôles SQL distincts et aucune lecture brute exposée aux clients.

## Invariants de calcul
Solde ledger = somme(quantity). Disponible = max(0, solde − holds actifs). Les lots portent seulement les gains initiaux ; le restant est dérivé des allocations de débits et des holds. Une dette créée par retour doit être absorbée dans le calcul global avant toute nouvelle réservation, même si un lot semble disponible individuellement.
Les expirations produisent une écriture à source_key stable par lot/période et respectent les unités réservées. Les projections Customer 360 ne font jamais autorité pour débiter.

## FID-27 — droits Customer

`customer_export_grant` est une table globale sans `tenant_id` qui conserve uniquement l'UUID du
Customer, l'émission, l'expiration à dix minutes et les jalons de révocation/téléchargement. Aucun
payload exporté n'est persisté : le téléchargement relit sous une même transaction le Customer, ses
Memberships cross-tenant et leurs décisions de consentement.

`customer_erasure_journal` est global et append-only pour le runtime. Chaque effacement version 1 a
au plus un événement `REQUESTED` et un événement `APPLIED`, composés d'UUID opaques et de dates, sans
email, provider subject, tenant ni liste de Memberships. L'effacement ne supprime pas `customer` : il
conserve `id`, force `CLOSED` et remplace l'identité par `erased`, `erased:<uuid>` et
`erased+<uuid>@example.invalid`. Les FK Membership, Consent et QR restent donc cohérentes.

## FID-28 — programmes versionnés

La migration `0011_fid_28_versioned_programs.sql` crée `loyalty_program`, `program_version` et
`earning_rule`. Les trois tables sont tenant-owned, possèdent `UNIQUE(tenant_id,id)`, des FKs
composites tenant-safe, RLS `ENABLE` + `FORCE`, et une policy Business qui exige à la fois
`fideleo_current_customer_id() IS NULL` et le tenant transactionnel attendu.

Un index partiel garantit un seul programme ACTIVE par tenant; un autre garantit une seule version
PUBLISHED par programme. Les triggers PostgreSQL interdisent la mutation/suppression des versions et
règles PUBLISHED/RETIRED; le rôle runtime ne peut tronquer aucune de ces tables. La seule mutation
historique autorisée est `PUBLISHED -> RETIRED` pendant la transaction qui publie son successeur.
`expires_after_days` reste nullable et inutilisé (`NULL`) dans FID-28.

## FID-30 — ledger de fidélité

La migration `0012_fid_30_loyalty_ledger.sql` crée `loyalty_account` et `ledger_entry`. Les comptes
référencent Membership et LoyaltyProgram par FK composites tenant-safe et sont uniques sur
`(tenant_id,membership_id,program_id)`. Ils stockent `unit`, `balance` et `version` en entiers pour
la projection; aucune PII Customer n'est copiée.

Le ledger est unique sur `(tenant_id,account_id,source_key)`. `CREDIT` impose une quantité positive
et `DEBIT` une quantité négative. Le runtime possède uniquement `SELECT` sur les tables : ensure et
posting utilisent respectivement `fideleo_ensure_loyalty_account` et
`fideleo_post_loyalty_entry`, fonctions `SECURITY DEFINER` au `search_path=pg_catalog`, sans droit
`PUBLIC`. Le posting verrouille le compte, insère l'écriture et incrémente `balance`/`version` dans
la même transaction. Un doublon exact retourne la ligne existante; un contenu différent pour la
même source est rejeté.

`fideleo_rebuild_loyalty_account`, non exécutable par `fideleo_app`, verrouille le compte et remet
`balance` à `SUM(ledger_entry.quantity)` sans toucher au ledger ni à `version`. Les deux tables ont
RLS activée et forcée et leur policy Business exclut toute perspective Customer+Tenant. Le runtime
ne peut ni insérer directement une écriture, ni modifier la projection, ni UPDATE/DELETE/TRUNCATE
le ledger.

## FID-31 — fiabilité asynchrone

La migration `0013_fid_31_async_reliability.sql` crée quatre tables tenant-owned, toutes sous RLS
activée et forcée. `idempotency_record` est unique sur
`(tenant_id,command_name,idempotency_key)` et conserve seulement le SHA-256 d'un DTO validé,
canonisé par tri récursif des clés JSON, ainsi qu'un résultat JSON borné pour le replay.
`outbox_event` reprend l'enveloppe FID-17 et empêche deux écritures de la même clé logique
`(tenant_id,aggregate_type,aggregate_id,aggregate_version,event_type)`.

`outbox_delivery` est unique par `(event_id,consumer_name)` et suit la machine
`PENDING -> LEASED -> ENQUEUED -> COMPLETED`; une lease expirée et une delivery `ENQUEUED` arrivée à
son délai de visibilité sont re-réclamables. `consumer_receipt`, unique sur
`(event_id,consumer_name)`, est finalisé dans la transaction exacte de l'effet métier. Les events
commités et receipts finalisés ne sont ni supprimables ni réécrits par les rôles runtime; aucune
purge destructive n'est définie par FID-31.

## FID-29 — Activity et gain atomique

La migration `0014_fid_29_activity_earnings.sql` crée `activity`, tenant-owned, avec FKs composites
vers Membership, Store et ProgramVersion, RLS activée/forcée et unicité durable
`(tenant_id,source,source_ref)`. Les couples fermés sont `STAFF`/`VISIT` sans montant et
`POS`/`PURCHASE` avec `observed_minor bigint > 0` et devise ISO-4217 normalisée. L'unité et
`earned_quantity bigint > 0` snapshotent le résultat fixe FID-28.

Le runtime possède uniquement SELECT et EXECUTE sur la fonction étroite d'insertion; toute mutation,
suppression ou troncature est refusée. Des triggers de contrainte différés vérifient au commit la
présence du CREDIT `activity:<uuid>` et de l'outbox `activity.accepted`, et réciproquement tout
posting portant cette forme de source doit référencer l'Activity. Une nouvelle clé HTTP rejouant la
même source copie le résultat idempotent original sans nouvel event ni nouvel effet. L'outbox accepte
zéro delivery tant qu'aucun consumer FID-29 réel n'existe, plutôt que créer une destination fictive.

## FID-32 — compensations et dette dérivée

La migration `0015_fid_32_returns_corrections_debt.sql` crée `activity_reversal` avec FKs composites
tenant-safe vers Activity, compte et écriture ledger. `(tenant_id,source_ref)` est l’identité métier
durable; `(tenant_id,ledger_entry_id)` est unique. `kind` vaut exactement `RETURN|CORRECTION`,
`quantity` reste positive, et le motif/acteur/horodatages sont conservés pour audit.

La fonction étroite d’insertion verrouille d’abord le compte puis l’Activity `ACCEPTED`, calcule la
somme déjà compensée et refuse tout dépassement de `earned_quantity`. Le débit est exclusivement
posté par `fideleo_post_loyalty_entry` avec `source_key=adjustment:<reversalId>`. Des contraintes
différées imposent reversal ↔ DEBIT exact ↔ `loyalty.adjusted` v1 au commit. Le rôle runtime ne peut
que lire la table et exécuter la fonction; RLS est activée et forcée, et UPDATE/DELETE/TRUNCATE sont
interdits.

Le ledger reste l’unique vérité : un solde négatif n’est autorisé que pour un débit d’ajustement
validé. `available=max(balance,0)` et `debt=max(-balance,0)` ne sont pas persistés comme seconde
projection. Aucun lot, FIFO, allocation, hold ou expiration n’est ajouté par FID-32.

## FID-33 — projections FIFO, holds et rapprochement

La migration `0016_fid_33_fifo_expiration_reconciliation.sql` active sur les DRAFTs
`program_version.expires_after_days` avec `NULL` ou un entier de 1 à 36500. Une version
PUBLISHED/RETIRED reste immutable et les CREDITs historiques pré-FID-33 sont backfillés avec
`expires_at=NULL`.

`point_lot` contient `id`, `tenant_id`, `account_id`, `credit_entry_id`, `granted_quantity`,
`expires_at`, `created_at`; `(tenant_id,credit_entry_id)` est unique. `ledger_allocation` contient
`id`, `tenant_id`, `account_id`, `debit_entry_id`, `point_lot_id`, `quantity`, `created_at`; le couple
tenant/debit/lot est unique. Les triggers différés imposent crédit/lot exact, débit ordinaire
entièrement alloué et bornes par débit et lot. Les deux projections sont append-only.

`loyalty_hold` porte l'identité durable `(tenant_id,account_id,source_key)`, la quantité, le statut
`ACTIVE|RELEASED|EXPIRED`, les dates d'échéance et de transition. `loyalty_hold_allocation` répartit
exactement la quantité sur des lots cohérents. Les allocations historiques subsistent après fin de
hold mais seules les holds ACTIVE avec `now < expires_at` protègent des unités.

Les quatre tables sont tenant-owned, sous RLS activée/forcée et policy Business excluant un contexte
Customer. `fideleo_app` ne dispose que de SELECT et de fonctions étroites pour créer/libérer/lire une
hold ; `fideleo_worker` n'a aucun accès table brut et exécute seulement le claim borné d'expiration.
Le backfill et `fideleo_reconcile_loyalty_account` vérifient les bornes, réparent uniquement les
projections manquantes déterministes et ne modifient aucune `ledger_entry`.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3375137

## FID-34 — persistance catalogue et stock

La migration `0017_fid_34_reward_catalog_stock.sql` matérialise `reward`, `reward_version` et
`reward_store_stock`. `reward` référence le programme stable. `reward_version` porte l'unité, le
coût `bigint`, les conditions JSON validées et le cycle DRAFT/PUBLISHED/RETIRED; des index partiels
garantissent au plus un DRAFT et un PUBLISHED. Les triggers protègent l'historique publié. Le stock
référence la récompense stable et le magasin, jamais une version : une publication ne duplique donc
aucun stock physique.

Pour `BOUNDED`, `remaining_quantity` est le stock restant, `reserved_quantity` la part engagée et
`available=remaining-reserved`; PostgreSQL impose `0<=reserved<=remaining`. Pour `UNLIMITED`,
`remaining_quantity` est `NULL`. Aucune ligne signifie « magasin non configuré ». Le runtime ne
peut modifier les tables directement : les fonctions étroites verrouillent et auditent. Les FK
sont composites avec `tenant_id`; RLS est activée/forcée. Le Customer ne voit que les versions
PUBLISHED de récompenses ACTIVE.

## FID-35 — persistance des grants

La migration `0018_fid_35_reward_grants.sql` crée `reward_grant` avec les FK composites
`(tenant_id,membership_id)` et `(tenant_id,reward_version_id)`. L'unicité
`(tenant_id,membership_id,source_type,source_ref)` survit à l'expiration de l'idempotence technique.
Le grant conserve `granted_at`, une échéance nullable et l'état V1 `ACTIVE`; un trigger interdit
toute mise à jour ou suppression. L'échéance doit être strictement postérieure au début.

RLS est activée et forcée. `fideleo_app` n'a aucun CRUD direct : l'attribution, la recherche de
source, la projection Customer historique et le garde d'usage passent par quatre fonctions
`SECURITY DEFINER` à `search_path=pg_catalog`, sans `EXECUTE PUBLIC`. La projection Customer vérifie
Customer, tenant, Membership ACTIVE et ne retourne ni `source_type` ni `source_ref`.

L'attribution ajoute dans la même transaction l'audit `reward.granted` et l'outbox
`reward.granted` v1; des triggers différés garantissent la correspondance grant/événement. Les
index `(tenant,membership,granted_at DESC,id DESC)` fournissent une pagination stable. Aucune table
FID-36/FID-37 n'est créée par cette migration et aucun compteur de stock, ledger ou hold n'est modifié.

## FID-42 — tiers versionnés et assignments historisés

La migration `0030_fid_42_loyalty_tiers.sql` crée `tier_definition` et `tier_assignment`.
`tier_definition` référence une ProgramVersion par FK composite tenant-safe ; `(tenant_id,
program_version_id,rank)` est unique, `threshold>=0`, `rank>0` et `window_days=365`. Le JSONB
`benefits` est fermé à une liste bornée de RewardGrants V1. Un trigger interdit toute modification
ou suppression dès que la version n'est plus DRAFT, et la publication revalide l'ordre strict des
seuils, les bornes `int4`/`bigint`, l'unité, le statut actif et l'appartenance au même programme des
RewardVersions publiées référencées.

`tier_assignment` ajoute `program_id` et `program_version_id` au modèle préparatoire afin de rendre
l'historique explicable et l'unicité active exprimable sans jointure. Son contenu est immutable,
sauf la fermeture unique de `ends_at`. L'index partiel `(tenant_id,membership_id,program_id) WHERE
ends_at IS NULL` est la barrière PostgreSQL contre deux assignments actifs. Les colonnes techniques
`created_at`/`updated_at` documentent la matérialisation sans muter les sources historiques.

La fonction étroite `fideleo_reevaluate_membership_tier` reconstruit la qualification depuis
Activity/ActivityReversal, verrouille Membership → version/définitions → assignment actif, puis
écrit assignment, `tier.changed` et éventuels RewardGrants dans une transaction. Le rôle runtime
n'a aucun CRUD brut ; RLS est activée et forcée. La projection Customer passe par
`fideleo_read_customer_membership_tier`, `SECURITY DEFINER` sans droit PUBLIC, qui vérifie l'identité
Customer et la propriété de la Membership avant toute lecture des sources.

La migration additive `0031_fid_42_review_fixes.sql` conserve `0030` immutable. Elle ajoute
`tier_reevaluation_state`, projection tenant-owned sans PII indexée par
`next_reevaluation_at`, et un curseur technique global `tier_reevaluation_backfill` pour amorcer par
lots les Memberships historiques. Ces tables ont RLS activée et forcée, sans CRUD pour les rôles
app/worker. Depuis la migration additive 0040, le worker appelle les fonctions bornées
`SECURITY DEFINER` `fideleo_prepare_tier_reevaluations`, puis
`fideleo_process_due_tier_reevaluations`, qui retournent uniquement des compteurs. Ces deux appels
sont des transactions distinctes : le verrou du curseur est libéré avant la réévaluation. Le
backfill prend le verrou Membership avant l'état et n'attend pas une publication verrouillant
Programme/Version ; un candidat occupé conserve sa place dans le curseur pour le passage suivant.

`fideleo_insert_tier_reward_grant` vérifie assignment, définition, benefit ordinal,
RewardVersion historiquement publiée, unité et programme avant d'écrire exactement un grant, un
audit et un `reward.granted`. Les versions `RETIRED` restent valides uniquement pour cette source
figée. `fideleo_archive_reward` refuse avec le conflit historique FID-34 toute Reward encore
référencée par une TierDefinition d'une ProgramVersion `PUBLISHED`.

La migration additive `0032_fid_42_second_review_fixes.sql` conserve `0030` et `0031` immutables.
Elle réinitialise le curseur après chaque publication de ProgramVersion et programme aussi les
Memberships portant encore un assignment actif lorsque la nouvelle version n'a aucun tier. Le
parcours reste borné et cursor-based ; la réévaluation ferme l'ancien assignment et converge vers
`null` sans scan périodique global des Activities. Elle sépare également la matérialisation du tier
de l'éligibilité au benefit : seuls les membres `ACTIVE` à la transition reçoivent un RewardGrant.
La primitive tier-specific refuse directement `SUSPENDED` et `CLOSED` avec `P3502`, tandis que la
réévaluation évite cet appel afin de ne pas annuler une Activity ou un RETURN englobant.

## FID-36 — réservation atomique

La migration `0019_fid_36_atomic_redemptions.sql` ajoute `redemption`. Ses FK composites relient
Membership, compte, Reward/RewardVersion, stock/store, grant optionnel et hold optionnelle dans un
seul tenant. Les triggers différés contrôlent également compte/Membership/unité, version/coût,
stock/Reward/store et hold/compte/quantité/échéance.

Une intention est unique par `(tenant_id,membership_id,intent_key)`. Une réservation active par
grant est garantie par index partiel. Depuis `0022_fid_37_single_use_reward_grants.sql`, le même
slot unique couvre `RESERVED` et `FULFILLED` : annulation/expiration permettent une nouvelle
réservation, mais fulfillment consomme le grant définitivement. `expires_at = reserved_at + 10
minutes`; un coût positif impose une hold exacte, un coût nul interdit une hold. Les rattachements
sont immuables et les seules transitions sont `RESERVED -> CANCELLED|EXPIRED|FULFILLED`.

L'ordre est compte → lots/holds FIFO → stock → redemption. La création, l'annulation et
l'expiration mettent à jour la hold, `reserved_quantity`, la redemption, l'audit et l'outbox dans
une transaction. `remaining_quantity` ne change pas. Le worker claim des comptes avec
`FOR UPDATE SKIP LOCKED`; les chemins FID-33 qui expirent une hold liée déclenchent la même
transition coordonnée. RLS est activée et forcée; les rôles runtime n'ont aucun CRUD brut.

Le correctif `0020_fid_36_review_fixes.sql` évalue l'admissibilité après acquisition des verrous
susceptibles d'attendre. Il ajoute un règlement borné, reprenable et inter-comptes des engagements
échus pour le stock ciblé; l'API Customer ne reçoit aucun droit de lecture sur ces autres comptes.
Une annulation qui dépasse l'échéance sous verrou produit la transition `EXPIRED`, jamais une
libération `CANCELLED` tardive.

## FID-37 — remise atomique en magasin

La migration `0021_fid_37_store_fulfillment.sql` ajoute à `redemption` un nonce opaque unique,
`fulfilled_at`, la Membership Staff ayant confirmé et la référence du DEBIT de fulfillment. La
transition supplémentaire est `RESERVED -> FULFILLED`; elle reste mutuellement exclusive de
`CANCELLED` et `EXPIRED`.

Le chemin SQL conserve l'ordre compte → lots/hold → stock → redemption et reprend l'heure après le
dernier verrou. Pour un coût positif, les allocations de la hold sont copiées exactement vers les
`ledger_allocation` du DEBIT `redemption:<id>` dans la même transaction; aucun nouveau calcul FIFO
n'est effectué. Pour un stock borné, réservé et restant diminuent ensemble; en illimité, seul le
réservé diminue. Le coût nul ne crée ni hold ni DEBIT. Audit et `redemption.fulfilled` v1 committent
avec l'état, le ledger et le stock.

## FID-56 — Inbox POS authentifiée

`pos_connection` rattache une connexion opaque à un tenant et ne conserve que des références de
secrets primaire/secondaire avec une échéance de rotation. `pos_inbox` conserve l'événement POS V1
validé, le SHA-256 des octets bruts signés et l'état `RECEIVED|QUARANTINED`. L'unicité durable est
`(tenant_id, connection_id, external_event_id)`.

Un hash différent pour la même identité n'écrase ni l'événement canonique ni une preuve antérieure :
`pos_inbox_conflict` est append-only et unique par inbox/hash conflictuel. Le raw body, la signature
et les secrets ne sont pas persistés. `pos_ingress_rate_bucket` porte uniquement le quota technique
concurrent-safe par connexion et fenêtre; il n'est pas une source métier. La consommation du quota
purge opportunément les fenêtres définitivement terminées pour la seule connexion courante, sans
accorder de `DELETE` de table au rôle runtime.

FID-57 ajoute `pos_store_mapping`, `pos_member_mapping`, `pos_sale_activity_link` et
`pos_reconciliation_case`. `pos_inbox` porte disponibilité, compteur de tentatives, lease tokenisée
et liens résultat Activity/Adjustment. Son lifecycle est `RECEIVED`, `PROCESSING`,
`WAITING_MAPPING`, `WAITING_RECONCILIATION`, `PROCESSED` ou `QUARANTINED`. Toutes les nouvelles
tables sont tenant-owned avec RLS forcée et FK composites.

## FID-74 — onboarding commerçant reprenable

`merchant_onboarding` est un orchestrateur tenant-owned : son JSON strict conserve seulement les
saisies du wizard et ses colonnes lient les vrais Store, Program/ProgramVersion et
Reward/RewardVersion. Un index partiel garantit un seul onboarding non terminé par tenant. La
version bigint protège les sauvegardes multi-appareil. La transition atomique vers
`PUBLICATION_RESERVED` fige le draft et conserve son empreinte canonique SHA-256 avant toute
publication; les checkpoints `PROGRAM_PUBLISHED`, `REWARD_PUBLISHED`, `COMPLETED` rendent ensuite
la saga reprenable sans dupliquer les ressources métier. Les UUID Reward/RewardVersion sont
réservés dans l'onboarding avant leur création afin qu'un autre Owner rejoue les mêmes identités.
`started_at`, `current_step`, `updated_at` et `completed_at` permettent de
mesurer la durée d'activation et les sorties par étape sans timeout ni qualification automatique
d'abandon. RLS est activée et forcée; le runtime n'a aucun CRUD direct.
