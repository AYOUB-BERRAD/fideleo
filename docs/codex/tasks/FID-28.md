# FID-28 — US-015 — Programmes versionnés

## Source de vérité

- Jira : FID-28 — `US-015 - Programmes versionnés`, parent FID-4.
- Le ticket Jira actuel ne porte pas de description détaillée ; le cadrage fonctionnel canonique est `docs/backlog-ep-04.md` / US-015, complété par `docs/04-domain.md`, `docs/erd-loyalty.md`, `docs/09-screens.md` et les ADR acceptés.
- Base Git obligatoire : `main@0ad7bb7eb7db6153cd68cb0ffe10d0080781b3f2`.
- Branche : `feature/FID-28-versioned-programs`.

## Objectif FID-28

Livrer le socle tenant-scoped de configuration d’un programme de fidélité V1, avec versions DRAFT/PUBLISHED/RETIRED, mode POINTS ou VISITS, règles typées prévisualisables et publication concurrente sûre. FID-28 configure les règles ; il ne crédite encore aucune unité et ne crée ni Activity, LoyaltyAccount ni LedgerEntry.

## Exigences et critères US-015

- Mode `POINTS` ou `VISITS`.
- Règles typées avec preview déterministe.
- Une version publiée ne peut plus être éditée ; seul son lifecycle `PUBLISHED -> RETIRED` peut changer lors d’une publication ultérieure.
- Un tenant n’a qu’un programme actif V1.
- La publication concurrente est contrôlée par version / précondition optimiste ; l’écran B09 prévoit explicitement un conflit `If-Match`.
- L’historique des versions et règles reste consultable et ne doit jamais être réécrit silencieusement.

## Modèle attendu

Le modèle préparatoire existe dans `docs/erd-loyalty.md` :

- `loyalty_program(id, tenant_id, name, status)` ;
- `program_version(id, tenant_id, program_id, version, mode, status, timezone, effective_from, expires_after_days nullable)` ;
- `earning_rule(id, tenant_id, program_version_id, priority, trigger, config jsonb)`.

Contraintes minimales :

- toutes les tables sont tenant-owned, avec `(tenant_id,id)` unique et FKs composites tenant-safe selon ADR-005 ;
- RLS `ENABLE` + `FORCE` sur chaque table ; aucun contexte tenant = aucune ligne ; un contexte Customer+Tenant ne doit pas ouvrir une vue Business tenant-wide ;
- `UNIQUE(tenant_id, program_id, version)` ;
- `UNIQUE(tenant_id, program_version_id, priority)` ;
- index partiel/contrainte garantissant au plus un `loyalty_program` ACTIVE par tenant ;
- au plus une version courante `PUBLISHED` par programme ; publication d’une nouvelle version retire atomiquement la précédente ;
- DRAFT éditable, PUBLISHED immutable sur ses champs métier et ses règles, RETIRED immutable ;
- pas de hard-delete d’une version publiée/retirée ni de ses règles.

Migration additive suivante : `0011_fid_28_versioned_programs.sql`. Ne modifier aucune migration 0001→0010.

## Concurrence / If-Match

Ne confonds pas le numéro métier `program_version.version` avec une pseudo-date de modification. La publication doit avoir une précondition explicite représentant la version publiée actuellement observée par le client (par exemple ETag/`If-Match`).

Sous verrou PostgreSQL du programme :

1. relire la version actuellement publiée ;
2. comparer à la précondition reçue ;
3. si stale : aucun changement, erreur stable 409/412 selon convention choisie et documentée ;
4. valider complètement le DRAFT ;
5. retirer l’ancienne PUBLISHED s’il y en a une ;
6. publier la nouvelle version ;
7. commit atomique.

Deux publications simultanées partant de la même précondition doivent produire exactement une publication gagnante et une erreur de concurrence, jamais deux versions PUBLISHED.

## Règles et preview

N’invente pas de seuil commercial, multiplicateur marketing, cap, durée d’expiration ou conversion monétaire implicite.

Les règles supplémentaires RG-02→RG-08 d’ADR-006 restent proposées sauf ce qui est explicitement exigé par US-015. FID-28 peut mettre en place le schéma typé et le moteur de preview nécessaire à US-015, mais ne doit pas figer des politiques d’expiration/retour/lot/FIFO qui appartiennent aux tickets ultérieurs et/ou à ADR-006.

Le preview :

- travaille sur un DRAFT ou une définition fournie dans le scope du tenant ;
- ne persiste aucune Activity, aucun compte et aucune écriture ledger ;
- renvoie une explication déterministe des règles appliquées et la quantité simulée ;
- respecte le mode de la version et refuse une config de règle incompatible ;
- utilise des entiers pour les unités ; aucune valeur financière Fideleo.

