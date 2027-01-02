# 07 — API Guidelines

## Contrat
REST JSON sur HTTPS, préfixe /v1 ; OpenAPI versionné dans GitHub et lié au référentiel. NestJS est l’autorité métier ; aucun calcul de solde faisant foi dans Next.js/Expo. Les clients sont générés depuis le contrat après validation.
UUID opaques, dates ISO-8601 UTC, fuseaux IANA séparés. Noms JSON camelCase, SQL snake_case. Quantités du ledger : entiers sérialisés en chaînes décimales pour éviter les pertes bigint JavaScript ; code de domaine BigInt. Montants POS observés : unités mineures + currency explicite, sans endpoint d’encaissement.
Pagination curseur stable (created_at,id), limite par défaut 25 et maximale 100. Tri whitelist, filtres documentés, aucun SQL libre. Les endpoints de liste ne renvoient pas toute la Customer globale.

## Familles d’endpoints proposées
| Public | Endpoint | Objet |
|---|---|---|
| Client | GET /v1/me ; PATCH /v1/me | Profil et préférences autorisées |
| Client | GET /v1/me/memberships | Fidélités du Customer connecté |
| Client | GET /v1/me/merchants | Projection minimale des enseignes rejoignables |
| Client | GET /v1/me/consent-policies | Policies marketing courantes présentables, sans décision Customer |
| Client | POST /v1/me/exports ; GET /v1/me/exports/{exportId} | Grant dix minutes puis export authentifié |
| Client | POST /v1/me/closure | Fermeture Customer idempotente sans effacement |
| Client | POST /v1/me/erasure | Désidentification PII journalisée et idempotente |
| Client | POST /v1/me/qr-tokens | Générer un QR court |
| Client | POST /v1/tenants/{tenantId}/memberships | Adhésion volontaire ; identité issue de la session |
| Client | POST /v1/me/memberships/{id}/closure | Fermeture volontaire sans suppression de la relation |
| Client | GET /v1/me/memberships/{id}/loyalty | Position autoritative et ledger paginé avec provenance structurée |
| Client | POST /v1/me/memberships/{id}/redemptions | Réserver une récompense |
| Client | PUT /v1/me/memberships/{id}/consents/{channel} | Consentement versionné |
| Client | GET /v1/me/memberships/{id}/consents | Dernière décision marketing par canal |
| Business | POST /v1/business/qr-resolutions | Résolution bornée au tenant et magasin autorisés |
| Business | GET/POST /v1/business/programs | Lire/créer l'unique programme V1 actif |
| Business | GET/POST /v1/business/programs/{programId}/versions | Historique / nouveau DRAFT |
| Business | GET/PATCH /v1/business/programs/{programId}/versions/{versionId} | Lire / éditer un DRAFT |
| Business | PUT /v1/business/programs/{programId}/versions/{versionId}/rules | Remplacer les règles d'un DRAFT |
| Business | POST /v1/business/programs/{programId}/versions/{versionId}/preview | Simulation pure et expliquée |
| Business | POST /v1/business/programs/{programId}/versions/{versionId}/publication | Publication atomique sous If-Match |
| Business | POST /v1/business/activities | Valider visite ou observation autorisée |
| Business | POST /v1/business/loyalty-adjustments | Correction compensatoire avec motif |
| Business | POST /v1/tenants/{tenantId}/stores/{storeId}/redemptions/fulfillment | Remise atomique par nonce |
| Business | GET /v1/tenants/{tenantId}/memberships/{id} | Profil Membership minimal tenant-scoped |
| Business | POST /v1/tenants/{tenantId}/memberships/{id}/suspension | Suspension Owner/Manager idempotente |
| Business | POST /v1/tenants/{tenantId}/memberships/{id}/activation | Levée explicite de suspension Owner/Manager |
| Business | /v1/business/programs ; /rewards ; /segments | Ressources configurables versionnées |
| Business | /v1/business/campaigns ; /automations | Brouillons et exécution contrôlée |
| Business | GET /v1/business/analytics | Agrégats avec asOf et définition des métriques |
| Business | /v1/business/copilot/conversations | Analyse et propositions ; approbation séparée |
| POS | POST /v1/integrations/pos/{connectionId}/events | Signature, déduplication, 202 après persistance |

Le tenant Business est dérivé de l’adhésion staff active et du tenant sélectionné vérifié ; un tenantId de corps, chemin ou en-tête n’accorde jamais de droit. Côté Client, tout membershipId est vérifié contre le Customer courant. Le POS déduit tenant/store de la connexion authentifiée, jamais du payload libre.

