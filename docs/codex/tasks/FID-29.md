# FID-29 — US-016 Enregistrer une activité et calculer les gains

## Base de travail

- Jira : FID-29
- Epic : FID-4 — Moteur de fidélité et ledger
- Branche : `feature/FID-29-activity-earnings`
- Base attendue : `main@66e66be818de403c661c8a5bbc389ab84465f761`
- Dépendances bloquantes vérifiées Done : FID-26 / US-013, FID-28 / US-015, FID-30 / US-017, FID-31 / US-018.

## Sources de vérité à relire avant de coder

- `AGENTS.md`
- `docs/codex/README.md`
- `docs/backlog-ep-04.md`
- `docs/04-domain.md`
- `docs/05-data.md`
- `docs/07-api.md`
- `docs/erd-loyalty.md`
- `docs/codex/tasks/FID-28.md`
- `docs/codex/tasks/FID-30.md`
- `docs/codex/tasks/FID-31.md`
- `packages/domain/src/loyalty/program.ts`
- `packages/database/src/programs.ts`
- `packages/database/src/loyalty-ledger.ts`
- `packages/database/src/async-reliability.ts`
- `packages/domain/src/tenancy/staff-access.ts`
- `packages/contracts/src/index.ts`

## Objectif fonctionnel strict

US-016 enregistre une activité qualifiante provenant soit d'une visite Staff, soit d'une observation POS normalisée, fige la version de programme utilisée, calcule le gain avec les règles publiées FID-28, crédite exactement une fois le ledger FID-30 et produit l'événement durable via FID-31.

Critères backlog :

1. la même source répétée ne crédite qu'une seule fois ;
2. le calcul reste identique lorsqu'on rejoue la règle historique figée ;
3. une quantité POS ou une devise POS invalide est refusée.

Le résultat doit rester exact sous retries et concurrence.

## Hors scope explicite

Ne pas implémenter dans FID-29 :

- retours, corrections ou dettes de points (US-019) ;
- expiration, FIFO, lots ou allocations (US-020 / ADR-006) ;
- rewards/redemptions ;
- tiers/challenges/streaks ;
- campagnes ;
- vraie intégration fournisseur POS ou gestion de connexion POS complète ;
- webhook signé POS générique si son infrastructure n'existe pas encore ;
- paiement, wallet financier, carte bancaire ;
- Missions, Collections, Parrainage ;
- nouvelle sémantique de règle d'earning non publiée par FID-28.

ADR-006 reste proposé.

## Modèle Activity V1

Créer uniquement la migration suivante :

`0014_fid_29_activity_earnings.sql`

Ne modifier aucune migration `0001→0013`.

Créer `activity` tenant-owned conformément au modèle logique existant, au minimum :

- `id uuid` PK ;
- `tenant_id uuid` ;
- `membership_id uuid` ;
- `store_id uuid` ;
- `program_version_id uuid` ;
- `kind` fermé ;
- `source` fermé ;
- `source_ref text` ;
- `occurred_at timestamptz` ;
- `received_at timestamptz` ;
- `status` fermé ;
- `observed_minor bigint null` ;
- `currency text null` ;
- timestamps utiles si nécessaires.

Contraintes obligatoires :

- `UNIQUE(tenant_id,id)` ;
- `UNIQUE(tenant_id,source,source_ref)` ;
- FKs composites tenant-safe vers Membership, Store et ProgramVersion ;
- `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` ;
- policy Business : `fideleo_current_customer_id() IS NULL AND tenant_id = fideleo_current_tenant_id()` ;
- `tenant_id`/source identity immuables après création ;
- une Activity ACCEPTED est historique : aucune mutation arbitraire de sa version de programme, source, montant, devise ou résultat de qualification.

Ne crée pas `activity_reversal` dans ce ticket.

## Vocabulaire Activity

Garder le vocabulaire minimal et fermé. Le modèle doit distinguer au moins :

