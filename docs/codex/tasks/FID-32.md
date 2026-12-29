# FID-32 — US-019 — Retours, corrections et dette de points

## Source de vérité
- Jira : FID-32 — US-019 — Retours, corrections et dette de points.
- Parent : FID-4 / EP-04 — Moteur de fidélité et ledger.
- Backlog canonique : `docs/backlog-ep-04.md` / US-019.
- Architecture/data : `docs/03-architecture.md`, `docs/04-domain.md`, `docs/05-data.md`, `docs/06-security.md`, `docs/07-api.md`, `docs/erd-loyalty.md`.
- ADR : ADR-005 accepté ; ADR-006 accepté le 17 septembre 2026.
- Dépendances bloquantes : US-016/FID-29 Done, US-017/FID-30 Done, US-018/FID-31 Done.
- Base Git : `main@cb1f3503606848267882f0cedbfb72ef923951c3`.
- Branche : `feature/FID-32-returns-corrections-debt`.

## Objectif
Ajouter la correction compensatoire V1 sans jamais réécrire l’historique :
- retour/correction lié à une Activity ACCEPTED ;
- quantité partielle strictement positive et cumul borné par le gain original ;
- motif obligatoire ;
- écriture ledger DEBIT compensatoire append-only ;
- dette autorisée uniquement comme conséquence d’un retour/correction validé ;
- disponible jamais négatif ;
- idempotence HTTP + unicité source longue durée ;
- outbox atomique FID-31 ;
- permission `loyalty.adjust` et contrôle du scope magasin.

FID-32 ne construit PAS FIFO/expiration/lots/allocations/holds. Ceux-ci appartiennent à FID-33 / US-020.

## Critères US-019
- Deux retours cumulés ne dépassent jamais la source.
- Manager seul peut ajuster.
- Un retour après consommation conserve tout l’historique et crée une dette expliquée ; une dépense future non couverte doit être refusée par la primitive de solvabilité.

## Décision ADR-006 applicable
ADR-006 est maintenant ACCEPTÉ.
Pour FID-32 :
- unité entière par programme ;
- compensations partielles bornées ;
- aucune suppression ou mutation du gain original ;
- dette possible seulement par retour/correction validée ;
- disponible jamais négatif.

Les lots FIFO, allocations, expiration et réservations restent hors scope et seront FID-33.

## Modèle minimal attendu
### `activity_reversal`
Implémenter le modèle préparatoire existant, avec les compléments minimaux nécessaires à l’audit :
- `id uuid` ;
- `tenant_id uuid` ;
- `activity_id uuid` ;
- `account_id uuid` si utile pour FK/intégrité sans ambiguïté ;
- `kind` fermé : `RETURN | CORRECTION` ;
- `source_ref text` durable ;
- `quantity bigint` strictement positive ;
- `reason text` obligatoire, trim, borné, sans caractères de contrôle ;
- `actor_ref text` non-PII / référence Staff technique ;
- `occurred_at timestamptz` ;
- `recorded_at timestamptz` ;
- éventuellement `ledger_entry_id uuid` si cela rend l’intégrité explicite.

Contraintes :
- `UNIQUE(tenant_id,id)` ;
- `UNIQUE(tenant_id,source_ref)` ou scope métier plus précis si justifié et documenté ;
- FK composite tenant-safe vers Activity ;
- FK composite tenant-safe vers account/ledger si ces colonnes sont stockées ;
- runtime append-only : pas UPDATE/DELETE/TRUNCATE.

Ne crée pas une seconde table d’ajustement générique si `activity_reversal` suffit.
FID-32 V1 traite uniquement des compensations liées à une Activity historique ; il ne crée pas de bonus arbitraire détaché d’une source.

## Sémantique de compensation
Une Activity ACCEPTED a `earned_quantity > 0`.
Une compensation FID-32 prend une `quantity > 0` et crée un ledger `DEBIT` de `-quantity` sur le même loyalty account et la même unité.

Invariant :

`SUM(activity_reversal.quantity pour activity_id) <= activity.earned_quantity`

Le contrôle doit être transactionnel et sûr sous concurrence.
Verrou recommandé : compte puis Activity/retours dans un ordre stable, cohérent avec la convention `account -> ...` déjà documentée.

