# Vérifications du socle Fideleo L0

Date : 13 septembre 2026. Environnement : `/home/attar/projects/fideleo/fideleo`.

## Vérifications réussies

| Commande exécutée | Résultat observé |
|---|---|
| `node --version` | `v24.19.0` |
| `pnpm --version` | `10.34.5` |
| `git init -b main` | Dépôt initialisé; branche courante `main` |
| `docker ps` | Exit 0; démon Docker accessible, aucun conteneur actif avant le test |
| `docker compose -f infra/compose.yaml up -d --wait` | Exit 0; `postgres:18` et `redis:7-alpine` démarrés et déclarés `healthy` |
| `docker compose -f infra/compose.yaml ps` | Exit 0; PostgreSQL et Redis `Up (healthy)`, ports publiés uniquement sur `127.0.0.1` |
| `docker compose -f infra/compose.yaml exec -T postgres pg_isready -U fideleo_owner -d fideleo` | Exit 0; PostgreSQL accepte les connexions |
| `docker compose -f infra/compose.yaml exec -T postgres psql "postgresql://fideleo_app:local_dev_only@127.0.0.1:5432/fideleo" -v ON_ERROR_STOP=1 -Atc "SELECT current_user \|\| '\|' \|\| current_database();"` | Exit 0; `fideleo_app\|fideleo` |
| `docker compose -f infra/compose.yaml exec -T redis redis-cli ping` | Exit 0; `PONG` |
| `pnpm --filter @fideleo/database migrate` | Exit 0; `{"applied":["0001_l0_baseline.sql"],"pending":[]}` |
| `pnpm --filter @fideleo/database migrate:status` | Exit 0; `{"applied":[],"pending":[]}` |
| Requête SQL sur `fideleo_schema_migrations` | Exit 0; enregistrement `0001\|0001_l0_baseline.sql` présent |
| Requête SQL sur `pg_tables` pour le schéma `public` | Exit 0; seule `fideleo_schema_migrations` existe, aucune table métier |
| `pnpm check` | Exit 0; frontières et OpenAPI validés; ESLint vert; TypeScript 14/14 tâches; Vitest 5 fichiers et 11 tests; Prettier vert |
| `pnpm lint` | Exit 0; ESLint vert |
| `pnpm format:check` | Exit 0; tous les fichiers ciblés respectent Prettier |
| `pnpm test` | Exit 0; Vitest 5 fichiers et 11 tests réussis |
| `pnpm build` | Exit 0; Turborepo 12/12 tâches; packages TypeScript, API, worker et Next compilés |
| `pnpm --filter @fideleo/api start` | API Nest/Fastify démarrée sur `127.0.0.1:3001` |
| `curl --silent --show-error --write-out "\\nHTTP %{http_code}\\n" http://127.0.0.1:3001/v1/health/live` | Exit 0; HTTP 200; `{"status":"ok","service":"fideleo-api","stage":"scaffold"}` |
| `curl --silent --show-error --write-out "\\nHTTP %{http_code}\\n" http://127.0.0.1:3001/v1/health/ready` | Exit 0; HTTP 200; `{"status":"ready","checks":{"postgres":"up","redis":"up"}}` |
| `pnpm --filter @fideleo/worker start` | Exit 0; contexte Nest initialisé puis fermé, aucun job consommé |
| `curl --silent --show-error --connect-timeout 2 http://127.0.0.1:3001/v1/health/live` après `Ctrl+C` | Exit 7, connexion refusée; port API libéré |
| `docker compose -f infra/compose.yaml down` | Exit 0; conteneurs arrêtés et supprimés, réseau supprimé |
| `docker compose -f infra/compose.yaml ps` | Exit 0; aucun service restant |
| `CI=true pnpm install --frozen-lockfile` | Exit 0; lockfile à jour, 683 paquets installés avec pnpm 10.34.5 |

## Observation d'installation

Le premier appel non interactif à `pnpm install --frozen-lockfile` s'est arrêté avant installation
avec `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`. Le même appel relancé avec `CI=true` a réussi.

## Incident de build reproduit et contourné

`pnpm build` a d’abord échoué dans Next 16.3.5 : son mode TypeScript CLI recevait une sortie vide de
son wrapper `cross-spawn` sous Node 24.19.0, alors que la commande `tsc --showConfig` directe
réussissait avec un JSON valide. `apps/business/next.config.ts` désactive ce mode expérimental et
utilise l’API compilateur TypeScript intégrée à Next. Le build complet séquentiel a ensuite réussi.