- origine Staff ;
- origine POS ;
- activité de visite ;
- observation d'achat POS si nécessaire pour porter montant/devise.

Ne duplique pas inutilement `kind` et `source`. Documente clairement leur rôle.

Le lifecycle V1 attendu est `RECEIVED -> ACCEPTED | REJECTED`. Aucun `PARTIALLY_REVERSED`/`REVERSED` n'est implémenté ici ; ces états appartiennent aux tickets de compensation ultérieurs.

## Validation Staff

La route Business canonique est :

`POST /v1/business/activities`

Utiliser la permission existante `loyalty.earn`.

Pour une activité Staff :

- bearer Staff obligatoire ;
- tenant sélectionné/revalidé selon le pattern existant ;
- store ACTIVE et dans le scope Staff ;
- OWNER/MANAGER/CASHIER autorisés via la matrice actuelle ;
- MARKETING/ANALYST refusés ;
- Membership doit appartenir au tenant et être opérationnelle pour gagner ;
- un `QrOperationContext`/`resolutionId` peut être utilisé si c'est le chemin B04 retenu, mais il doit être revalidé côté serveur et ne doit jamais permettre de gagner pour une Membership d'un autre tenant/store.

Ne prends jamais un Customer global libre dans le body pour accorder un gain.

## Validation POS V1

FID-29 ne construit pas encore l'intégration POS complète. Il doit néanmoins avoir un chemin applicatif/interne normalisé testable pour une source POS stable.

Une activité POS doit exiger une référence source longue durée stable. Le triplet `(tenant_id, source, source_ref)` est l'unicité métier durable et survit à l'expiration éventuelle d'une Idempotency-Key HTTP.

Pour une observation POS :

- `observed_minor` est un entier strictement positif sérialisé sans perte ;
- `currency` est obligatoire, normalisée en majuscules et doit être une devise ISO-4217 reconnue par la validation choisie ;
- pas de float monétaire ;
- pas de conversion FX ;
- pas de paiement/encaissement ;
- Staff visit : `observed_minor` et `currency` doivent être `NULL` sauf justification explicite.

Teste notamment : zéro, négatif, fractionnaire, overflow/non-lossless, currency absente, mal formée et code non reconnu.

## Sélection de la version de programme

Pour une nouvelle Activity, sélectionner la version du programme actif du tenant qui était réellement publiée et applicable à `occurred_at`, indépendamment de son état de publication courant. Les versions éligibles ont un statut courant `PUBLISHED` ou `RETIRED`, satisfont `published_at <= occurred_at` et `effective_from <= occurred_at`, puis `retired_at IS NULL OR occurred_at < retired_at`. La période de publication est demi-ouverte `[published_at, retired_at)` ; une version actuellement `PUBLISHED` n'a pas de borne supérieure. Ne jamais sélectionner un `DRAFT`. Si les dates de publication et d'effet laissent un intervalle sans version applicable, retourner `PROGRAM_VERSION_NOT_AVAILABLE`.

Ne réinterprète jamais une Activity existante avec la version actuellement publiée.

Persist `program_version_id` sur Activity et relis ce snapshot précis pour tout replay/audit historique.

Une version RETIRED reste lisible pour expliquer/rejouer une Activity historique, mais ne doit pas être choisie pour une nouvelle Activity si elle n'était plus la version publiée applicable.

Si aucune version publiée applicable n'existe : refuser proprement sans ledger.

## Calcul du gain

Réutiliser la logique pure FID-28 ; ne duplique pas un second moteur de règles divergent.

Le trigger V1 est uniquement `QUALIFYING_ACTIVITY` :

- mode POINTS + `FIXED_POINTS { units }` -> gain entier POINTS ;
- mode VISITS + `FIXED_VISIT` -> gain entier VISITS.

Le tri des règles reste `priority` puis `id` comme dans FID-28.

