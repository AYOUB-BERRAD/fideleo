# 04 — Domain Model et invariants

## Langage commun
| Agrégat | Sens | Invariant principal |
|---|---|---|
| Customer | Personne reconnue au niveau Fideleo | Identité globale indépendante de tout commerçant |
| Tenant | Commerçant / enseigne propriétaire des programmes et données | Aucun partage implicite avec d’autres tenants |
| Store | Point de vente d’un tenant | Ne change pas de tenant par simple update |
| Membership | Relation consentie Customer ↔ Tenant | UNIQUE(tenant_id, customer_id) |
| ConsentDecision | Réponse marketing d'une Membership pour un canal | Append-only ; texte/version/source et séquence conservés |
| CustomerQrToken | Jeton éphémère du Customer global | Opaque, haché, révoqué/remplacé et consommable une seule fois |
| QrOperationContext | Résolution temporaire dans un tenant/store | Ne crée aucune Membership et n'autorise aucun gain |
| LoyaltyProgram / ProgramVersion | Politique de fidélité et version publiée | Une version publiée n’est plus éditable |
| Activity | Visite ou observation POS validée | Identité source unique et version de règle figée |
| LoyaltyAccount | Unités d’un membre dans un programme | Une unité POINTS ou VISITS, jamais devise ; balance projetée depuis le ledger |
| LedgerEntry | Mouvement comptable interne CREDIT ou DEBIT | Append-only ; quantité signée et `source_key` stable |
| PointLot / LedgerAllocation | Projection FIFO d'un CREDIT et consommation par DEBIT | Un lot immutable par CREDIT ; allocations positives et bornées |
| LoyaltyHold | Réservation interne temporaire d'unités | Protège `[created_at,expires_at)` sans remplacer le ledger |
| Reward / RewardVersion / RewardStoreStock | Identité d’un avantage, contenu versionné et stock physique par magasin | Historique protégé ; stock indépendant des versions |
| RewardGrant | Droit individuel à une RewardVersion figée | Une source métier durable n'attribue qu'un droit |
| Redemption | Réservation puis remise d’un avantage | Une seule confirmation réussie |
| TierAssignment | Niveau d’un membre dans une période | Historique explicable et reconstituable |
| ChallengeProgress | Progression vers un objectif daté | Une contribution par activité et objectif |
| StreakPeriod | Succès d’une période dans un calendrier | Une ligne par membre/règle/période |
| Campaign | Exécution marketing sur audience figée | Consentement recontrôlé à l’envoi |
| Automation | Règle trigger/filter/action bornée | Pas de boucle ni effets illimités |
| ChurnScore | Indicateur explicable de risque | As_of, version, facteurs ; UNKNOWN si insuffisant |

## Machine d’états des opérations
Membership : active ↔ suspended ; active/suspended → closed ; réactivation Customer explicite conserve
la même ligne et le même identifiant. `created_at`, `suspended_at`, `closed_at` et `reactivated_at`
distinguent l'origine de la relation et ses derniers jalons; un join répété ne lève jamais une
suspension Business.
ProgramVersion : DRAFT → PUBLISHED → RETIRED. Seul DRAFT est éditable. Publier sous verrou du
LoyaltyProgram retire atomiquement l'éventuelle version publiée, sans modifier son mode, son fuseau,
sa date effective ni ses règles historiques. La précondition optimiste compare le numéro métier de
la version publiée observée, et non `updated_at`.
Activity : received → accepted ou rejected ; accepted → partially_reversed ou reversed via événements et écritures de compensation.
Redemption : reserved → fulfilled, cancelled ou expired. Les trois états terminaux sont mutuellement exclusifs. Un retour après fulfilled ouvre un rapprochement ; il n’efface pas l’action.

FID-37 matérialise `FULFILLED` sous verrou après contrôle du nonce, du tenant, du magasin et de la
permission Staff. Le DEBIT payant consomme les lots déjà protégés par la hold; le coût nul ne crée
aucune écriture comptable. Une expiration atteinte pendant l'attente des verrous gagne sans remise.
Campaign : draft → approved → scheduled → running → completed ; pause/cancel bloquent les nouveaux envois, pas ceux déjà acceptés par le fournisseur.
AutomationVersion : draft → active → paused → retired. Chaque run fige la version.