Le `PUT` de consentement accepte uniquement `decision` (`GRANTED`/`DENIED`) et la
`policyVersion` présentée; `source`, texte exact et `recordedAt` sont dérivés côté serveur. Le GET
retourne uniquement l'état courant (`channel`, décision, version et date), pas l'historique juridique.
Le refus marketing n'altère jamais le lifecycle Membership ni les notifications transactionnelles.
FID-41 expose la version et le texte courants via `/v1/me/consent-policies`; le client ne les code
pas en dur. Cette lecture ne contient aucune décision personnelle et n'étend pas le périmètre
Campaigns.

`GET /v1/me/merchants` est une projection Customer-only paginée et recherchable par nom. Elle ne
retourne que les tenants actifs ayant un programme et une version publiés, leur nom, l'unité du
programme, leurs magasins actifs et l'éventuelle Membership du Customer courant. Elle exclut
explicitement `brand_config`, coordonnées, données Staff, ranking et données d'autres Customers.
Cette surface sert C04/C05; elle ne constitue ni la carte ni l'annuaire enrichi de FID-73.

`POST /v1/me/qr-tokens` est Customer-only et retourne uniquement un token opaque de 32 caractères et
`expiresAt` à 60 secondes. L'émission suivante révoque les tokens Customer encore actifs. Il n'existe
aucune route QR publique ni API de recherche Customer par token.

`POST /v1/business/qr-resolutions` est Staff-only et accepte `token`, `tenantId`, `storeId`. Le
serveur revalide `qr.resolve`, le Staff, son StaffMembership, le tenant, le store ACTIVE et son scope
avant le lookup du hash. Une réussite retourne un `resolutionId` valable trois minutes et soit
`MEMBERSHIP_FOUND` avec `membershipId`/`membershipStatus`, soit `MEMBERSHIP_REQUIRED`. Aucun
`customerId`, PII ou autre Membership n'est retourné. Un token inconnu, expiré, révoqué ou consommé
retourne uniformément `QR_TOKEN_INVALID`; une réussite consomme le token atomiquement sans créer de
Membership ni d'effet de fidélité.

Les quatre routes FID-27 sont Customer-only et ne prennent aucun `customerId`, `tenantId`, email ou
subject fourni par le caller. `POST /v1/me/exports` crée seulement un grant UUID valable dix minutes;
`GET /v1/me/exports/{exportId}` exige toujours le même bearer et génère sans snapshot persistant un
document version 1 contenant le profil Customer exportable, ses Memberships de tous ses tenants et
l'historique de consentement de ces seules Memberships. Aucun provider subject, QR/token/hash,
session, secret, profil Staff, contexte QR Business ou autre Customer n'est inclus.

`POST /v1/me/closure` retourne uniquement `{status: "CLOSED"}`, révoque QR/grants et la session
courante, sans supprimer Membership ou Consent. `POST /v1/me/erasure` retourne la même réponse
minimale après journalisation, suppression de l'utilisateur WorkOS et désidentification PostgreSQL.
Un Customer CLOSED reçoit le problem stable `CUSTOMER_CLOSED` sur les endpoints opérationnels et ne
crée plus de nouvel artefact.

## Idempotence et concurrence
Idempotency-Key exigée sur crédits, ajustements, réservations, fulfill et création d’activités. Portée = tenant + principal + route/cas d’usage + clé. Stocker request_hash, état, ressource/réponse et expiration dans PostgreSQL.
Même clé/même corps : même résultat métier. Même clé/corps différent : 409 IDEMPOTENCY_CONFLICT. Requête en cours : 409 OPERATION_IN_PROGRESS avec délai de retry. Une expiration de clé HTTP ne supprime pas l’unicité longue durée des références POS.
GET renvoie ETag pour configurations ; PATCH/PUT requiert If-Match ; conflit version → 412. Les opérations ledger et stock utilisent les verrous DB, pas seulement ETag.

Pour FID-28, toutes les routes programme exigent un bearer Staff, la permission tenant-wide
`programs.publish` et `X-Tenant-Id`. Cet en-tête sélectionne la portée mais n'accorde aucun droit :
StaffUser, StaffMembership et tenant ACTIVE sont relus, et les mutations revalident la session.
La matrice courante laisse cette permission à OWNER uniquement.

L'ETag programme est `"published-N"`, où `N` est le numéro métier `program_version.version`
actuellement PUBLISHED, ou `0` avant la première publication. La publication exige exactement cette
valeur dans `If-Match`; une valeur obsolète retourne 412
`PROGRAM_VERSION_PRECONDITION_FAILED` sans mutation. `updated_at` et le numéro du DRAFT ne servent
jamais de précondition. Le preview n'a aucun effet métier et n'expose aucun endpoint Customer.