Aucune nouvelle règle basée sur le montant POS, multiplicateur, seuil, cap ou arrondi monétaire n'est inventée dans FID-29. Le montant/devise POS est validé et historisé mais les règles actuellement publiées sont fixes et entières, donc le calcul V1 ne nécessite aucun arrondi additionnel. Si la documentation parle d'arrondi générique, documente explicitement que la sémantique V1 n'en applique pas tant qu'aucune règle correspondante n'est acceptée.

Le calcul historique du même `program_version_id` et des mêmes règles immuables doit retourner exactement la même quantité.

## Compte et ledger

Réutiliser FID-30.

Dans la transaction de commande :

1. déterminer/relire la version exacte ;
2. calculer le gain ;
3. créer l'Activity ACCEPTED ;
4. `ensure` le `loyalty_account` avec l'unité de la version ;
5. poster un seul `CREDIT` ;
6. utiliser un `source_key` ledger dérivé de l'identité durable de l'Activity, par exemple `activity:<activityId>` ;
7. publier l'événement durable ;
8. compléter le résultat idempotent ;
9. commit unique.

Le `ledger_entry` ne doit pas être écrit directement. Le posting canonique FID-30 reste la seule voie.

Le gain zéro n'est pas un CREDIT valide. Avec les règles FID-28 actuelles, un snapshot publié complet doit produire un gain strictement positif ; si ce n'est pas le cas, refuser avant toute écriture.

## Transaction atomique FID-31

Utiliser `PostgresAsyncCommandExecutor` ou une abstraction équivalente qui conserve exactement le même `PoolClient` pour toutes les écritures métier.

Le callback de commande doit utiliser `context.client` pour :

- Activity ;
- ensure account ;
- posting ledger ;
- outbox.

Ne lance pas une sous-transaction `withTenantTransaction` ou un autre pool pour le ledger à l'intérieur de la commande idempotente.

Si nécessaire, extraire un adaptateur client-scoped réutilisable du repository FID-30 au lieu de dupliquer le SQL ou d'ouvrir une transaction imbriquée.

Invariant critique : jamais d'Activity ACCEPTED sans ledger correspondant, jamais de ledger sans Activity correspondante, jamais d'effet métier commit sans outbox.

Rollback volontaire entre n'importe quelles étapes => aucune Activity, aucun compte/ledger nouveau, aucune idempotence completed, aucune outbox/delivery.

## Idempotence et source durable

`Idempotency-Key` est obligatoire sur `POST /v1/business/activities`.

Le request hash FID-31 doit être calculé sur le DTO validé/canonique, pas le JSON brut.

Deux protections distinctes doivent coexister :

1. FID-31 : même Idempotency-Key + même DTO => même réponse rejouée ; même clé + DTO différent => conflit stable ;
2. Activity : même `(tenant,source,source_ref)` => jamais un second Activity/gain, même avec une nouvelle Idempotency-Key.

Pour la seconde protection :

- replay strictement identique de la même source durable doit retourner la même Activity/résultat métier sans second crédit ;
- même source durable avec contenu métier incompatible doit retourner un conflit stable, sans mutation.

Ne dépends pas uniquement de la contrainte unique et d'un catch tardif : le comportement de replay doit être déterministe et testé sous concurrence.

## Événement durable

Ajouter/valider le contrat FID-17 `activity.accepted` v1 (ou respecter exactement la convention de nommage existante si déjà préparée).

Enveloppe FID-17 obligatoire.

Payload minimal, sans email/téléphone/PII globale. Inclure seulement ce qui est nécessaire à des consommateurs futurs, par exemple :

- `activityId` ;
- `membershipId` si nécessaire ;
- `storeId` ;
- `programVersionId` ;
- unité ;
- quantité gagnée sous forme chaîne décimale lossless ;
- référence de compte/ledger uniquement si utile et non sensible.

Ne mets pas le payload POS brut dans l'outbox.

L'event est écrit dans la même transaction que Activity + ledger.

