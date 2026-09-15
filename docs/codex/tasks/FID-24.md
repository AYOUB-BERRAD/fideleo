# FID-24 — Créer et administrer les memberships consenties

Status: In Progress — validation PostgreSQL CI pending
Parent: FID-3
Branch: `feature/FID-24-customer-memberships`
Base main: `f0db9eabb27aa8ee422344de593d228b4c4f8d0f`

## Modèle et lifecycle

- `customer` reste global, sans `tenant_id` et hors RLS tenant.
- `membership` est tenant-owned avec UUID Fideleo, `tenant_id`, `customer_id`, état et jalons
  temporels. SQL impose `UNIQUE (tenant_id, customer_id)` et `UNIQUE (tenant_id, id)`; les deux FK
  sont restrictives et les identifiants structurants sont immuables.
- États: `ACTIVE ↔ SUSPENDED`, `ACTIVE/SUSPENDED → CLOSED`. Une levée de suspension est une commande
  Owner/Manager. Une ligne CLOSED ne peut être rouverte que par un nouveau join Customer explicite.
- `created_at`, `suspended_at`, `closed_at`, `reactivated_at` et `updated_at` conservent l'origine et
  les derniers jalons. Ni fermeture ni réadhésion ne suppriment ou ne remplacent la ligne.

## Idempotence, concurrence et RLS

- Le join utilise un seul `INSERT ... ON CONFLICT (tenant_id, customer_id) DO UPDATE ... RETURNING`.
  ACTIVE/SUSPENDED restent inchangées; CLOSED devient ACTIVE en gardant le même UUID. Des CTE avec
  verrous `FOR SHARE` sérialisent le contrôle des états Tenant et Customer avec leurs transitions.
- `app.customer_id` complète `app.tenant_id` uniquement pour les policies Membership. Les deux sont
  posés par `set_config(..., true)` dans une transaction: Customer seul pour `/me`, tenant seul pour
  Business, les deux pour join.
- Cinq policies explicites couvrent SELECT Customer, SELECT tenant, INSERT Customer+tenant, UPDATE
  Customer et UPDATE tenant. FORCE RLS est actif. `fideleo_app` reste NOSUPERUSER/NOBYPASSRLS, sans
  DELETE/TRUNCATE ni UPDATE des identifiants.

## Endpoints et permissions

- Customer bearer: `POST /v1/tenants/{tenantId}/memberships` (body vide strict),
  `GET /v1/me/memberships` (curseur `createdAt,id`, 25 par défaut, 100 max),
  `POST /v1/me/memberships/{membershipId}/closure`.
- Staff bearer: `GET /v1/tenants/{tenantId}/memberships/{membershipId}` et commandes
  `/suspension`, `/activation`. Le tenant de route sélectionne la portée mais StaffAuthorization
  relit toujours la StaffMembership PostgreSQL.
- `memberships.read`: Owner/Manager/Cashier. `memberships.manage`: Owner/Manager uniquement.
  Owner/Manager reçoivent l'email vérifié minimal; Cashier reçoit `verifiedEmail: null`;
  Marketing/Analyst sont refusés. Aucun provider, subject ou UUID Customer global n'est exposé.
- L'email vérifié ne constitue aucun consentement marketing. FID-25 reste la future autorité.
- Aucun QR, endpoint QR ou création implicite. Le seul port de création/réactivation est appelé par
  `JoinMembership` avec un Customer résolu depuis le bearer; une preuve applicative automatisée le
  verrouille.

## Contrats et validation

- OpenAPI v1 ajoute les six opérations Membership, leurs audiences Customer/Staff et Problems.
  `@fideleo/api-client` est régénéré. `membership.joined` v1 est seulement un schéma minimal sans
  coordonnées; aucun transport, outbox ou événement durable n'est revendiqué.
- Vert localement: installation frozen, domaine/application/contrats/client, tests Customer FID-23,
  semantic OpenAPI contre `origin/main`, double génération identique, secret scan, boundaries,
  lint, typecheck, format et build.
- PostgreSQL local indisponible: `connect ECONNREFUSED 127.0.0.1:5432`; tentative Docker refusée par
  `permission denied while trying to connect to the docker API at unix:///var/run/docker.sock`.
  Migration 0007, concurrence, RLS adversarial, API Staff/Customer et non-régressions DB doivent être
  prouvées par la CI GitHub PostgreSQL 18 + Redis 7 avant livraison.

## Handoff

- SHA: pending final green CI.
- PR: pending final green CI.
- Risque/reprise: si la CI échoue, commencer par la migration 0007 et les tests
  `memberships.database.integration.test.ts` / `memberships.e2e.test.ts`; ne pas contourner RLS et ne
  modifier aucune migration 0001..0006.
- Ne pas merger sans revue indépendante et autorisation explicite `GO merge FID-24`.