Si aucune formule commerciale précise n’est déjà acceptée dans les sources, choisir le plus petit jeu de règles V1 strictement nécessaire pour démontrer typage + preview, le documenter et éviter d’implémenter les propositions ADR-006 non acceptées.

## API Business attendue

API Staff/Business uniquement, tenant dérivé/vérifié via les patterns existants. Aucun endpoint Customer.

Exposer un contrat cohérent permettant au minimum :

- lire le programme actif et son historique de versions ;
- créer le programme V1 du tenant s’il n’existe pas ;
- créer une nouvelle version DRAFT ;
- modifier les champs/règles d’un DRAFT ;
- prévisualiser les règles d’un DRAFT ;
- publier un DRAFT avec précondition de version ;
- lire une version publiée/retirée sans possibilité de mutation métier.

Réutiliser `StaffAuthorization` et la permission existante `programs.publish`. Ne pas élargir silencieusement les rôles. Aujourd’hui cette permission est OWNER-only ; toute évolution RBAC supplémentaire doit être justifiée par une exigence explicite, pas inventée.

Toutes les mutations sont sensibles : StaffUser ACTIVE, StaffMembership ACTIVE, tenant ACTIVE et permission revalidés avant accès. Pas de storeId requis pour une configuration tenant-wide si le pattern d’autorisation permet explicitement ce scope tenant-wide ; ne contourne pas `StaffAuthorization` avec une auth maison.

## États et erreurs

Prévoir des erreurs stables, sans fuite cross-tenant, notamment :

- programme déjà actif pour le tenant ;
- programme/version introuvable dans le tenant ;
- version non DRAFT lors d’une tentative d’édition ;
- règle invalide/incompatible avec le mode ;
- précondition de publication stale ;
- publication d’un DRAFT invalide/incomplet ;
- tenant/staff non autorisé.

Une ressource d’un autre tenant doit être indistinguable d’une ressource absente selon les conventions du projet.

## Immutabilité et audit

Tester PostgreSQL, pas seulement le service applicatif :

- UPDATE direct des champs métier d’une PUBLISHED/RETIRED doit échouer ou être impossible avec les privilèges runtime ;
- UPDATE/DELETE des earning_rule d’une version PUBLISHED/RETIRED doit échouer ;
- le runtime ne doit pas pouvoir DELETE/TRUNCATE les historiques publiés ;
- la publication conserve intégralement l’ancienne version/règles ;
- pas de modification rétroactive des futures Activity/ledger : les tickets suivants référenceront `program_version_id` figé.

Un audit minimal de création/édition/publication peut réutiliser le mécanisme existant si cela reste dans le scope ; ne crée pas un nouveau framework d’audit.

## RLS / isolation adversariale

Tester au minimum :

- Tenant A ne voit/modifie que A ; Tenant B uniquement B ;
- sans tenant context : 0 ligne ;
- `Customer X + Tenant A` : aucune lecture/écriture des tables Business de programme ;
- pool `max=1`, rollback puis réutilisation : aucune fuite de contexte ;
- FK composites empêchent de rattacher programme/version/règle entre tenants ;
- publication concurrente A n’affecte jamais B.

## Hors périmètre FID-28

Ne pas créer :

- Activity ou scan créditant ;
- LoyaltyAccount ;
- LedgerEntry / lots / allocations ;
- outbox/inbox/BullMQ métier ;
- calcul de retours, corrections, dettes, expiration FIFO ;
- rewards, tiers, challenges, streaks ;
- POS réel ou webhook ;
- UI B09 complète ;
- paiement, wallet, monnaie, transfert inter-tenant ;
- Missions, Collections ou Parrainage.

Ne pas implémenter US-016/017/018 dans FID-28.

## Contrats / documentation

- Mettre à jour OpenAPI v1 et régénérer `@fideleo/api-client` ; double génération sans diff.
- Maintenir la compatibilité du checker FID-17.
- Documenter les endpoints, lifecycle DRAFT/PUBLISHED/RETIRED, ETag/If-Match ou mécanisme équivalent, RLS, et le fait que FID-28 ne crédite aucune unité.
- Mettre à jour `docs/04-domain.md`, `docs/05-data.md`, `docs/07-api.md`, `packages/database/README.md` si nécessaire.

## Tests obligatoires

Au minimum :