FID-33 conserve dans chaque réponse v1 le placeholder requis `expiresAfterDays: null`, désormais
déprécié et destiné à disparaître dans une future v2. Le champ optionnel additif `expirationPolicy`
porte `{kind:"NEVER"}` ou `{kind:"AFTER_DAYS",days:1..36500}`. Create/PATCH d'un DRAFT acceptent ce
champ et le mappent vers la valeur interne réelle ; PUBLISHED et RETIRED restent immutables. Une
politique invalide retourne 422 `PROGRAM_EXPIRATION_POLICY_INVALID`. Aucun endpoint public de
dépense, hold, expiration ou reconstruction n'est ajouté par FID-33.

`POST /v1/business/activities` exige un bearer Staff, `X-Tenant-Id`, la permission
`loyalty.earn`, un store ACTIVE dans le scope et `Idempotency-Key`. Le body est une union stricte :
`STAFF` + `VISIT`, ou `POS` + `PURCHASE`. Cette dernière porte `observedMinor` sous forme de chaîne
décimale bigint strictement positive et une `currency` ISO-4217 reconnue. La réponse sérialise gain
et balance en chaînes décimales, expose la ProgramVersion figée et aucune PII Customer. Un second
passage `STAFF` de la même Membership dans le même store à moins de 10 minutes répond 409
`ACTIVITY_VISIT_TOO_SOON` (ADR-023 §7).

Une même clé et un DTO canonique identique rejouent la réponse; une autre valeur produit
`IDEMPOTENCY_KEY_REUSED`. Indépendamment, `(tenant,source,sourceRef)` survit aux nouvelles clés :
même contenu rejoue l'Activity existante, contenu incompatible produit `ACTIVITY_SOURCE_CONFLICT`.
Le POS V1 n'est ni un paiement ni une intégration fournisseur complète et n'effectue aucun FX.

`POST /v1/business/loyalty-adjustments` exige bearer Staff, `X-Tenant-Id`, `Idempotency-Key` et la
permission `loyalty.adjust` (Owner et Manager). Le body strict contient uniquement `activityId`,
`kind=RETURN|CORRECTION`, `sourceRef`, `quantity` décimale bigint positive et `reason` obligatoire
(1–500 caractères, trim, sans contrôle). Le magasin vient de l’Activity `ACCEPTED`; aucun `storeId`
libre n’est accepté. La réponse contient `adjustmentId`, `activityId`, `kind`, `unit`, `quantity`,
`ledgerEntryId`, `balance`, `available` et `debt`, tous les entiers potentiellement grands étant des
chaînes décimales.

Une même source et un contenu identique rejouent le résultat sans nouveau débit/event; un contenu
différent retourne `ADJUSTMENT_SOURCE_CONFLICT`. Une même clé HTTP avec un autre body retourne
`IDEMPOTENCY_KEY_REUSED`. La borne cumulée retourne `RETURN_QUANTITY_EXCEEDS_SOURCE`. L’événement
atomique est `loyalty.adjusted` v1 et omet le motif libre.

`GET /v1/business/memberships/{membershipId}/activities` (FID-104) liste les 20 derniers gains d'une
adhésion avec `remainingQuantity`, ce qui peut encore être annulé. Même permission ; un Manager limité
à certains magasins ne voit que les leurs.

## Codes et erreurs
200 lecture/modification ; 201 création ; 202 travail asynchrone avec operationId ; 204 suppression autorisée d’un brouillon ; 400 format ; 401 session ; 403 permission ; 404 ressource absente ou hors scope ; 409 conflit métier ; 412 version ; 422 validation sémantique ; 429 quota avec Retry-After ; 503 dépendance indisponible.
Format application/problem+json : type, title, status, code stable, detail non sensible, instance, requestId, errors[{path,code}]. Pas de stack, SQL, email ou secret. Les réponses de succès contiennent la ressource utile ; une opération async expose GET /v1/operations/{id}, lui-même protégé.

Le poste Business lit `GET /v1/business/operation-contexts`. Cette projection Staff-only dérive
l'identité du bearer et ne retourne que les tenants/stores actifs du scope courant, avec les
capacités `canResolveQr`, `canEarn` et `canFulfill` issues des permissions existantes. La préférence
de contexte du navigateur n'est jamais une autorisation ; B03, B04 et B05 gardent leurs contrôles
Staff/store et session respectifs.

## Intégrations et notifications
Webhook signé sur les octets bruts, timestamp et tolérance bornée, secret rotatif, limitation de taille. Enregistrement durable inbox avant accusé, statut reçu/traité/rejeté, retries et rapprochement. Aucun appel fournisseur sous verrou de ledger.
Les événements sortants ont une clé stable, schéma versionné et retries bornés. Un consommateur ne déduit pas l’ordre global des horodatages. Toute rupture de contrat utilise une nouvelle version et un plan de coexistence.