Ne modifie jamais :
- l’Activity originale ;
- son CREDIT `activity:<activityId>` ;
- une écriture ledger existante.

## RETURN vs CORRECTION
V1 peut utiliser les deux valeurs dans le même pipeline de compensation.
Les deux sont négatives sur le ledger et doivent être liées à l’Activity.
La différence est d’audit/motif, pas un second moteur comptable.

Ne crée pas de correction positive arbitraire dans FID-32 sauf exigence canonique déjà présente et prouvée. Le scope minimal est la compensation d’un gain existant.

## Dette et disponible
La vérité reste le ledger FID-30.
`loyalty_account.balance` reste la somme signée du ledger et peut devenir négatif uniquement par la primitive FID-32 autorisée.

Pour FID-32 avant holds/lots :
- `debt = max(-balance, 0)` ;
- `available = max(balance, 0)`.

Ne persiste pas une seconde vérité si une dérivation déterministe suffit.
Prépare une primitive/domain helper canonique de position/solvabilité réutilisable par les futurs redemptions :
- lecture `balance` ;
- `available` ;
- `debt` ;
- `assertSpendable(requestedQuantity)` ou équivalent.

Cette primitive doit refuser toute dépense si :
- `debt > 0`, ou
- `requestedQuantity > available`.

FID-32 ne crée PAS de redemption ou réservation réelle ; le test peut appeler cette primitive directement.

## Retour après consommation
Scénario obligatoire :
1. Activity crédite 7 points.
2. Une consommation historique/test légitime a déjà débité 5 (test uniquement, sans créer de feature redemption en production).
3. Balance = 2.
4. Retour validé de 7.
5. Nouvel historique : CREDIT +7, DEBIT consommation -5, DEBIT retour -7.
6. Balance = -5.
7. available = 0.
8. debt = 5.
9. aucune ligne historique n’est modifiée.
10. `assertSpendable(1)` refuse.

Ne crée pas une feature de dépense utilisateur uniquement pour ce test.

## API
Endpoint canonique déjà proposé :

`POST /v1/business/loyalty-adjustments`

Exiger :
- bearer Staff ;
- `X-Tenant-Id` ;
- `Idempotency-Key` ;
- permission `loyalty.adjust` ;
- Activity tenant-scoped ;
- Activity ACCEPTED ;
- scope du Staff sur le store de l’Activity.

Body V1 strict recommandé :
- `activityId` UUID ;
- `kind: RETURN | CORRECTION` ;
- `sourceRef` stable ;
- `quantity` chaîne décimale bigint strictement positive ;
- `reason` obligatoire et borné.

Le serveur fixe `recordedAt`. Utiliser `occurredAt=now` V1 sauf exigence existante plus forte ; ne pas accepter un horodatage client arbitraire sans besoin produit.

Réponse minimale :
- `adjustmentId` ;
- `activityId` ;
- `kind` ;
- `unit` ;
- `quantity` string ;
- `ledgerEntryId` ;
- `balance` string signé ;
- `available` string ;
- `debt` string.

Aucune PII Customer.

## Autorisation
Le backlog dit « Manager seul peut ajuster ».
La permission nommée existe déjà dans `docs/06-security.md` : `loyalty.adjust`.
Implémenter le critère strictement :
- MANAGER : autorisé si StaffMembership active + store dans son scope ;
- OWNER, CASHIER, MARKETING, ANALYST : refusés pour cette commande, sauf preuve canonique explicite contradictoire dans la matrice de code actuelle ; toute divergence doit être signalée avant de la normaliser.

Le tenant vient du contexte Business validé, jamais du body.
Le store vient de l’Activity ; ne pas permettre un store libre dans le body.

Une correction historique doit rester possible si la Membership Customer ou le store source a ensuite été suspendu/fermé, tant que l’acteur Manager courant est autorisé sur le tenant/scope historique. Ne réutilise pas les préconditions d’éligibilité d’un nouveau gain FID-29 pour empêcher une correction comptable nécessaire.

## Idempotence et source durable
Deux protections distinctes :
1. `Idempotency-Key` FID-31, scoped par tenant + principal + commande ;
2. `source_ref` durable sur `activity_reversal`.