## Événements métier
CustomerRegistered v1 ; MembershipJoined v1 ; ConsentDecisionRecorded v1 ; ActivityAccepted v1 ;
`loyalty.adjusted` v1 ; `loyalty.expired` v1 ; LoyaltyEntryPosted v1 ; `reward.granted` v1 ; RedemptionReserved v1 ;
RedemptionFulfilled v1 ; TierChanged v1 ; ChallengeCompleted v1 ; StreakChanged v1 ; CampaignApproved
v1 ; CommunicationRequested v1.
Enveloppe : event_id UUID, type, schema_version, tenant_id (sauf identité), aggregate_type/id/version, occurred_at, recorded_at, correlation_id, causation_id, actor_ref, payload minimal. Aucune adresse email ou téléphone par défaut. Les payloads sont validés à l’entrée du consommateur.
Un changement d’état métier et l’événement associé sont atomiques. Un événement bonus ne se qualifie pas automatiquement comme nouvelle visite. L’ordre par agrégat s’appuie sur aggregate_version ; les projections ignorent les versions appliquées ou reconstruisent une séquence lacunaire.

## Frontière identité / CRM
Le client peut lire ses memberships via un endpoint « me ». Le personnel ne peut lire que les membres de son tenant et les champs consentis nécessaires. Le QR est résolu côté serveur sans exposer l’UUID global au personnel ; il retourne membership_id et profil minimal, ou un parcours de consentement client.
Les coordonnées vérifiées servent à l’identité ; les préférences et autorisations marketing sont tenant-scoped. Une adresse seule ne donne jamais accès à la liste des enseignes fréquentées. Les notes Business restent propres au tenant, avec auteurs et audit.

Le QR Customer est global mais ne transporte aucune identité : 24 octets CSPRNG encodés en base64url
sans padding. Une résolution autorisée consomme le token puis crée un `QrOperationContext` de trois
minutes lié côté serveur au tenant, store, staff, Customer et à l'éventuelle Membership de ce seul
tenant. Le résultat Business contient uniquement `resolutionId`, l'état borné, `membershipId` et son
statut lorsqu'ils existent, et l'expiration du contexte. Il ne modifie aucun lifecycle Membership.

Le canal marketing V1 est `EMAIL`; les décisions explicites sont `GRANTED` et `DENIED`. La vérité
est l'historique `consent_decision`, jamais une colonne mutable sur Customer ou Membership. Chaque
réponse snapshotte le texte canonique et sa version, avec la source `CUSTOMER_APP`. Une séquence
monotone par Membership et canal, allouée sous verrou de la Membership, définit l'ordre total. Une
Membership `CLOSED` conserve cet historique mais refuse une nouvelle décision jusqu'au rejoin.

## Droits Customer V1

La fermeture du Customer global et l'effacement sont deux opérations distinctes. `CLOSED` rend le
Customer non opérationnel sans supprimer ses Memberships ni ses décisions de consentement.
L'effacement conserve le même UUID opaque et remplace irréversiblement les PII applicatives directes
(`provider`, `subject`, `verified_email`) par une identité technique déterministe non routable sous
`example.invalid`. Le profil Business retourne alors `verifiedEmail: null`; une Membership peut
rester référencée, mais aucune activation, nouvelle décision marketing, émission QR ou communication
marketing n'est autorisée pour un Customer CLOSED.

Le journal d'effacement global est append-only et ne porte que l'UUID Customer, une version, un type
d'événement et une date. Les futurs historiques transactionnels devront référencer ce même UUID sans
dépendre d'une PII; aucun ledger n'est créé par FID-27.

## FID-28 — programmes versionnés

Un tenant possède au plus un `LoyaltyProgram` V1 ACTIVE, garanti en PostgreSQL. Chaque
`ProgramVersion` choisit exactement `POINTS` ou `VISITS`; FID-28 stocke `expires_after_days` à `NULL`
et n'applique aucune expiration, retour, dette ou allocation, car ADR-006 reste proposé.