FID-55 définit le contrat entrant POS V1, désormais réutilisé par la route FID-56.
L'enveloppe stricte est `{schemaVersion:1,eventId,type,externalStoreRef,occurredAt,payload}` et
`type` vaut exactement `SaleObserved`, `VisitObserved` ou `SaleReversed`. Les références sont
externes et opaques; les montants observés sont des chaînes décimales bigint positives avec devise
ISO-4217. L'OpenAPI borne ces montants à `9223372036854775807`, publie la liste canonique des
devises et refuse les espaces externes/caractères de contrôle des références comme le parseur
public `parsePosEventV1`. Ce contrat n'est ni le registre des domain events, ni une API
d'encaissement.

`POST /v1/integrations/pos/{connectionId}/events` exige `application/json`,
`X-Fideleo-POS-Timestamp` et `X-Fideleo-POS-Signature: v1=<hex HMAC-SHA256>`. La signature porte sur
le timestamp, un point ASCII et les octets bruts; le hash de déduplication est séparément
`sha256(rawBody)`. La limite est 64 KiB et la fenêtre inclusive ±300 secondes par défaut. Le tenant
vient uniquement de la connexion ACTIVE. `202` signifie message durablement `RECEIVED`, reconnu
`DUPLICATE` ou mis `QUARANTINED`; il ne signifie ni Activity, points, mapping ou retour appliqué.
FID-57 fera ce traitement; FID-58 qualifiera un fournisseur réel.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3244051

## FID-34 — catalogue rewards

Business B10 utilise `GET/POST /v1/business/rewards`, `GET /v1/business/rewards/{rewardId}` et les
sous-ressources `/versions`, `/publication`, `/stores/{storeId}/stock` et `/archive`. Les mutations
exigent `Idempotency-Key`; édition, publication, stock et archivage utilisent un `If-Match` typé.
L'autorisation `rewards.manage`, dont le scope magasin pour le stock, précède tout replay. Les grands
entiers restent des chaînes décimales JSON.

Customer C08 utilise `GET /v1/me/memberships/{membershipId}/rewards`. Il retourne seulement les
versions publiées autorisées, coût/unité/conditions et magasins configurés. `insufficientUnits`
utilise la position fidélité canonique réglée à la lecture. Aucun endpoint de grant, réservation ou
remise n'est ajouté par FID-34; FID-36 raccorde désormais les magasins disponibles au parcours C09.

## FID-35 — droits Customer

`GET /v1/me/memberships/{membershipId}/reward-grants` est une lecture Customer paginée et bornée.
La Membership est résolue depuis la session et PostgreSQL; aucun tenant fourni par le client ne
décide de la propriété. L'ordre est `grantedAt DESC, grantId DESC`. La réponse sérialise le coût
bigint en chaîne décimale et expose le nom, la description, la version, l'unité, les conditions, les
dates et `NOT_YET_VALID|VALID|EXPIRED`. Le champ additif `consumed` vaut `true` dès qu'une
Redemption liée est `FULFILLED`; C10 conserve alors l'historique mais ne propose plus de réserver
ce droit.

Cette projection peut restituer uniquement la RewardVersion historique référencée par un grant du
Customer, même si elle est RETIRED. Elle n'élargit pas le catalogue Customer et ne retourne pas la
provenance interne. Il n'existe aucun endpoint public d'attribution, de réservation, de consommation
ou de remise dans FID-35.

## FID-39 — fidélité et historique Customer

`GET /v1/me/memberships/{membershipId}/loyalty` dérive tenant, programme et compte depuis la
Membership possédée par le Customer authentifié. La réponse règle la position FIFO PostgreSQL avant
de retourner `balance`, `available`, `debt`, `activeHolds` et une page du ledger. La pagination
keyset suit `(occurredAt, ledgerEntryId)` en ordre décroissant. La provenance fermée distingue
Activity, compensation liée à son Activity, fulfillment et expiration, sans exposer `source_key` ni
donnée Staff. Toutes les quantités sont des chaînes décimales. FID-42 ajoute à cette réponse la
projection `tier` Customer-scoped ; FID-43 et FID-44 exposent leurs projections sur des routes
Customer dédiées.

## FID-42 — tiers historisés

- `GET|PUT /v1/business/programs/{programId}/versions/{versionId}/tiers` lit ou remplace les
  définitions ordonnées. Le PUT exige la permission `programs.publish`, ne cible qu'un DRAFT et
  remplace atomiquement la collection après validation des ranks, seuils, fenêtre et benefits.
  `rank` est borné à `1..2147483647` et `threshold` à `0..9223372036854775807`; un dépassement
  retourne 422 `TIER_INVALID`, jamais une erreur de cast PostgreSQL.
- `GET /v1/business/memberships/{membershipId}/tier` exige `memberships.read` et retourne le tier
  courant, le prochain seuil, les unités restantes, la fenêtre et l'historique dans le tenant Staff
  autorisé.