Même sourceRef + même contenu : replay même résultat, aucun nouveau DEBIT/outbox.
Même sourceRef + contenu différent : conflit stable `ADJUSTMENT_SOURCE_CONFLICT` ou équivalent documenté.
Même Idempotency-Key + body différent : comportement FID-31 (`IDEMPOTENCY_KEY_REUSED`).

Ne remplace jamais l’unicité source longue durée par la seule idempotence HTTP.

## Transaction atomique
Réutiliser FID-31 avec UN SEUL `PoolClient` :

idempotency -> lock source/account -> validate cumulative quantity -> activity_reversal -> FID-30 ledger DEBIT -> outbox -> result replayable -> COMMIT

Invariants absolus :
- jamais reversal sans DEBIT associé ;
- jamais DEBIT de compensation sans reversal associé ;
- jamais effet métier sans outbox ;
- rollback à n’importe quel point => zéro nouvel artefact métier/async.

Utiliser `PostgresLoyaltyLedgerTransaction` ou équivalent client-scoped. Aucun second Pool/transaction imbriqué.

## Ledger source_key et provenance
Utiliser une source stable dérivée de l’ajustement, par exemple :

`adjustment:<activityReversalId>`

Le ledger entry doit être :
- `entry_kind = DEBIT` ;
- `quantity = -reversal.quantity` ;
- même account que l’Activity originale ;
- occurred/recorded cohérents ;
- provenance actor/reason conservée dans `activity_reversal`, sans dupliquer de texte libre dans des endroits non nécessaires.

Si FID-30 doit être étendu pour exprimer un lien `reversal_of`, le faire additivement dans 0015 et conserver l’append-only. Ne modifie pas 0012.

## Outbox
Publier un événement versionné minimal, recommandé :

`loyalty.adjusted` v1

Payload non-PII :
- adjustmentId ;
- activityId ;
- accountId ;
- ledgerEntryId ;
- kind ;
- unit ;
- quantity string ;
- balance string ;
- available string ;
- debt string.

Ne mets pas le `reason` libre dans l’event sauf nécessité démontrée.
Zéro delivery est acceptable tant qu’aucun consumer réel n’existe, comme FID-29.

## Contrôles SQL de défense
Les invariants critiques ne doivent pas reposer uniquement sur TypeScript.
Prévoir primitives/contraintes SQL pour garantir au minimum :
- tenant cohérent Activity/account/reversal/ledger ;
- Activity ACCEPTED ;
- account = Membership/program/unit de l’Activity ;
- cumulative reversal <= earned_quantity ;
- DEBIT exact associé à chaque reversal ;
- impossible de créer un `adjustment:<uuid>` sans reversal correspondant ;
- impossible de créer un reversal commit sans DEBIT/outbox correspondant ;
- runtime ne peut pas INSERT/UPDATE/DELETE/TRUNCATE directement.

Les contrôles différés utilisés en FID-29 sont une option cohérente si bien maîtrisée.

## Concurrence obligatoire
PostgreSQL réel.

### Retour cumulatif
Sur une Activity de 7 : lancer 12 retours concurrents de quantité 1 avec 12 sourceRef distincts.
Attendu :
- exactement 7 compensations réussies ;
- exactement 5 refus `RETURN_QUANTITY_EXCEEDS_SOURCE` (ou code stable équivalent) ;
- somme reversal = 7 ;
- 7 DEBITs ;
- balance diminuée exactement de 7 ;
- aucun dépassement transitoire commit ;
- tenant B inchangé.

### Même source
12 appels concurrents même sourceRef/contenu :
- 1 reversal ;
- 1 DEBIT ;
- 1 événement logique ;
- même résultat pour les 12.

Même sourceRef avec contenus différents : un gagnant, autres conflits stables.

