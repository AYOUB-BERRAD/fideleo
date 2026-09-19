# FID-34 — Catalogue, versions et stocks par magasin

## Périmètre

US-021 livre l'identité stable `Reward`, ses `RewardVersion` historiques, un stock physique stable
par Reward/Store, l'administration B10 et la consultation Customer C08. FID-35 (grants), FID-36
(réservation/libération/expiration) et FID-37 (remise/nonce/consommation) restent exclus. Les holds
FID-33 protègent des unités et ne représentent jamais le stock d'une récompense.

Sources canoniques relues : Jira FID-34 avec ses commentaires, EP-05 Confluence et ADR-007
Confluence accepté. Le registre Git `docs/08-adrs.md` conserve encore ADR-006 au statut « Proposé »
alors que le registre Confluence consigne son acceptation du 17 septembre 2026; FID-34 n'altère pas
ce statut documentaire et ne réaccepte aucun ADR.

## Décisions et invariants

- Migration nouvelle et unique : `0017_fid_34_reward_catalog_stock.sql`; aucune migration appliquée
  n'est modifiée.
- Reward référence le programme stable. RewardVersion suit DRAFT → PUBLISHED → RETIRED; seuls les
  champs d'un DRAFT sont éditables. Publication/retrait sont sérialisés sous verrou Reward.
- Coût et quantités sont des bigint et des chaînes décimales JSON. Le coût est >= 0; zéro est une
  récompense gratuite pour un futur parcours, sans créer de redemption dans ce ticket.
- Conditions V1 fermées : `ALWAYS` ou `TERMS { summary }`; aucun script ou moteur de tiers.
- Stock unique `(tenant,reward,store)`, indépendant des versions. BOUNDED impose
  `0 <= reserved <= remaining`; UNLIMITED utilise `remaining=NULL`; aucune ligne signifie non
  configuré. Aucune sentinelle négative.
- `fideleo_app` ne modifie aucune table catalogue directement. Les fonctions étroites vérifient le
  contexte, verrouillent, auditent et sont appelées dans la transaction FID-31 idempotence/outbox.
- RLS est activée/forcée et toutes les FK métier sont composites tenant-safe. C08 ne voit que les
  Reward ACTIVE et RewardVersion PUBLISHED de sa Membership.
- Toute projection Business filtre les stocks selon le scope magasin courant du Staff, y compris un
  résultat idempotent rejoué après réduction de scope. L'Owner `allStores` conserve la vue complète.
- B10 persiste une clé d'idempotence dans chaque formulaire pour toute la durée d'une intention. Un
  changement de contenu avec la même clé expose le conflit; seule l'action explicite « nouvelle
  opération » renouvelle la clé.
- `reward.changed` v1 et `reward.stock-updated` v1 sont non-PII. Aucun consumer fictif n'est créé.
- Ordre local FID-34 : Reward → Store → RewardStoreStock. FID-36 devra définir l'ordre global de son
  parcours atomique unités/stock et conserver une réservation durable de dix minutes.

## Surface livrée

Business : liste/détail, options autorisées, création, nouveau DRAFT, édition DRAFT, publication,
stock magasin et archivage sous `/v1/business/rewards`. Customer : lecture seule
`GET /v1/me/memberships/{membershipId}/rewards`. B10 affiche catalogue/historique et propose des
formulaires réels liés aux Reward, RewardVersion et RewardStoreStock, préremplis sans UUID/révision
manuels; les curseurs rendent les pages suivantes accessibles. C08 affiche les versions publiées,
leurs conditions, les états stock et l'insuffisance d'unités sans action de réservation.

## Validation

- Node `v24.19.0`, pnpm `10.34.5`; `pnpm install --frozen-lockfile` réussi.
- PostgreSQL 18 / Redis 7 healthy. Base vierge : migrations 0001→0017 appliquées; seconde migration
  et status : `{"applied":[],"pending":[]}`.
- Upgrade avec données antérieures : 0001→0016, données tenant/store/program présentes, puis 0017
  seule appliquée sans perte. Le test de migration FID-33 rejoue aussi 0016 puis 0017 sur ses données
  Activity/RETURN historiques et reste idempotent.
- Reproductions avant correction : le test API observait les stocks A+B dans la réponse d'un
  Manager limité à A; le test d'action observait deux UUID d'idempotence distincts après perte de
  réponse.
- `pnpm check` réussi : 74 fichiers et 499 tests; secret scan, frontières, OpenAPI, lint, typecheck
  et format verts. Les tests API couvrent le filtrage A/B initial, replay, réduction de scope,
  refus sur B et lecture Owner; les tests d'action couvrent perte de réponse, effet unique, conflit
  de contenu et nouvelle intention explicite.
- Test navigateur Chromium Playwright réussi : 1 parcours B10 création → modification DRAFT →
  publication → stock → nouvelle version → archivage, sans saisie d'UUID/révision, avec 11
  entrées et lien de page suivante.
- `pnpm build` réussi : 12 tâches, avec la route Business `/rewards`, l'API et le worker compilés.
- OpenAPI compatible avec `origin/main`; deux générations successives du client ont produit la même
  empreinte SHA-256 `3939cd737c3f7b3d658039b441c9aeffee402d2000aacbb24859c212970e3b69`.
- Probes compilées : API live `200`, ready `200`, création Reward non authentifiée `401`; worker
  démarré puis arrêté proprement par SIGTERM.
- Base PostgreSQL 18 neuve : migrations 0001→0017 appliquées; second passage et status
  `{"applied":[],"pending":[]}`. Aucune migration n'est modifiée ou ajoutée par ces correctifs.
- PR #22 : runs CI `35460773671` et `35460800403`, tentative 1, réussis sur le SHA correctif
  `295cafc959c29aceccdd8a55ce6f2d6ecd67e4c5`; quality gate, migrations, `pnpm check`, parcours
  Chromium, build, probes API et worker tous verts. PR laissée ouverte et non mergée.

## Risques et reprise

La réservation de stock réelle, son compteur réservé et son expiration restent exclusivement FID-36.
La confirmation de remise et la consommation unités/stock restent FID-37. Aucun parcours concurrent
de réservation n'est revendiqué par FID-34; seuls la borne SQL d'un compteur réservé injecté par
fixture owner et les conflits concurrents de configuration de stock sont couverts ici.