- `GET /v1/me/memberships/{membershipId}/loyalty` expose la même projection minimale au seul
  Customer propriétaire, au même `asOf` que la position fidélité.

Les quantités sont des chaînes décimales. Le calcul est reconstruit depuis Activity et
ActivityReversal sur `[asOf-365 jours,asOf]`; aucune valeur ne provient du solde ledger. Il n'existe
pas d'endpoint public de réévaluation : la primitive applicative interne est appelée après Activity
et RETURN/CORRECTION. Le poller worker FID-42 consomme en plus les échéances temporelles indexées en
lots afin de matérialiser les sorties naturelles de la fenêtre, sans exposer de nouvelle route.

## FID-44 — streaks en calendrier local

- `GET|PUT /v1/business/programs/{programId}/versions/{versionId}/streaks` lit ou remplace les règles
  d'un DRAFT. Le fuseau doit être exactement celui de la ProgramVersion et les définitions publiées
  ou retirées sont immuables.
- `GET /v1/business/memberships/{membershipId}/streaks` exige `memberships.read` et restitue période
  locale courante, continuité, historique borné, rupture et revues tardives du tenant Staff. Les
  revues PENDING des ProgramVersion historiques restent visibles dans une collection séparée bornée.
- `GET /v1/me/memberships/{membershipId}/streaks` dérive le Customer authentifié et refuse toute
  Membership étrangère. Aucune route Customer ou Staff ne permet de forcer succès ou bonus.
- `targetPeriods` reste un entier PostgreSQL `int4`, `bonusUnits` une chaîne décimale bigint. Les
  erreurs stables `STREAK_*` distinguent validation, version immutable et absence de portée.

## FID-36 — réservations Customer

`POST /v1/me/memberships/{membershipId}/redemptions` reçoit uniquement `rewardVersionId`,
`storeId`, `grantId` optionnel et une `intentKey` durable. `Idempotency-Key` protège le transport.
Le serveur dérive compte, coût, unité, tenant, `reservedAt` et `expiresAt`.

Les GET collection/détail relisent l'état autoritatif et la cancellation POST terminalise une
réservation encore active. Les réponses exposent `intentKey`, la version/conditions historiques,
le magasin, le coût en chaîne décimale, l'état et l'échéance. C09 utilise `intentKey` pour retrouver
une intention incertaine après reconnexion sans prolonger son TTL. Aucun endpoint public de hold,
ni de mutation directe du compteur réservé n'est ajouté; le fulfillment Staff étroit est décrit
ci-dessous.

## FID-37 — fulfillment Staff

`POST /v1/tenants/{tenantId}/stores/{storeId}/redemptions/fulfillment` reçoit seulement le nonce
opaque généré par le serveur et exige `Idempotency-Key`. L'audience Staff, la session active, la
permission `rewards.fulfill`, le tenant et le scope magasin sont vérifiés avant tout replay. Le coût,
le compte, la Membership et la version sont dérivés. Le Customer récupère `fulfillmentNonce` sur
ses réponses C09 uniquement tant que la réservation est `RESERVED`; `fulfilledAt` et `FULFILLED`
sont ensuite relus depuis PostgreSQL. Pour préserver le contrat v1, `status` conserve son ancien
enum et devient déprécié; `redemptionState` est ajouté comme état canonique. Une Redemption honorée
utilise le placeholder terminal `status=EXPIRED` et `redemptionState=FULFILLED`; le placeholder sera
supprimé dans une future v2. Aucune validation offline n'existe.

### Administration POS B22

- `GET /v1/business/pos/connections?tenantId=…` ;
- `GET /v1/business/pos/connections/{connectionId}?tenantId=…` ;
- `PUT /v1/business/pos/store-mappings` ;
- `PUT /v1/business/pos/member-mappings`.

Ces routes Staff exigent `tenant.manage`. Une création n'envoie pas `If-Match`; un remap vers une
autre cible exige la version courante. La même cible est un replay. Le contrat membre strict ne
contient aucun email et les lectures excluent secrets et payload brut.

### Onboarding commerçant FID-74

- `GET|POST /v1/business/onboarding` reprend ou démarre l'unique parcours actif du tenant ;
- `PATCH /v1/business/onboarding/{id}` sauvegarde le draft strict avec `If-Match` ;
- `POST /{id}/store|program|reward` matérialise ou relit les vraies ressources correspondantes ;
- `GET /{id}/preview` appelle le preview Program réel ;
- `GET /{id}/readiness` retourne la checklist serveur fermée ;
- `POST /{id}/publication` exige `confirmed=true`, réserve et fige atomiquement le draft, puis
  publie via checkpoints Program et Reward.