## Tests minimum
1. retour total valide POINTS ;
2. retour partiel valide ;
3. cumul exactement égal au gain ;
4. cumul > gain refusé ;
5. retour quantity 0/négatif/overflow refusé ;
6. reason absent/vide/trop long/contrôle refusé ;
7. Activity inexistante/cross-tenant refusée sans fuite ;
8. Activity non ACCEPTED refusée si un tel état peut exister ;
9. même source identique rejouée ;
10. même source différente conflit ;
11. Idempotency-Key même body replay ;
12. Idempotency-Key body différent conflit ;
13. 12 retours concurrents bornés ;
14. 12 mêmes source concurrents ;
15. Manager autorisé ;
16. Owner refusé selon AC strict ;
17. Cashier refusé ;
18. Marketing refusé ;
19. Analyst refusé ;
20. store scope refusé ;
21. correction historique après fermeture/suspension source reste possible pour Manager autorisé ;
22. retour après consommation crée balance négative/debt sans réécriture historique ;
23. available = 0 en dette ;
24. assertSpendable refuse si debt > 0 ;
25. rebuild FID-30 conserve exactement balance négative ;
26. UPDATE reversal refusé ;
27. DELETE reversal refusé ;
28. TRUNCATE reversal refusé ;
29. raw insert runtime refusé ;
30. rollback après reversal ;
31. rollback après ledger ;
32. rollback après outbox ;
33. RLS Tenant A/B ;
34. aucun contexte ;
35. Customer+Tenant ;
36. pool max=1 après rollback ;
37. migrations 0001→0015 sur DB vierge ;
38. second migrate `applied=[]`, `pending=[]` ;
39. non-régression FID-28→FID-31/FID-29.

## Migration
Créer uniquement :

`packages/database/migrations/0015_fid_32_returns_corrections_debt.sql`

Ne modifie aucune migration `0001→0014`.

## Hors scope strict
- `point_lot` ;
- `ledger_allocation` ;
- FIFO ;
- expiration ;
- holds/réservations ;
- rewards/redemptions ;
- stock ;
- POS provider réel ;
- paiement/wallet/FX ;
- Missions/Collections/Parrainage.

FID-33 implémentera lots/FIFO/expiration/reconstruction avancée.

## Documentation
Mettre à jour seulement si impact réel :
- `docs/04-domain.md` ;
- `docs/05-data.md` ;
- `docs/06-security.md` si matrice permission implémentée ;
- `docs/07-api.md` ;
- `docs/erd-loyalty.md` ;
- `packages/database/README.md` ;
- `docs/codex/tasks/FID-32.md`.

ADR-006 doit rester `Accepté`.

## Validation finale
Exécuter réellement :
- `pnpm install --frozen-lockfile` ;
- tests ciblés domaine/application/API/DB ;
- PostgreSQL 18 réel pour concurrence/RLS/contraintes ;
- Redis 7 si chemin FID-31 testé ;
- DB vierge migrations 0001→0015 ;
- second migrate et status `pending=[]` ;
- secret scan ;
- architecture boundaries ;
- OpenAPI compatibility/génération client si contrat modifié ;
- `pnpm check` ;
- `pnpm build` ;
- probes compilées ;
- CI GitHub PostgreSQL 18 + Redis 7.

Ne jamais inventer le nombre de tests.

## PR
Corps obligatoire :
- `Jira: FID-32`
- `ADR: ADR-005, ADR-006`
- préciser que FID-33/FIFO/expiration/lots/allocations restent hors scope ;
- préciser que la dette est dérivée d’un balance ledger négatif créé uniquement par compensation validée et que `available` reste >= 0.

Ne jamais merge sans `GO merge FID-32` explicite.

## Handoff final attendu
Retourner :
- SHA final ;
- PR ;
- migration 0015 ;
- schéma exact `activity_reversal` ;
- API body/response ;
- role/permission exacts ;
- stratégie source_ref/idempotence ;
- verrouillage et borne cumulée ;
- ledger source_key ;
- calcul balance/available/debt ;
- primitive spendable ;
- outbox event ;
- RLS/privilèges ;
- résultats concurrence 12x ;
- scénario dette après consommation ;
- tests exacts ;
- migrations ;
- CI ;
- risques/reprises.

## État durable livré

> Depuis FID-104, `loyalty.adjust` appartient aussi à l'Owner (avenant ADR-006, proposé).

- Migration unique `0015_fid_32_returns_corrections_debt.sql` : `activity_reversal` contient
  `id`, `tenant_id`, `activity_id`, `account_id`, `ledger_entry_id`, `kind`, `source_ref`,
  `quantity`, `reason`, `actor_ref`, `occurred_at` et `recorded_at`. Les FKs sont composites et
  tenant-safe; `(tenant_id,id)`, `(tenant_id,source_ref)` et `(tenant_id,ledger_entry_id)` sont
  uniques. `kind=RETURN|CORRECTION`, quantité positive, motif borné à 500 caractères.
