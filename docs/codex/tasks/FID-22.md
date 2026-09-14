# FID-22 — Task context

Status: In Progress — pull request open for review; Jira workflow has no Code Review transition
Parent: FID-2
Branch: `feature/FID-22-tenant-isolation`
Base main SHA: `19b335708ed0ff43593b53403f8013b9067c5d1a`
Pull request: https://github.com/mahirattar/fideleo/pull/5

## Goal

Implement US-009 / FID-22: enforce tenant isolation at PostgreSQL and service boundaries so tenant-owned data is inaccessible without an explicit tenant context and a transaction cannot act outside its current tenant.

## Dependencies

- FID-14: Done
- FID-15: Done
- FID-19: Done
- FID-21: Done
- ADR-005: Accepted by Mahir on 2026-09-14
- ADR-011: Accepted; WorkOS AuthKit remains the identity provider

## Accepted architecture

ADR-005 is authoritative:

- shared PostgreSQL database/schema;
- `tenant_id` on tenant-owned data;
- RLS enabled and forced on tenant-owned tables;
- tenant context is explicit and transaction-scoped;
- no tenant context means no access to tenant-owned data;
- runtime role remains non-owner, `NOSUPERUSER` and `NOBYPASSRLS`;
- composite foreign keys preserve tenant boundaries;
- application authorization/scoping remains in place as the first barrier;
- RLS is defense in depth, not a replacement for FID-21 authorization.

Global identities that are genuinely cross-tenant, including `staff_user`, are not artificially tenant-scoped.

## Starting state

FID-19/FID-20/FID-21 are merged on main. Application-level tenant/store scoping and Staff RBAC already exist. `staff_membership` and `staff_store_scope` are tenant-owned; `staff_user` is global. RLS and transaction tenant context are not yet implemented.

Migration history is 0001 through 0004. FID-22 must use a new additive migration; never rewrite applied migrations.

## Implemented state

- Additive migration `0005_fid_22_tenant_isolation.sql` defines a safe current-tenant function,
  reasserts `fideleo_app` as `NOSUPERUSER NOBYPASSRLS`, and enables plus forces RLS on every current
  tenant-owned table: `tenant`, `audit_event`, `store`, `staff_membership` and
  `staff_store_scope`. `staff_user` remains global.
- One policy per tenant-owned table applies the same tenant predicate to reads and writes. Missing or
  invalid `app.tenant_id` resolves to no tenant and therefore exposes no tenant-owned rows.
- Store audit targets now have a composite `(tenant_id, store_resource_id)` FK. Existing composite
  membership/store scope FKs remain active.
- `withTenantTransaction` establishes `app.tenant_id` through transaction-local parameterized
  `set_config`. Tenant, store, Staff authorization and atomic tenant/Owner onboarding repositories
  all use this boundary; no runtime `pool.query` remains against tenant-owned tables.
- Application RBAC, membership reloads, sensitive-session checks and store scopes remain unchanged.

## Implementation focus

- Introduce one reusable database transaction/context mechanism for tenant-owned runtime access.
- Set the tenant context transaction-locally (for example via parameterized PostgreSQL `set_config(..., true)` / equivalent safe mechanism) so COMMIT/ROLLBACK guarantees cleanup before pool reuse.
- Apply and force RLS to all currently tenant-owned runtime tables, including the tenant boundary itself where appropriate.
- Policies must deny access when the context is absent or invalid.
- Preserve tenant bootstrap: creation of a new tenant and initial Owner must remain atomic and isolated using the newly generated tenant id as the transaction context.
- Remove/bound direct runtime `pool.query` access to tenant-owned tables where it could bypass the contextual transaction abstraction.
- Keep migration/owner operations distinct from runtime behavior.
- Do not add RLS to genuinely global identity tables solely to satisfy the pattern.
- Document the required integration point for future jobs/exports: every tenant-owned operation must establish an explicit tenant transaction context.

## Required adversarial tests

At minimum prove with real PostgreSQL/runtime role:

- no context => tenant-owned SELECT/INSERT/UPDATE/DELETE is denied or returns no rows as intended;
- tenant A cannot read or mutate tenant B;
- tenant A cannot create a cross-tenant reference;
- transaction for tenant A followed by reuse of the same pooled connection without context does not leak A;
- rollback clears context;
- a subsequent transaction can safely establish tenant B after tenant A;
- tenant bootstrap still succeeds atomically;
- existing Staff authorization and store-scope behavior remains green;
- runtime role is still non-owner and has no BYPASSRLS;
- migrations are rerunnable and end with no pending migration.

Also retain API/e2e regression coverage for FID-19/FID-20/FID-21.

## Explicitly out of scope

- database-per-tenant or schema-per-tenant;
- changing WorkOS/provider architecture;
- new Customer/Membership/loyalty/reward business features;
- inventing future jobs or exports that do not yet exist;
- weakening existing application-level tenant and Staff checks because RLS exists.

## Verification before PR

- frozen install;
- start PostgreSQL/Redis;
- apply migration and verify final migration status;
- targeted PostgreSQL adversarial tests;
- `pnpm check`;
- `pnpm test`;
- `pnpm build`;
- real compiled API probes for representative authorized/unauthorized flows;
- direct SQL inspection of policies, FORCE ROW LEVEL SECURITY and runtime role attributes;
- stop local services;
- clean Git tree and final diff review;
- push branch and open PR, but do not merge it.

Verified on GitHub Actions run `34824583537` with PostgreSQL 18 and Redis 7: initial migration result
applied 0001 through 0005 with no pending migration; rerun and final status both returned no applied
or pending migration. `pnpm check` passed 16 files / 81 tests, including 5 dedicated real-PostgreSQL
FID-22 adversarial tests and all FID-19/FID-20/FID-21 database/API regressions. Build passed 12/12
tasks. Compiled API probes returned liveness 200, readiness 200 and unauthenticated tenant creation
401. Local Docker execution remains unavailable to the current user because the Docker socket
requires group membership or sudo.

Known migration risk: the new store-audit composite FK intentionally rejects any pre-existing
`audit_event` store target whose `resource_id` does not belong to the same tenant. Tested fresh and
CI databases contain no such invalid rows; an existing deployed database should run a preflight
query before applying 0005 and repair any invalid historical data with an explicit audited migration.

## Handoff

Before editing code, read `AGENTS.md`, this file, Jira FID-22, `docs/adr-005.md`, the 0001-0004 migrations, and only the database/repository/tests directly affected. Reconstruct actual state from Git first. Do not reread the entire backlog or unrelated docs.

Maintain this file only with durable decisions, completed work, remaining work, verification results and known risks. If context is compacted or interrupted, reconstruct from Git + this file + Jira before continuing; do not guess or redo completed work.