Le moteur V1 est volontairement minimal : trigger unique `QUALIFYING_ACTIVITY`, règle
`FIXED_POINTS { units }` uniquement pour POINTS et règle `FIXED_VISIT` uniquement pour VISITS. Le
preview ordonne par priorité puis identifiant, additionne des unités entières, explique chaque règle
appliquée et ne crée aucune Activity, aucun compte ni ledger. FID-28 configure seulement le snapshot
que les tickets ultérieurs référenceront par `program_version_id`.

## FID-30 — comptes et ledger

Une Membership possède au plus un `LoyaltyAccount` par programme. Son unité est `POINTS` ou
`VISITS` et doit correspondre à la version publiée lors de la création du compte. `balance` et
`version` sont des projections `bigint`; le ledger reste la vérité et un rebuild ops peut recalculer
le solde sans modifier les écritures ni la version.

Le vocabulaire FID-30 est volontairement limité à `CREDIT` (quantité strictement positive) et
`DEBIT` (quantité strictement négative). Il s'agit d'une primitive interne sans endpoint de posting
Staff et sans règle de solde négatif. Chaque écriture porte une `source_key` locale stable, unique
par compte. Un replay strictement identique retourne l'écriture existante; le même identifiant avec
un contenu différent est refusé. Cette garantie locale ne remplace pas l'idempotence distribuée de
FID-31.

FID-30 ne crée aucune Activity, lot, allocation, expiration, compensation métier, retour, dette,
reward ou redemption. ADR-006 reste proposé.

## FID-29 — activités et gains

Une `Activity` V1 distingue exactement `VISIT`/`STAFF` et `PURCHASE`/`POS`. Une Activity acceptée
fige son `program_version_id`, son unité et sa quantité gagnée; elle est ensuite immutable. Les
états réservés sont `RECEIVED`, `ACCEPTED` et `REJECTED`, mais la commande atomique ne persiste que
le résultat terminal `ACCEPTED`.

Le calcul appelle le moteur FID-28 sur le snapshot publié applicable à `occurred_at` :
`FIXED_POINTS` en mode POINTS et `FIXED_VISIT` en mode VISITS, trigger unique
`QUALIFYING_ACTIVITY`. Le montant POS en unités mineures et sa devise sont des observations
historiques; aucune règle V1 ne les utilise, aucun arrondi ou FX n'est appliqué. Un replay explicatif
relit la version figée, y compris RETIRED, sans nouvelle écriture ledger.

L'identité durable `(tenant_id,source,source_ref)` est distincte de l'`Idempotency-Key` HTTP. Une
source identique relit le résultat déjà commité; un contenu différent est un conflit. Activity,
ensure du compte, CREDIT ledger et `activity.accepted` v1 sont validés dans une transaction
PostgreSQL unique. FID-29 n’ajoutait encore aucun retour, dette, lot, allocation ou expiration.

## FID-32 — retours, corrections et dette

Une `ActivityReversal` append-only représente exclusivement un `RETURN` ou une `CORRECTION` lié à
une Activity `ACCEPTED`. Sa quantité métier est un bigint strictement positif; son écriture ledger
est un `DEBIT` de quantité opposée avec `source_key=adjustment:<reversalId>`. L’Activity et son CREDIT
initial restent immuables. Les compensations cumulées sont sérialisées sous verrou compte puis
Activity et ne dépassent jamais `earned_quantity`.

La position canonique est dérivée de `loyalty_account.balance` : `available=max(balance,0)` et
`debt=max(-balance,0)`. `assertSpendable` refuse toute quantité non positive, toute dépense en dette
et toute quantité supérieure au disponible. FID-32 ne crée ni redemption, ni hold, ni lot/FIFO,
allocation ou expiration; FID-33 reste responsable de ces mécanismes.

## FID-33 — FIFO, holds et expiration

Chaque CREDIT crée dans la même transaction un `PointLot` immutable, pour POINTS comme VISITS.
L'expiration du lot est soit absente, soit exactement
`credit.occurred_at + expires_after_days * interval '1 day'` depuis la ProgramVersion historique de
l'Activity. Il s'agit d'une durée UTC écoulée, jamais d'une fin de journée locale.