- La commande FID-31 utilise un seul `PoolClient` : idempotence, advisory lock de source, verrou
  compte puis Activity `ACCEPTED`, borne cumulée, reversal, posting FID-30, outbox, résultat et
  commit. Les triggers différés imposent reversal ↔ `DEBIT adjustment:<reversalId>` exact ↔ event
  `loyalty.adjusted` v1; aucun INSERT direct applicatif dans `ledger_entry`.
- `(tenant_id,source_ref)` reste durable au-delà de l’idempotence HTTP. Même source/contenu rejoue
  le résultat original; un autre contenu lève `ADJUSTMENT_SOURCE_CONFLICT`. La clé HTTP est scoped
  par tenant, commande et actor; un autre body lève `IDEMPOTENCY_KEY_REUSED`.
- Endpoint exact `POST /v1/business/loyalty-adjustments`, bearer Staff, `X-Tenant-Id` et
  `Idempotency-Key`. Body strict : `activityId`, `kind`, `sourceRef`, `quantity` string positive,
  `reason`. Réponse : `adjustmentId`, `activityId`, `kind`, `unit`, `quantity`, `ledgerEntryId`,
  `balance`, `available`, `debt`. Le store vient exclusivement de l’Activity.
- `loyalty.adjust` est maintenant strictement Manager-only : MANAGER actif et magasin historique
  dans son scope; OWNER, CASHIER, MARKETING et ANALYST sont refusés. Une Membership Customer ou un
  store source suspendu après le gain ne bloque pas la compensation historique.
- `balance` reste la vérité ledger. `available=max(balance,0)` et `debt=max(-balance,0)` sont
  dérivés. `assertSpendable` refuse une quantité non positive, toute dépense en dette ou supérieure
  au disponible. Aucun second solde autoritaire, redemption, hold, lot, FIFO, allocation ou
  expiration n’est créé; FID-33 reste responsable de ces mécanismes.
- La garde SQL de création/aggravation de dette vise uniquement les `DEBIT` non-adjustment. Un
  `CREDIT` ordinaire ou FID-29 reste autorisé lorsque son résultat est encore négatif afin de
  réduire progressivement la dette; les tests couvrent `-5 + 2 = -3`, `-3 + 3 = 0` et une Activity
  FID-29 qui commite Activity, CREDIT et outbox tout en laissant `available=0`.
- RLS `ENABLE` + `FORCE`; `fideleo_app` a SELECT seulement sur `activity_reversal` et EXECUTE sur la
  fonction étroite. UPDATE/DELETE/TRUNCATE et INSERT brut sont refusés. Les tests couvrent Tenant
  A/B, absence de contexte, Customer+Tenant, rollback et réutilisation d’un pool `max=1`.
- Validation locale réelle sur Node 24.19.0, pnpm 10.34.5, PostgreSQL 18.6 et Redis 7.4.11 : base
  vierge `0001→0015`, second migrate `applied=[]`, status `pending=[]`; tests ciblés puis
  `pnpm check` vert sur 66 fichiers / 420 tests réels; `pnpm build` vert sur 12 tâches. Secret scan,
  frontières d’architecture, OpenAPI, client généré reproductible et probes compilées
  live=200/ready=200/endpoint sans bearer=401 sont verts.
- La concurrence réelle d’une Activity +7 donne exactement 7 succès, 5 refus
  `RETURN_QUANTITY_EXCEEDS_SOURCE`, 7 reversals et 7 DEBITs. Douze appels de même source donnent un
  reversal, un DEBIT et un event logique. Le scénario CREDIT +7, consommation -5, retour -7 donne
  `balance=-5`, `available=0`, `debt=5`; le rebuild conserve -5 et `assertSpendable(1)` refuse.
- Le rollback d’une migration appliquée reste forward-only. Le workflow GitHub PostgreSQL 18 +
  Redis 7 doit confirmer ces mêmes contrôles sur la PR; aucune purge destructive n’est ajoutée.
