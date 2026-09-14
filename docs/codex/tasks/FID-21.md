# FID-21 — Task context

Status: Ready for review
Depends on: FID-19 and FID-20
Parent: FID-2
Branch: `feature/FID-21-staff-access`
Base main SHA: `4706e0c8bc9d95fd0007d32e87fd39069960192b`
PR: https://github.com/mahirattar/fideleo/pull/4

Goal: implement the access model described by Jira FID-21, including staff roles, store scopes, session lifecycle and the approved external identity integration.

Acceptance focus: tenant membership boundaries, store scope enforcement, revocation of sensitive actions, and restricted cashier capabilities.

Starting state: FID-19 and FID-20 are merged on main. Existing tenant and store routes still use technical audit actors. Tenant/store application scoping already exists. Database RLS is not part of this ticket.

Accepted decision: ADR-011 was accepted by Mahir on 14 September 2026. WorkOS AuthKit is the managed OIDC provider for Fideleo. Use Authorization Code + PKCE for mobile/public clients, server-side web sessions and MFA for privileged Staff. WorkOS authenticates identity/session; Fideleo/PostgreSQL remains the source of truth for tenant memberships, roles, business permissions and explicit store scopes. Keep WorkOS SDK/types out of `packages/domain` and behind infrastructure/adapters.

Roles required by Jira: `OWNER`, `MANAGER`, `CASHIER`, `MARKETING`, `ANALYST`.

Expected areas: staff membership model, authorization policies, API protection, audit actor replacement, session/revocation behavior, and cross-tenant/cross-store tests.

Defer database tenant context and RLS to FID-22 / ADR-005. Keep unrelated product areas out of scope. Do not move Fideleo business authorization into WorkOS.

Durable implementation decisions: API bearer JWTs are verified against the WorkOS JWKS, issuer and
client. WorkOS organization/role claims and impersonated/agent sessions grant no Fideleo authority.
Every tenant route reloads the active PostgreSQL membership and store scope. Sensitive mutations also
reload the active WorkOS session. Tenant onboarding atomically creates the authenticated Staff user,
an all-store Owner membership and the Staff-attributed audit.

Completed: pure domain role/permission/scope policy; PostgreSQL Staff schema and repositories; atomic
Owner onboarding; AuthKit JWT/session adapter and API guard; AuthKit server-side Business session
flow; current-session revocation endpoint; tenant/store authorization and Staff audit actors;
OpenAPI, environment and operational documentation; unit and API/DB integration coverage.

Remaining: maintainer review and merge of PR #4; no implementation work remains on the branch.

Validation: Node 24.19.0 and pnpm 10.34.5 confirmed. Migration `0004_fid_21_staff_access.sql`
applied locally with no pending migration. Business AuthKit typecheck/build pass. Focused domain,
contracts, PostgreSQL integration, provider adapter and API/e2e validation passes: 11 files and 65
tests. Final mandated sequence passes: frozen install, `pnpm check` with 15 files and 75 tests, and
build with 12/12 tasks. Compiled API health/readiness return 200 and an unauthenticated tenant command
returns 401; compiled Business redirects to the AuthKit Authorization Code + PKCE flow when configured.

Risks: live WorkOS calls require sandbox credentials and dashboard configuration not stored in Git;
tests exercise the provider adapter through controlled ports. MFA policy and token/session lifetimes
must be enabled in the WorkOS environment. FID-22 still owns transaction tenant context and RLS.

Handoff: implementation commit `51a10de793edded21ebd1a7ffdff86d44be80529` is pushed and PR #4
targets `main`. Do not merge automatically. Production activation still requires WorkOS credentials,
redirect URI and privileged-Staff MFA policy in the managed environment.