Les DEBITs consomment les lots selon `expires_at ASC NULLS LAST`, puis `created_at`, puis `id`. Un
DEBIT ordinaire est entièrement alloué et ne crée jamais de dette. Un ajustement FID-32 alloue ce
qui reste et peut conserver un reliquat de dette ; les CREDITs suivants l'absorbent avant de devenir
disponibles. Le ledger reste la seule vérité comptable : `balance=SUM(ledger_entry.quantity)`.

Une `LoyaltyHold` interne réserve une quantité sur `[created_at,expires_at)`. À la borne exacte elle
ne protège plus rien. `available=max(0,balance-activeHolds)` et `debt=max(0,-balance)`. La création
d'une dépense ou hold est refusée tant qu'une dette existe. Les holds n'exposent aucun endpoint et
ne constituent pas une Redemption.

L'expiration produit des tranches idempotentes `expiration:<lotId>:<cumulativeExpiredBefore>` : une
partie couverte par une hold est reportée, puis expirée après la fin de la hold. Chaque tranche écrit
DEBIT, allocation et `loyalty.expired` v1 atomiquement. L'ordre de verrouillage est compte → lots
FIFO → holds/allocations ; un reversal conserve compte → Activity → lots. La reconstruction ops ne
réécrit jamais le ledger et refuse les contradictions.

## FID-34 — catalogue, versions et stocks

`Reward` est l'identité stable d'un avantage dans le programme d'un tenant. `RewardVersion` suit
`DRAFT → PUBLISHED → RETIRED`; seul le DRAFT est éditable. Une publication retire atomiquement la
version précédente et ne recrée ni ne déplace le stock physique. Le coût est un entier `bigint`
non négatif dans l'unité du programme (`POINTS` ou `VISITS`). Un coût nul est valide : il prépare
une récompense sans débit futur, sans construire la redemption dans FID-34. Les conditions V1 sont
fermées et déclaratives : `ALWAYS` ou `TERMS { summary }`.

`RewardStoreStock` est unique par `(tenant,reward,store)`. `BOUNDED` porte un stock physique restant
et une quantité réservée, avec `0 <= reserved <= remaining`; le disponible vaut
`remaining-reserved`. `UNLIMITED` porte explicitement `remaining=NULL`. L'absence de ligne signifie
« magasin non configuré », distinct de zéro et d'illimité. La quantité réservée prépare FID-36 mais
FID-34 n'expose aucun chemin public permettant de la modifier.

Les mutations sont idempotentes, auditées et accompagnées atomiquement de `reward.changed` v1 ou
`reward.stock-updated` v1. Elles verrouillent la récompense puis le stock ciblé; le futur parcours
ADR-007 conservera l'ordre global compte → lots → stock → redemption.

## FID-35 — droits individuels à récompense

`RewardGrant` rattache définitivement une Membership à une `RewardVersion` publiée précise. Son
identité métier durable est `(tenant,membership,source_type,source_ref)` : un replay de même contenu
retourne le même droit, tandis qu'une autre version ou d'autres dates produisent un conflit. Une
nouvelle clé d'idempotence technique ne contourne pas cette unicité. La publication ultérieure
d'une nouvelle version, le retrait de la version visée ou l'échéance du droit ne modifient jamais
le grant historique.

V1 ne persiste que l'état `ACTIVE`; la validité temporelle est dérivée à l'instant demandé :
`NOT_YET_VALID` avant `granted_at`, `VALID` sur `[granted_at,expires_at)` et `EXPIRED` dès
`now >= expires_at`. `expires_at=NULL` signifie sans échéance. Le garde réutilisable vérifie aussi
le tenant et la Membership attendus, mais ne réserve ni unités ni stock.

Une Redemption `FULFILLED` consomme définitivement le droit. Une Redemption `CANCELLED` ou
`EXPIRED` ne le consomme pas et le grant peut être réservé à nouveau s'il reste temporellement
valide. La validité temporelle et la consommation sont deux dimensions distinctes dans C10.

L'attribution interne écrit atomiquement le grant immutable, l'audit et `reward.granted` v1. Aucun
producteur tiers/challenge automatique ni endpoint d'attribution Customer/Staff n'est livré. Elle
ne crée aucun ledger, lot, `loyalty_hold` ou mouvement de stock et ne rend pas la Reward gratuite.
La lecture C10 est une projection Customer étroite par propriété du grant : elle peut restituer sa
version devenue RETIRED sans élargir la policy générale du catalogue aux historiques ou aux DRAFTs.