Il n'est pas nécessaire de créer un consumer métier FID-29 si aucun effet downstream n'est requis par US-016. Si le framework FID-31 exige au moins une delivery, utiliser un consumer fermé réellement utile et minimal, ou documenter/adapter le mécanisme sans inventer une fonctionnalité Business. Ne crée pas un faux consumer qui modifie deux fois le ledger.

## API / contrat

Implémenter `POST /v1/business/activities` conformément à `docs/07-api.md`.

La requête doit être une union/discriminated union stricte permettant de distinguer Staff visit et POS-normalized source sans champs ambigus.

Le serveur dérive tout ce qui doit l'être : tenant autorisé, staff actor, receivedAt, version de programme applicable et IDs techniques internes.

La réponse doit être stable et replayable, avec au minimum :

- activityId ;
- status ACCEPTED ;
- programVersionId/version métier ;
- unit ;
- earnedQuantity en chaîne décimale ;
- accountId ;
- balance en chaîne décimale ;
- occurredAt ;
- replay éventuel seulement si le pattern API existant expose ce détail, sinon ne change pas le contrat au replay.

Ne renvoie aucune PII Customer globale.

Codes stables à prévoir/mappper sans fuite inter-tenant, par exemple :

- `ACTIVITY_SOURCE_CONFLICT` -> 409 ;
- `IDEMPOTENCY_KEY_REUSED` -> 409 ;
- `ACTIVITY_INVALID` -> 422 ;
- `ACTIVITY_MEMBERSHIP_NOT_ELIGIBLE` -> 409/422 selon conventions existantes ;
- `PROGRAM_VERSION_NOT_AVAILABLE` -> 409/422 ;
- resources hors scope -> 404 ;
- permission -> 403.

Respecter `application/problem+json` existant.

## RLS et privilèges

`activity` est tenant-owned et Business-only pour ce ticket.

Le runtime ne doit pas pouvoir :

- changer arbitrairement une Activity ACCEPTED ;
- supprimer/tronquer l'historique ;
- modifier `program_version_id` après acceptation ;
- créditer via un INSERT ledger brut ;
- bypasser l'unicité durable de source.

Privilèges minimaux ; privilégier une primitive SQL/applicative étroite si nécessaire pour garantir l'atomicité avec le ledger.

Tests RLS : Tenant A/B, aucun contexte, Customer+Tenant, FK cross-tenant, pool max=1 après rollback.

## Concurrence obligatoire

PostgreSQL réel, au minimum :

### 1. Même source durable, même corps, 12 appels concurrents

Attendu :

- 1 Activity ;
- 1 ledger entry ;
- balance créditée une seule fois ;
- 1 événement logique outbox ;
- tous les callers obtiennent le même résultat métier ou un replay déterministe ;
- tenant B inchangé.

### 2. Même `source_ref`, contenus différents concurrents

Attendu :

- un seul contenu gagne ;
- les autres retournent `ACTIVITY_SOURCE_CONFLICT` ou équivalent stable ;
- aucun second ledger/outbox ;
- aucune corruption.

### 3. Même Idempotency-Key, même DTO, 12 appels

Attendu : une seule exécution métier, même résultat.

### 4. Même Idempotency-Key, DTO différents

Attendu : un gagnant, les autres `IDEMPOTENCY_KEY_REUSED`, aucun double gain.

## Historique / replay de règle

Test critique :

1. publier version N POINTS ou VISITS ;
2. enregistrer Activity A et son gain ;
3. publier version N+1 avec règle différente autorisée par le modèle ;
4. N devient RETIRED ;
5. relire/rejouer le calcul d'A en utilisant `program_version_id=N` ;
6. obtenir exactement le gain historique initial ;
7. aucune nouvelle ledger entry sur ce replay explicatif.

Le replay historique de calcul est pur et n'est pas un nouveau crédit.

## Tests fonctionnels minimaux

