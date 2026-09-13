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