## FID-42 — niveaux de fidélité historisés

Une `TierDefinition` appartient au tenant et à une `ProgramVersion`. Son rang est compris entre 1
et la borne PostgreSQL `int4` 2147483647, son seuil entre 0 et la borne `bigint`
9223372036854775807, son nom est non vide, sa fenêtre vaut exactement 365 jours et ses seuils sont
strictement croissants par rang.
Seul un DRAFT est configurable ; publication et retrait figent définitivement les définitions. Une
version sans tiers reste valide et aucun Bronze implicite n'est créé.

À `asOf`, les unités qualifiantes sont la somme des contributions nettes des `Activity ACCEPTED`
dont `occurred_at` appartient à la fenêtre inclusive `[asOf - 365 jours, asOf]`. Chaque contribution
vaut `max(earned_quantity - somme(RETURN/CORRECTION applicables), 0)`. Les débits de Reward, les
expirations et le solde du compte n'interviennent jamais. Le tier courant est le plus haut seuil
atteint dans la ProgramVersion applicable.

Un changement ferme l'ancienne `TierAssignment` et ouvre la nouvelle au même instant, sans effacer
l'historique. La réévaluation identique ne produit aucune écriture. PostgreSQL verrouille d'abord la
Membership, puis la version/définitions et l'assignment actif ; un index partiel interdit deux tiers
actifs pour le même Membership/programme. L'assignment, `tier.changed` v1 et les éventuels
`RewardGrant` d'entrée sont atomiques. Le benefit V1 est volontairement limité à
`REWARD_GRANT { rewardVersionId, expiresAfterDays }`; il ne modifie ni ledger ni stock et un
downgrade ne révoque jamais un grant historique. La RewardVersion est une promesse figée : une
version devenue `RETIRED` après publication du tier reste attribuable par la primitive interne
`TIER`, sans assouplir FID-35 pour les autres sources. Elle doit appartenir au même programme et
avoir été publiée. Une Reward encore référencée par un tier `PUBLISHED` ne peut pas être archivée.
Les benefits de tier sont attribués uniquement lorsque la Membership est `ACTIVE` à l'instant de la
transition. Une Membership `SUSPENDED` ou `CLOSED` conserve une projection et un historique de tier
cohérents, mais ne reçoit aucun nouveau RewardGrant ; une Activity ou un RETURN englobant n'est pas
annulé pour ce seul motif. La primitive de grant vérifie elle-même ce statut en défense en profondeur.

Chaque réévaluation matérialise la prochaine sortie d'Activity à
`occurred_at + 365 jours + 1 microseconde`, conséquence de la borne inclusive. Le worker traite ces
échéances indexées par lots ; il ne scanne pas les Activities à chaque boucle. Deux workers
verrouillent d'abord la Membership, et une réévaluation sans transition n'émet aucun événement.
Chaque publication de ProgramVersion réinitialise aussi le parcours borné, y compris lorsque la
nouvelle version ne contient aucun tier : l'ancien assignment est alors fermé, `tier.changed` est
émis une fois et aucun Bronze implicite n'est créé.

## FID-43 — challenges datés

Un `Challenge` appartient à une `ProgramVersion` et devient immutable avec elle. Sa période est
semi-ouverte `[startsAt, endsAt)` et s'évalue exclusivement sur `Activity.occurredAt`. Seules les
`Activity ACCEPTED` contribuent : un bonus challenge est un CREDIT ledger identifié par
`challenge:<progressId>:bonus` et ne crée jamais une Activity, donc aucune qualification récursive.

La contrainte unique `(ChallengeProgress, Activity)` et le verrou de la progression rendent la
contribution et la completion idempotentes sous retry et concurrence. La première transition au
seuil historise `completedAt`, émet exactement un `challenge.completed`, puis crée au plus un bonus
et un `RewardGrant` figé. Les benefits de challenge sont accordés uniquement lorsque la Membership
est `ACTIVE` au moment de la transition ; la primitive de grant refait ce contrôle en profondeur.