L’addon optionnel `msgpackr-extract@3.0.4` n’a pas exécuté son script natif, conformément à la liste
pnpm des dépendances autorisées. Aucun consommateur BullMQ réel n’existe en L0.

## Vérifications FID-19 — tenant onboarding

| Commande exécutée | Résultat observé |
|---|---|
| `node --version` | Exit 0 ; `v24.19.0` |
| `pnpm --version` | Exit 0 ; `10.34.5` |
| `CI=true pnpm install --frozen-lockfile` | Exit 0 ; lockfile à jour, aucune modification nécessaire |
| `sg docker -c 'docker compose -f infra/compose.yaml up -d --wait'` | Exit 0 ; PostgreSQL et Redis `Healthy` |
| `pnpm --filter @fideleo/database migrate` lors de la première application | Exit 0 ; `0002_fid_19_tenant_onboarding.sql` appliquée, aucune migration en attente |
| `pnpm --filter @fideleo/database migrate` lors de la validation finale | Exit 0 ; `{"applied":[],"pending":[]}` |
| Requête SQL sur `pg_tables`, `fideleo_schema_migrations` et `pg_roles` | Exit 0 ; seules les tables `audit_event`, `fideleo_schema_migrations`, `tenant` existent ; migrations `0001` et `0002` enregistrées ; `fideleo_app` n'est ni superuser ni `BYPASSRLS` |
| `pnpm check` | Exit 0 ; frontières et OpenAPI FID-19 validés, ESLint et TypeScript verts, Vitest 8 fichiers / 22 tests, Prettier vert |
| `pnpm test` | Exit 0 ; Vitest 8 fichiers / 22 tests, dont 4 tests d'intégration PostgreSQL et 2 tests API FID-19 |
| `pnpm build` | Exit 0 ; Turborepo 12/12 tâches, packages TypeScript, API, worker et Next compilés |
| `POST /v1/tenants` sur le processus API compilé | HTTP 201 ; slug normalisé, statut `ACTIVE`, marque normalisée et timestamps retournés |
| Second `POST /v1/tenants` avec le même slug normalisé | HTTP 409 ; code stable `TENANT_SLUG_CONFLICT`, aucun code ni nom de contrainte PostgreSQL exposé |
| `POST /v1/tenants/{tenantId}/suspension` sur le processus API compilé | HTTP 200 ; même tenant retourné avec statut `SUSPENDED` et `suspendedAt` renseigné |
| `sg docker -c 'docker compose -f infra/compose.yaml down'` puis `ps` | Exit 0 ; conteneurs et réseau supprimés, aucun service restant |

Les tests PostgreSQL utilisent le rôle runtime pour les cas d'usage et le rôle de migration pour le
nettoyage et les assertions. Ils démontrent qu'une création concurrente de deux variantes du même
slug produit un tenant et un audit seulement, que la suspension et son audit restent propres au
tenant ciblé, et que le rôle runtime ne peut ni modifier ni supprimer `audit_event`.

La session initiale n'avait pas rafraîchi l'appartenance déjà déclarée de `attar` au groupe
`docker` : l'appel Compose direct a échoué sur le socket, puis le même démarrage a réussi via
`sg docker`. Le premier essai d'installation figée, exécuté avant la mise à jour mécanique du
lockfile pour les nouveaux liens workspace, a échoué avec `ERR_PNPM_OUTDATED_LOCKFILE`; la validation
finale figée ci-dessus a ensuite réussi.

## Vérifications FID-20 — store management