- création du premier programme ;
- unicité d’un programme actif par tenant ;
- création/édition DRAFT ;
- ordre/version des drafts ;
- validation mode POINTS/VISITS ;
- règle typée valide/invalide et preview déterministe ;
- preview sans effet de bord DB ;
- publication initiale ;
- publication suivante retire l’ancienne version et conserve son snapshot ;
- tentative d’édition PUBLISHED/RETIRED refusée ;
- tentative de mutation de règles historiques refusée ;
- 12 publications concurrentes sur la même précondition : exactement 1 réussite ;
- précondition stale : aucun side effect ;
- isolation tenant A/B et Customer+Tenant ;
- pool reuse/rollback ;
- rôles Staff : permission `programs.publish` réellement appliquée ;
- Customer bearer refusé ;
- non-régression FID-19→FID-27.

## Validation finale

Exécuter :

- `pnpm install --frozen-lockfile` ;
- tests domain/application/database/API ciblés ;
- PostgreSQL réel pour concurrence/RLS/immutabilité ;
- migrations 0001→0011 sur PostgreSQL 18 vierge ;
- second migrate + status `pending=[]` ;
- OpenAPI compatibility ;
- génération client deux fois ;
- secret scan ;
- architecture boundaries ;
- lint/typecheck/format ;
- `pnpm check` ;
- `pnpm build` ;
- probes compilées ;
- CI GitHub PostgreSQL 18 + Redis 7.

## Livraison

Ouvrir une PR vers `main` avec :

`Jira: FID-28`

`ADR: ADR-004, ADR-005`

ADR-006 reste explicitement proposé et ne doit pas être présenté comme accepté par la PR.

Ne pas merger la PR. Le merge intervient uniquement après revue indépendante et instruction explicite `GO merge FID-28`.

Le handoff final doit donner : migration/schema, modèle de versions, règles typées réellement retenues, preview, endpoints/contrats, RBAC, RLS, stratégie de concurrence/If-Match, immutabilité, tests exacts, migrations, CI, SHA, PR et risques/reprises.

## État durable livré

- Migration unique `0011_fid_28_versioned_programs.sql` : trois tables tenant-owned, FKs
  composites, uniques partielles (programme ACTIVE / version PUBLISHED), RLS Business forcée,
  privilèges runtime minimaux et triggers d'immutabilité historique/cohérence mode-règles.
- Lifecycle : DRAFT éditable; le runtime ne possède aucun UPDATE direct sur `status`,
  `published_at` ou `retired_at`. La fonction étroite `fideleo_publish_program_version`,
  `SECURITY DEFINER` avec `search_path=pg_catalog`, sans EXECUTE `PUBLIC` et exécutable uniquement
  par `fideleo_app`, vérifie le contexte Business/tenant, verrouille programme/version/règles,
  compare la précondition, revalide le DRAFT, puis retire/publie atomiquement. Précondition HTTP :
  `If-Match: "published-N"`, `N=0` avant la première publication; stale SQLSTATE `P2801` est traduit
  en 412 `PROGRAM_VERSION_PRECONDITION_FAILED` sans mutation.
- Moteur minimal : trigger `QUALIFYING_ACTIVITY`; `FIXED_POINTS { units }` pour POINTS;
  `FIXED_VISIT` pour VISITS. Preview pur, ordonné par priorité puis UUID, unités entières et
  explication par règle. La contrainte PostgreSQL impose `expires_after_days IS NULL` et le runtime
  ne peut pas mettre cette colonne à jour; aucun Activity, compte, ledger, outbox, reward ou
  mécanisme ADR-006 n'est créé.
- API Staff tenant-wide sous `programs.publish` et `X-Tenant-Id` vérifié : créer/lire programme,
  historique, créer/lire/modifier DRAFT, remplacer règles, preview et publication. Matrice RBAC
  inchangée : OWNER autorisé, autres rôles refusés; bearer Customer refusé.
- Validation locale Node 24.19.0 / pnpm 10.34.5 sur PostgreSQL 18 + Redis 7 : migration vierge
  0001→0011, second migrate et status `pending=[]`; 11 tests PostgreSQL FID-28 verts, dont refus
  runtime INSERT/UPDATE d'expiration, publish/retire directs, mode incompatible, stale direct,
  isolation et 12 publications concurrentes (1 succès/11 conflits, une seule PUBLISHED);
  `pnpm install --frozen-lockfile`, `pnpm check` (53 fichiers / 300 tests réels) et `pnpm build`
  verts; secrets et frontières d'architecture verts; OpenAPI compatible avec `origin/main`; deux
  générations client identiques; probes compilées live=200, ready=200 et requête sans bearer=401.
- La correction de revue modifie le checksum de `0011`, encore non mergée. Toute base locale ayant
  déjà appliqué l'ancienne `0011` doit être recréée; aucune migration `0012` n'est créée.
- Handoff : ADR-006 reste proposé. Aucun événement durable `program.published` n'est revendiqué sans
  outbox FID-18. Le merge reste interdit avant revue indépendante et instruction `GO merge FID-28`.