- Staff visit POINTS ;
- Staff visit VISITS ;
- permission `loyalty.earn` + store scope ;
- Membership SUSPENDED/CLOSED refusée ;
- store suspendu/hors scope refusé ;
- programme/version absent/non applicable ;
- POS amount/currency valides ;
- POS amount/currency invalides ;
- bigint lossless ;
- source durable replay ;
- source durable conflict ;
- idempotency replay/mismatch ;
- atomic rollback ;
- ledger/account exacts ;
- historical rule replay ;
- Activity immutability ;
- RLS adversarial ;
- concurrence 12x ;
- event contract/outbox ;
- aucune régression FID-26/FID-28/FID-30/FID-31.

## Documentation à mettre à jour uniquement si réellement impactée

- `docs/04-domain.md`
- `docs/05-data.md`
- `docs/07-api.md`
- `docs/erd-loyalty.md`
- `packages/database/README.md`
- `docs/codex/tasks/FID-29.md`
- OpenAPI + client généré car une vraie surface HTTP est créée.

## Validation finale

Exécuter réellement :

```bash
pnpm install --frozen-lockfile
pnpm check
pnpm build
```

Plus :

- PostgreSQL 18 réel ;
- Redis 7 réel si la suite FID-31 l'utilise ;
- migration vierge `0001→0014` ;
- second migrate ;
- migration status `pending=[]` ;
- secret scan ;
- architecture boundaries ;
- OpenAPI compatibility ;
- génération client reproductible ;
- probes API compilée ;
- CI GitHub complète.

Ne jamais inventer un nombre de tests ou un résultat.

## PR

Quand tout est vert :

- commit ;
- push sur `feature/FID-29-activity-earnings` ;
- ouvrir une PR vers `main` ;
- ne jamais merger.

Corps obligatoire :

- `Jira: FID-29`
- `ADR: ADR-005`
- mention : `ADR-006 reste proposé ; FID-29 n'implémente ni retours/dette, ni expiration/FIFO, ni lots/allocations.`
- mention : `Activity + ledger + outbox utilisent une transaction PostgreSQL unique ; l'unicité longue durée de source est distincte de l'Idempotency-Key HTTP.`

À la fin retourner :

- fichiers modifiés ;
- migration 0014 ;
- schéma Activity exact ;
- kinds/sources/status exacts ;
- validation POS ;
- sélection/version snapshot du programme ;
- calcul de gain ;
- transaction Activity/account/ledger/outbox ;
- stratégie source durable ;
- idempotence ;
- event contract ;
- RLS/privilèges ;
- concurrence 12x ;
- replay historique ;
- tests exacts ;
- migrations ;
- CI ;
- SHA ;
- PR ;
- risques/reprises.

## État durable livré

- Migration unique `0014_fid_29_activity_earnings.sql` : table `activity` tenant-owned avec
  `id`, `tenant_id`, `membership_id`, `store_id`, `program_version_id`, `kind`, `source`,
  `source_ref`, `occurred_at`, `received_at`, `status`, `observed_minor`, `currency`, `unit` et
  `earned_quantity`. Les FKs Membership/Store/ProgramVersion sont composites tenant-safe;
  `UNIQUE(tenant_id,id)` et `UNIQUE(tenant_id,source,source_ref)` sont effectifs. Les vocabulaires
  exacts sont `VISIT|PURCHASE`, `STAFF|POS` et `RECEIVED|ACCEPTED|REJECTED`; la commande persiste
  uniquement `ACCEPTED`.
- Le contrat HTTP est `POST /v1/business/activities`, Staff-only sous `loyalty.earn`,
  `X-Tenant-Id` et `Idempotency-Key`. Le body est une union stricte `STAFF/VISIT` sans montant ou
  `POS/PURCHASE` avec `observedMinor` chaîne décimale bigint strictement positive et bornée à
  PostgreSQL, plus devise ISO-4217 reconnue et normalisée. Aucun float, FX, paiement ou payload POS
  brut n'est accepté/persisté dans l'événement.