Toutes les routes sont Staff/OWNER, tenant-scoped. Les réponses d'onboarding portent un `ETag`
quoté; une version concurrente produit `ONBOARDING_VERSION_CONFLICT`. Aucun changement d'étape ne
publie implicitement. Dès `PUBLICATION_RESERVED`, PATCH et matérialisation de ressources répondent
`ONBOARDING_PUBLICATION_IN_PROGRESS`. Le hash du snapshot et les IDs exacts sont revalidés contre
les ressources réelles à chaque reprise, y compris par un autre Owner.

## Gouvernance CRM FID-48

`POST /tenants/{tenantId}/memberships/search` remplace la recherche d'email par query string :
corps identique aux filtres de liste (`search`, `status`, `limit`, `cursor`). Le GET existant
conserve liste/statut/recherche UUID, mais refuse désormais les emails ; les anciens curseurs
contenant un scope lisible sont invalidés. Les clients doivent régénérer le curseur et utiliser
le POST pour toute recherche email. C'est un durcissement de confidentialité explicite.

Sous `/tenants/{tenantId}/crm` : GET `policy`, GET/POST `exports`, GET `exports/{id}`,
GET `exports/{id}/download`, GET `audit`. POST exige `Idempotency-Key` UUID et une source
`MEMBERSHIP`/membershipId ou `SEGMENT`/segmentId/segmentVersion ; retourne202 QUEUED.
La version/DSL du segment est figée ; les données et fenêtres sont recalculées au téléchargement.
GET download répond409 avant READY,410 à l'expiration,403 après changement d'accès,
422 si l'audience dépasse la borne, sans export partiel. La liste et l'audit sont paginés
par date+UUID ; `asOf` représente la lecture courante de chaque page, sans snapshot inter-pages.
La lecture du journal Owner n'autorise pas le téléchargement des jobs des autres Staff.
Les problèmes ne réémettent jamais query strings ou valeurs de chemin dans `instance`.

## Annuaire public — FID-73

`POST /public/directory/search` et `GET /public/directory/stores/{storeId}` sont anonymes et
sans cache. La projection exige opt-in tenant ET store, statuts actifs, programme applicable et
politique horaire courante. POST accepte nom (`query`), ville, catégorie, tenant, pagination et
`nearby` avec coordonnées bornées, rayon1–200km et `consent:true`. Aucun Customer/CRM.
Le curseur distance/UUID est lié aux critères ; `asOf` date la lecture, sans snapshot inter-pages.

Owner actif : GET/PUT `/tenants/{tenantId}/directory`, PUT `.../stores/{storeId}`.
La version0 signifie absence de configuration ; conflit412, saisie invalide422, accès403,
magasin absent404. Chaque écriture acceptée incrémente la version et audite ses métadonnées.
Le deep link `fideleo://discover/{tenantId}` ouvre une confirmation après authentification ;
il ne crée aucune adhésion.

## FID-80 — caisses activées par lien ou code (ADR-015, accepté)

`POST /v1/tenants/{tenantId}/stores/{storeId}/terminals` (OWNER, `staff.manage`, session revalidée)
crée une caisse et renvoie une seule fois `activationToken` (lien, à placer dans le fragment `#`)
et `activationCode` (`XXXX-XXXX`), valables 24 h. `GET` sur la même ressource liste les caisses sans
aucun secret ; `POST /v1/tenants/{tenantId}/store-terminals/{terminalId}/revocation` révoque.
`POST /v1/terminal-activations` est public : il consomme le lien ou le code et renvoie une seule
fois l'identifiant `fdt_…`. Envoyé en `Authorization: Bearer`, cet identifiant donne sur les routes
Staff l'identité technique `fideleo-terminal`, CASHIER limitée à son magasin ; il est refusé sur
toute route Customer et perd tout effet dès la révocation.

## FID-81 — inscription commerçant en libre-service (ADR-016, accepté)

`POST /business/signup` (session Staff WorkOS, sans `X-Tenant-Id`) crée en une transaction
l'enseigne (`fr-MA`, `#00838F`, identifiant `nom-xxxxxx`), la StaffMembership OWNER de l'appelant,
le profil commerce (`activity` parmi 8 métiers, `city`, `district` facultatif, `whatsappPhone`
marocain normalisé `+212…`) et l'audit `tenant.created`. 422 `VALIDATION_FAILED` sur un champ
invalide, 409 `TENANT_SLUG_CONFLICT` (rare : réessayer), 403 pour une identité de caisse.
`GET /business/signup` liste les enseignes dont l'appelant est Owner, créées par l'inscription et
encore sans magasin actif, pour reprendre le parcours. Magasin, programme, récompense et
publication passent ensuite par `/business/onboarding`.

## FID-83 — console superadmin, offres et abonnements (ADR-017, accepté)