| Commande exécutée | Résultat observé |
|---|---|
| `git fetch origin` puis contrôle des révisions | Exit 0 ; `origin/main`, la branche FID-20 et leur merge-base pointaient sur `436961d46abe2d18f85cdc231245853c8db9783c` avant développement |
| `node --version` | Exit 0 ; `v24.19.0` |
| `pnpm --version` | Exit 0 ; `10.34.5` |
| `CI=true pnpm install --frozen-lockfile` | Exit 0 ; lockfile à jour, workspace déjà à jour |
| `sg docker -c 'docker compose -f infra/compose.yaml up -d --wait'` | Exit 0 ; PostgreSQL et Redis déclarés `Healthy` |
| `pnpm --filter @fideleo/database migrate` lors de la première application | Exit 0 ; `0003_fid_20_store_management.sql` appliquée, aucune migration en attente |
| `pnpm --filter @fideleo/database migrate` puis `migrate:status` lors de la validation finale | Exit 0 ; deux résultats `{"applied":[],"pending":[]}` |
| `pnpm check` | Exit 0 ; frontières et OpenAPI FID-19/FID-20 validés, ESLint et TypeScript verts, Vitest 11 fichiers / 36 tests, Prettier vert |
| `pnpm test` | Exit 0 ; Vitest 11 fichiers / 36 tests, dont 4 tests PostgreSQL et 3 tests API propres aux stores |
| `pnpm build` | Exit 0 ; Turborepo 12/12 tâches, packages TypeScript, API, worker et Next compilés |
| `POST /v1/tenants/{tenantId}/stores` sur le processus API compilé | HTTP 201 ; code normalisé, statut `ACTIVE`, marque héritée du tenant et ETag `"1"` |
| Même endpoint avec timezone `Mars/Olympus` | HTTP 422 ; problème stable `VALIDATION_FAILED`, aucun store créé |
| `GET /v1/tenants/{tenantId}/stores/{storeId}` sur le processus API compilé | HTTP 200 ; portée tenant explicite, configuration effective et ETag `"1"` |
| `PATCH /v1/tenants/{tenantId}/stores/{storeId}` avec `If-Match: "1"` | HTTP 200 ; store `SUSPENDED`, override de marque appliqué, version/ETag `"2"` |
| Requêtes SQL directes sur `store`, `audit_event` et les migrations | Exit 0 ; ligne store en version 2 et trois audits attendus observés ; migrations `0001`, `0002`, `0003` enregistrées |
| Contrôle SQL de `fideleo_store_hours_valid` | Exit 0 ; horaires à sept jours valides = `true`, intervalle inversé = `false` |
| Contrôle SQL des privilèges `fideleo_app` | Exit 0 ; suppression store = `false`, modification code = `false`, modification horaires = `true` |
| `sg docker -c 'docker compose -f infra/compose.yaml down'` puis `ps` | Exit 0 ; données du test réseau supprimées, conteneurs et réseau supprimés, aucun service restant |

Les tests PostgreSQL FID-20 utilisent le rôle runtime pour les cas d'usage et le rôle de migration
pour le nettoyage et les assertions. Ils démontrent que la contrainte unique admet un seul code
normalisé concurrent dans un tenant, autorise ce même code dans un autre tenant, refuse les horaires
invalides au niveau SQL et préserve les audits transactionnels. Les tests application/API rejettent
les lectures et modifications avec un couple tenant/store croisé et montrent qu'un tenant suspendu
n'empêche pas les mutations d'un autre tenant.

FID-20 ne simule ni identité Staff ni rôle caisse : FID-21 devra authentifier l'acteur et autoriser
les commandes avant leur exécution. FID-20 n'ajoute pas de RLS : le contexte transactionnel et les
politiques PostgreSQL restent explicitement à réaliser dans FID-22 après acceptation de l'ADR.

## Vérifications FID-21 — authentification Staff, rôles et scopes