Chaque `RETURN`/`CORRECTION` ajoute une contribution de compensation, sans réécrire les faits
précédents et sans rendre la progression négative. Une completion passée reste explicable ; si la
progression repasse sous le seuil, `disqualifiedAt` est conservé. Le `RewardGrant` challenge non
fulfilled devient `REVOKED` via un fait append-only et ne peut plus être réservé ni fulfilled. Une
Redemption déjà `FULFILLED` reste acquise. Le bonus historique n'est pas repris, afin qu'une
compensation métier ne rollback jamais faute d'unités disponibles.

## FID-44 — streaks en calendrier local

Une `StreakRule` appartient à une `ProgramVersion` et fige son fuseau IANA. Une période `DAILY`
est une date civile `[00:00 locale, 00:00 locale suivante)` ; une période `WEEKLY` commence le lundi
local. Les bornes sont converties en instants par PostgreSQL avec la base IANA : un jour DST peut
donc durer 23 ou 25 heures. `Activity.occurred_at` choisit la période et la version historique ;
`Activity.received_at` ne sert qu'à la tolérance de retard.

Une Activity reçue au plus 48 heures après la fin réelle de sa période contribue automatiquement.
Au-delà, une `StreakLateReview` append-only `PENDING` est conservée et exposée, sans modifier période,
bonus ou outbox. Aucun cron ne ferme les jours : la lecture dérive la période courante et les ruptures
depuis les périodes locales indexées. Après un changement de ProgramVersion, les revues encore
PENDING des versions retirées restent exposées séparément de la projection courante.

Une contrainte unique matérialise au plus une `StreakPeriod` par règle, Membership et clé civile.
Les contributions Activity/RETURN restent append-only ; la période vaut succès si au moins une
contribution nette subsiste. Une réévaluation sérialisée recalcule les séries par succession de dates
locales, jamais par écarts de secondes, et `streak.changed` accompagne atomiquement chaque changement
effectif. Le seuil est décidé une seule fois par série et son bonus utilise la source ledger durable
`streak:<completionId>:bonus`. Une rupture permet une nouvelle attribution sur une nouvelle série,
mais replay, arrivée désordonnée et recalcul ne doublent jamais la décision existante.

Le bonus est un CREDIT append-only, ne crée aucune Activity et ne peut donc redéclencher challenge ou
streak. Il n'est accordé que si la Membership est `ACTIVE` à la transition ; les RETURN/CORRECTION
restent applicables après suspension ou fermeture et ne rollback pas l'opération englobante. Un bonus
historique n'est pas supprimé lors d'une correction ultérieure, conformément à RG-09.

## FID-55 — port POS provider-neutral

Le port entrant POS V1 transporte exactement trois observations externes : `SaleObserved`,
`VisitObserved` et `SaleReversed`. Elles portent une version de schéma, une identité d'événement,
une référence magasin externe, un instant avec offset et un payload fermé. Les références vente,
visite, retour et membre sont opaques; `externalMemberRef` n'est jamais une preuve de Membership.
Les montants vente/retour sont des unités mineures positives, lossless en chaînes décimales bigint,
avec devise ISO-4217 explicite. Ils décrivent le système source et n'ont aucune valeur de wallet.

Ces observations entrantes ne sont pas ajoutées au registre des événements métier/outbox Fideleo et
n'entraînent aucune Activity, écriture ledger, Membership ou rapprochement dans FID-55.
`SaleReversed` décrit un retour complet ou partiel observé; il n'exécute aucun remboursement. Le
transport signé et l'inbox durable appartiennent à FID-56, le mapping et les retours orphelins ou
désordonnés à FID-57, et tout adaptateur fournisseur réel à FID-58.

FID-57 transforme une observation durable uniquement après résolution explicite de
`externalStoreRef` et `externalMemberRef`. Une vente devient `POS/PURCHASE`, une visite
`POS/VISIT`; leur identité métier combine connexion et référence externe, pas le seul `eventId`.
Un retour intégral retrouve l'Activity par `saleRef` et produit un `RETURN` FID-32. Un retour reçu
avant sa vente attend puis est rejoué. Les retours partiels, excédentaires ou incohérents restent en
rapprochement explicite : aucun prorata Loyalty n'est inventé.


Source Confluence : https://qliktable.atlassian.net/wiki/spaces/FID/pages/3407899