- Une nouvelle Activity sélectionne la version de l'unique programme `ACTIVE` qui était publiée et
  applicable à `occurred_at`, même si elle est désormais `RETIRED` : statut courant dans
  `PUBLISHED|RETIRED`, `published_at <= occurred_at`, `effective_from <= occurred_at` et intervalle
  demi-ouvert `retired_at IS NULL OR occurred_at < retired_at`. Un `DRAFT` n'est jamais choisi et
  un intervalle temporel vide retourne `PROGRAM_VERSION_NOT_AVAILABLE`. La sélection applicative et
  `fideleo_insert_accepted_activity` appliquent les mêmes gardes. L'Activity fige ensuite son
  `program_version_id` et appelle le moteur pur FID-28 (`QUALIFYING_ACTIVITY`, `FIXED_POINTS` ou
  `FIXED_VISIT`, ordre priorité puis UUID). Le replay explicatif relit cette version précise et
  n'écrit aucun ledger.
- `PostgresAsyncCommandExecutor` porte réservation idempotente, Activity, ensure compte FID-30,
  CREDIT canonique `activity:<activityId>`, `activity.accepted` v1 et résultat replayable sur un
  unique `PoolClient` et un unique commit. Des triggers différés imposent Activity ↔ bon
  compte/programme/unité/ledger ↔ outbox. Le payload événement contient seulement les UUID utiles,
  l'unité et `earnedQuantity` décimale lossless; aucune delivery fictive n'est créée sans consumer.
- L'`Idempotency-Key` est scoped par tenant, commande et principal Staff. L'unicité durable
  `(tenant_id,source,source_ref)` est sérialisée par advisory lock : contenu identique copie le
  résultat original dans la nouvelle clé sans effet ni event supplémentaire; contenu incompatible
  retourne `ACTIVITY_SOURCE_CONFLICT`. Un replay est lié explicitement à l'Activity source.
- `activity` a RLS `ENABLE` + `FORCE`, policy Business sans perspective Customer. `fideleo_app` a
  seulement `SELECT` sur la table et `EXECUTE` sur les fonctions étroites; aucun INSERT/UPDATE/
  DELETE/TRUNCATE arbitraire. L'historique ACCEPTED est immutable.
- Validation locale réelle : Node 24.19.0, pnpm 10.34.5, PostgreSQL 18.6 et Redis 7.4.11. Base
  vierge `0001→0014`, second migrate et status `pending=[]`; `pnpm install --frozen-lockfile`,
  `pnpm check` (62 fichiers / 372 tests) et `pnpm build` (12 tâches) verts. Les tests FID-29 couvrent
  Staff/RBAC/store/Membership/cross-tenant, POS lossless, RLS/FKs/privilèges, immutabilité, quatre
  rollbacks injectés, replay historique et Activity POS retardée après retrait de sa version. Ce
  dernier scénario vérifie gain 7 sur N au lieu de 11 sur N+1, exactement 1 Activity/CREDIT/event,
  les frontières avant `published_at`, juste avant et exactement à `retired_at`, le propre
  `effective_from` de N+1, la défense SQL et le replay par nouvelle Idempotency-Key après N+2 sans
  nouvel effet. Les concurrences 12x restent couvertes : même source = 1 Activity, 1 ledger, 1
  crédit, 1 event, balance exacte et tenant B inchangé; contenus divergents = 1 gagnant et 11
  conflits stables sans corruption. Secret scan, frontières, OpenAPI contre `origin/main`, double
  génération client et probes compilées live=200/ready=200/Activity sans bearer=401 sont verts.
- ADR-006 reste proposé. Aucun retour/dette, expiration/FIFO, lot/allocation, reward, redemption,
  POS provider complet, paiement ou wallet n'est ajouté. Le rollback d'une migration appliquée
  reste forward-only. La PR GitHub `#16` reste ouverte vers `main` et ne doit pas être mergée :
  <https://github.com/mahirattar/fideleo/pull/16>.