| Commande exécutée | Résultat observé |
|---|---|
| `git fetch origin` puis contrôle des révisions | Exit 0 ; HEAD initial `e188b02bd953d1884ae8902aa6f60d22041f18b4`, `origin/main` et merge-base `4706e0c8bc9d95fd0007d32e87fd39069960192b`, conforme au SHA documenté |
| `node --version` puis `pnpm --version` | Exit 0 ; `v24.19.0` et `10.34.5` |
| `pnpm --filter @fideleo/database migrate` lors de la première application | Exit 0 ; `{"applied":["0004_fid_21_staff_access.sql"],"pending":[]}` |
| `pnpm --filter @fideleo/database migrate:status` | Exit 0 ; `{"applied":[],"pending":[]}` |
| Tests ciblés domaine, contrats, PostgreSQL, adaptateur et API/e2e | Exit 0 ; 11 fichiers / 65 tests réussis |
| `pnpm install --frozen-lockfile` | Exit 0 ; lockfile à jour, workspace déjà à jour avec pnpm 10.34.5 |
| `pnpm check` | Exit 0 ; frontières et OpenAPI validés, ESLint et TypeScript verts, Vitest 15 fichiers / 75 tests, Prettier vert |
| `pnpm build` | Exit 0 ; Turborepo 12/12 tâches, API et flux web AuthKit Next compilés ; routes Business `/`, `/callback`, `/sign-in` présentes |
| Requêtes SQL sur migrations, tables Staff, rôle et privilèges | Exit 0 ; migrations `0001` à `0004`, tables `staff_user`, `staff_membership`, `staff_store_scope`, runtime ni superuser ni `BYPASSRLS`, suppression Staff user/membership refusée |
| `GET /v1/health/live` sur le processus API compilé | HTTP 200 ; `{"status":"ok","service":"fideleo-api","stage":"scaffold"}` |
| `GET /v1/health/ready` sur le processus API compilé | HTTP 200 ; PostgreSQL et Redis `up` |
| `POST /v1/tenants` sans bearer sur le processus API compilé | HTTP 401 ; code stable `AUTHENTICATION_REQUIRED` |
| Arrêt du processus API puis nouvelle sonde | Exit 7 ; connexion refusée, port API libéré |
| Processus Business compilé avec placeholders AuthKit explicites, puis `GET /` et `GET /sign-in` | HTTP 307 vers `https://api.workos.com/user_management/authorize` avec `response_type=code`, `code_challenge_method=S256` et callback configuré |

Les tests FID-21 couvrent séparément les cinq rôles `OWNER`, `MANAGER`, `CASHIER`, `MARKETING` et
`ANALYST`, l'absence de membership dans un autre tenant, les scopes magasins explicites, les refus
de mutation pour Cashier/Marketing/Analyst, la révocation de session WorkOS avant commande sensible,
la révocation du membership PostgreSQL et l'attribution des audits au membership Staff. La matrice
de domaine interdit aussi explicitement à Cashier l'ajustement de solde et l'export nominatif, et à
Analyst l'export nominatif.

Les appels WorkOS réels ne sont pas lancés sans secrets sandbox. Les tests injectent un port de
session contrôlé et testent l'adaptateur WorkOS isolément ; le build vérifie l'intégration officielle
AuthKit côté web. Le MFA et les durées de session restent des politiques à activer dans le dashboard
WorkOS. Le contexte tenant transactionnel et la RLS restent réservés à FID-22 / ADR-005.

## Vérifications FID-34 — catalogue, versions et stocks par magasin

| Commande exécutée | Résultat observé |
|---|---|
| `node --version` puis `pnpm --version` | Exit 0 ; `v24.19.0` et `10.34.5` |
| `pnpm install --frozen-lockfile` | Exit 0 ; lockfile à jour, workspace déjà à jour |
| Migration d'une base PostgreSQL 18 vierge | Exit 0 ; 0001→0017 appliquées, `pending=[]` |
| Seconde migration puis `migrate:status` | Exit 0 ; deux résultats `{"applied":[],"pending":[]}` |
| Upgrade d'une base 0001→0016 préchargée | Exit 0 ; 0017 seule appliquée, données tenant/store/program conservées |
| Test de migration FID-33 avec données Activity/RETURN | Exit 0 ; 0016 puis 0017 appliquées, second passage sans effet |
| `pnpm check` sur une base dédiée fraîche | Exit 0 ; 73 fichiers / 496 tests, secret scan, architecture, contrats, lint, typecheck et format verts |
| Tests FID-34 PostgreSQL et API ciblés | Exit 0 ; 8 tests PostgreSQL et 3 tests API/e2e |
| `pnpm build` | Exit 0 ; 12/12 tâches, API, worker, Customer et route Business `/rewards` compilés |
| `node scripts/check-openapi.mjs --baseline origin/main` | Exit 0 ; contrat v1 compatible |
| Deux `pnpm generate:api-client` successifs | Empreinte identique `169576900da2a2f5ea4c3a59958364c0bb2e17b03ebe7ecdb477cea767ed7e73` |
| Probes de l'API compilée | live `200`, ready `200`, création Reward sans authentification `401` |
| Probe du worker compilé | Processus démarré puis arrêté proprement par SIGTERM |
| GitHub Actions PR #22, run `35456636209` | Tentative 1 réussie en 3 min 23 s ; quality gate complet vert |