Routes `/platform/*`, session Staff WorkOS dont l'identifiant figure dans
`FIDELEO_PLATFORM_OPERATORS` (sinon 403 `PLATFORM_ACCESS_DENIED`, caisse comprise). Sans
`X-Tenant-Id`. `GET /platform/me`, `GET /platform/overview` (agrégats du réseau, revenu mensuel
équivalent), `GET /platform/merchants` (nom, métier, ville, offre, statut lu, clients actifs, dernier
passage ; aucune donnée de client). `GET /platform/catalog`, `POST /platform/plans`,
`PUT /platform/plans/{planId}`, `PUT /platform/settings` : écritures avec `expectedVersion`
(409 `PLATFORM_VERSION_CONFLICT` si périmée) ; une offre publiée a un prix. Abonnement :
`GET|PUT /platform/merchants/{tenantId}/subscription` (prix figé quand l'offre ou la durée change).
Règlements reçus hors Fideleo : `POST /platform/merchants/{tenantId}/payments` (montant en dirhams,
`VIREMENT | ESPECES | AUTRE`, référence, date de réception ; prolonge la période payée d'une durée)
et `POST …/payments/{paymentId}/cancel` (annulation tracée, jamais de suppression). Chaque écriture
ajoute un `platform_audit_event`.

## FID-85 — retrait en caisse avec la carte Wallet (ADR-018, accepté)

La console de caisse envoie un code de carte `FDC1-…` à `POST /business/wallet-card-resolutions`.
`POST /tenants/{tenantId}/stores/{storeId}/redemptions/counter` (Staff, `rewards.fulfill`,
`Idempotency-Key`) prend `{ resolutionId, withdrawalCode }` : la lecture de carte faite par le même
poste dans les 3 minutes et le code à 4 chiffres affiché sur la carte Wallet. Il réserve et remet la
récompense affichée sur la carte et renvoie la Redemption `FULFILLED`. Refus : 409
`REDEMPTION_COUNTER_READING_INVALID` (lecture expirée, déjà utilisée ou d'un autre poste),
`REDEMPTION_COUNTER_CODE_INVALID`, `REDEMPTION_COUNTER_NO_REWARD`, erreurs de stock ou de solde
habituelles ; 429 `REDEMPTION_COUNTER_CODE_LOCKED` après 5 codes faux (15 minutes).

## FID-86 — lien d'avis Google par magasin (avenant ADR-014 §8, accepté)

`Store` expose `googleReviewUrl` (chaîne ou `null`). `PATCH /tenants/{tenantId}/stores/{storeId}`
l'accepte avec `If-Match` ; `null` ou une chaîne vide le retire. Un lien qui n'est pas en https vers
un hôte Google est refusé en 422 `STORE_INVALID`. La carte Wallet du membre affiche ce lien après
sa première visite acceptée, pour le magasin de sa dernière visite. Aucun point ni récompense n'est
lié à un avis (RG-13).

## FID-87 — résultats du commerçant (ADR-019, accepté)

`GET /tenants/{tenantId}/results?from=AAAA-MM-JJ&to=AAAA-MM-JJ[&storeId=…]` (Staff,
`results.read` : OWNER, MANAGER, ANALYST). Jours locaux inclus, 92 au plus. Renvoie `visits`,
`activeMembers`, `returningMembers`, `returnRate` (ou `null`), `newMembers`, `rewardsFulfilled`,
`daily[]` et `asOf`. Sans `storeId`, accès « tous magasins » requis (403 sinon). Refus : 422
`RESULTS_PERIOD_INVALID` ou `VALIDATION_FAILED`, 404 `RESULTS_STORE_NOT_FOUND`.

`GET /tenants/{tenantId}/results/analytics` (mêmes paramètres et permission, ADR-019 §6) renvoie
`returnCohort` (cohorte dont les 30 jours sont écoulés) et `stores`, une ligne par magasin autorisé.

## FID-114 — apparence de la carte Wallet (ADR-026, accepté)

`GET|PUT /tenants/{tenantId}/wallet-card-design` (Staff, `stores.manage` avec accès à tous les magasins) lit et
enregistre l'apparence de la carte Wallet (FID-114, ADR-026) : couleurs, style du nom, motif, tampon et logo PNG en
base64. `GET /public/wallet-card-images/{tenantId}/{version}/{file}` sert les images publiques de la carte, sans donnée
de client ; le site les expose sous `/images-carte/...`.

## FID-88 — relances Wallet automatiques (ADR-020, accepté)

`GET|PUT /tenants/{tenantId}/wallet-reminders` (Staff, `reminders.manage` : OWNER, MANAGER,
MARKETING, accès « tous magasins »). Corps du `PUT` (strict) : `welcomeEnabled`,
`rewardReadyEnabled`, `winbackEnabled`, `winbackDays` (14 à 180). Réponse : `settings`,
`previews[]` (texte de chaque relance pour ce commerce) et `sentLast30Days`. Réglages par défaut
tant que rien n'est enregistré (tout activé, 30 jours). Refus : 422 `VALIDATION_FAILED`, 403.
Les relances partent du worker sur Google Wallet (`addMessage`, `TEXT_AND_NOTIFY`).

Étape 2 (avenant ADR-020 §8, accepté), sans rupture du contrat v1 : `birthdayEnabled` s'ajoute
aux réglages (facultatif dans le `PUT`, absent = inchangé), `birthdayPreview` à la réponse et
`birthday` à `sentLast30Days` ; `previews[]` garde ses trois types. Consentement `WALLET`
(`wallet-marketing-v1`) sur un endpoint dédié `PUT /me/memberships/{membershipId}/wallet-consent`
(corps `{ decision, policyVersion }`) ; les endpoints de consentement existants restent sur EMAIL
et l'export ajoute `walletConsentHistory`.
`PUT /me/memberships/{membershipId}/birthday` (Customer) : corps strict `{ month, day }` (jamais
l'année) ; 200 avec la date, 404 `MEMBERSHIP_NOT_FOUND`, 409 `BIRTHDAY_CONSENT_REQUIRED` sans
consentement WALLET accordé, 422 `VALIDATION_FAILED` (jour impossible). Aucune lecture : la date
n'est utilisée que par le worker et disparaît au retrait du consentement ou à la fermeture.

## FID-89 — message du commerçant sur la carte Wallet (ADR-021, accepté)

`GET|POST /tenants/{tenantId}/wallet-messages` (Staff, `reminders.manage`, accès « tous
magasins »). `GET` : `audience` (cartes Google actives avec consentement WALLET), `nextAllowedAt`
(null si un message peut partir), `items[]` (10 derniers : titre, texte, date, `recipients`,
`delivered`). `POST` (corps strict `{ header, body }`, 40 et 200 caractères) : 201 avec le même
état ; 409 `WALLET_MESSAGE_TOO_SOON` (un message ces 7 derniers jours) ou
`WALLET_MESSAGE_NO_AUDIENCE` (aucun client consentant, rien n'est enregistré) ; 422
`VALIDATION_FAILED` ; 403. Envoi par le worker des relances (plafonds RG-12 par carte).

## FID-90 — pages client et carte Wallet en arabe (ADR-022, accepté)

Aucun endpoint nouveau. `PUT /me/memberships/{membershipId}/wallet-consent` accepte en plus la
version `wallet-marketing-v1-ar` (texte arabe du même consentement WALLET) : la preuve garde le
texte réellement affiché. Les objets Google Wallet et les messages `addMessage` portent une
traduction arabe (`localizedHeader`, `localizedBody`, `localizedLabel`, `localizedDescription`).

## FID-106 — pages client et carte Wallet en darija (ADR-024, accepté)

Aucun endpoint nouveau. `PUT /me/memberships/{membershipId}/wallet-consent` accepte en plus la
version `wallet-marketing-v1-ary` (texte darija du même consentement WALLET). Les objets Google
Wallet et les messages `addMessage` portent une seconde traduction, sous le code `ar-MA`.

## FID-91 — carte Apple Wallet via Passinstance (ADR-014 §9, accepté)

`POST /me/memberships/{membershipId}/wallet-card` renvoie en plus `appleWalletSaveUrl` (facultatif,
null tant qu'Apple Wallet n'est pas configuré) : lien https chez Passinstance pour ajouter la carte
à Apple Wallet. Aucun autre endpoint ne change.

## FID-107 — liste de clients à inviter (ADR-025, accepté)

Staff, `memberships.manage`, accès « tous magasins » (propriétaire, managers).
`GET /tenants/{tenantId}/customer-contacts?status=PENDING|INVITED|OPTED_OUT&cursor=` : `enabled`,
`counts`, 50 contacts par page dans l'ordre du fichier. `POST …/customer-contacts/imports` (corps strict
`{ attestationVersion, contacts: [{ name, phone }] }`, 500 au plus) : 201 avec `added`, `alreadyKnown`,
`optedOut` ; un numéro déjà connu n'est jamais ajouté deux fois. `PATCH …/customer-contacts/{contactId}`
(`{ status }`) : `OPTED_OUT` est définitif et efface le nom. `DELETE …/{contactId}` et `DELETE
…/customer-contacts` : 204, les refus sont gardés. Erreurs : 409 `CUSTOMER_IMPORT_DISABLED` (import et
invitations fermés, valeur par défaut), 409 `CUSTOMER_CONTACT_LIMIT_REACHED` (5 000 par commerce), 404
`CUSTOMER_CONTACT_NOT_FOUND`, 422 `VALIDATION_FAILED`. Aucun envoi par Fideleo ; suppression après 90
jours par le worker.