Les tests d'intégration démontrent les trois critères US-021 : les coûts négatifs, fractionnaires,
malformés ou hors bigint sont refusés; une version publiée ne peut être modifiée ni supprimée sous
le rôle runtime; et un stock borné ne peut pas descendre sous sa quantité réservée tandis que la
borne exacte est acceptée. La quantité réservée est injectée seulement par une fixture owner :
FID-34 ne crée aucun endpoint de réservation et ne revendique pas le parcours concurrent FID-36.

## Vérifications FID-35 — grants de fidélité

| Commande exécutée | Résultat observé |
|---|---|
| `node --version` puis `pnpm --version` | Exit 0 ; `v24.19.0` et `10.34.5` |
| `pnpm install --frozen-lockfile` | Exit 0 ; lockfile à jour, workspace déjà à jour |
| Migration d'une base PostgreSQL 18 vierge | Exit 0 ; 0001→0018 appliquées, `pending=[]` |
| Seconde migration puis `migrate:status` | Exit 0 ; deux résultats `{"applied":[],"pending":[]}` |
| Test d'upgrade FID-35 depuis 0017 préchargée | Exit 0 ; 0018 appliquée, données Reward/Membership conservées et second passage sans effet |
| `pnpm check` sur PostgreSQL 18 et Redis 7 dédiés | Exit 0 ; 81 fichiers / 530 tests, secret scan, architecture, contrats, lint, typecheck et format verts |
| Tests FID-35 PostgreSQL et API ciblés | Exit 0 ; 7 tests PostgreSQL et 2 tests API/e2e |
| Tests FID-35 domaine, application et migration | Exit 0 ; respectivement 3, 2 et 1 tests |
| Tests C10 de présentation | Exit 0 ; 5 tests de fonctions, dont fusion/déduplication des pages et libellés de validité |
| Tests C10 du composant monté | Exit 0 ; 7 tests avec promesses différées couvrant session, Customer, Membership, réponses obsolètes, pagination et `FlatList` longue, plus 1 test monté avec le vrai `CustomerSessionManager` et un stockage mémoire |
| Tests du gestionnaire de session Customer | Exit 0 ; 15 tests couvrant refresh/restore tardifs, autorisations concurrentes, logout, révocation lente/échouée et ordre des `save/clear` retardés |
| `pnpm --filter @fideleo/business test:browser` | Exit 0 ; 1 parcours B10 de non-régression réussi |
| `pnpm build` | Exit 0 ; 12/12 tâches, API, worker, Customer C10 et Business compilés |
| Compatibilité OpenAPI contre `5e50cd3adc200f30d10fa26bcd023f671be64e88` | Exit 0 ; contrat v1 compatible |
| Deux `pnpm generate:api-client` successifs | Empreinte identique `329cfba63e337db3ebe6eba7546b026d4175e2ab579a60bfa5b5fbdea85f3565`, aucun diff Git |
| Probes de l'API compilée | live `200`, ready `200`, création tenant sans authentification `401` |
| Probe du worker compilé | Processus démarré puis arrêté proprement par SIGTERM |
| GitHub Actions PR #23, run `35471676907` | Tentative 1 réussie en 3 min 30 s ; quality gate complet vert, 80 fichiers / 521 tests |
| Correctifs C10 et persistance de session, GitHub Actions PR #23, run `35490397792` | SHA `b050d5ef46271a274c6ed2ebd16cdf8d40738a80`, tentative 1 réussie en 4 min 03 s ; quality gate complet vert, 82 fichiers / 541 tests |

Les tests PostgreSQL démontrent l'unicité durable par source même avec une nouvelle clé technique,
la convergence des attributions concurrentes vers un grant et un événement, l'immutabilité du
grant, le rollback atomique et l'absence de mutation du ledger, des `loyalty_hold` et du stock. Les
tests de validité couvrent avant le début, juste avant l'échéance, à l'échéance exacte, après
l'échéance et l'absence d'échéance. Les tests API vérifient la propriété Customer et tenant de la
Membership, la pagination et la projection historique étroite d'une version devenue RETIRED.

Aucun producteur automatique n'est raccordé : FID-35 livre le cas d'usage interne sans simuler
tiers, challenge ou campagne. C10 n'offre aucune réservation. La transaction unités/stock et le TTL
de 10 minutes restent à FID-36; nonce, consommation et remise restent à FID-37.
