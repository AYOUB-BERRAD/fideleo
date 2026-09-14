# FID-21 — Task context

Status: In Progress
Depends on: FID-19 and FID-20
Parent: FID-2
Branch: `feature/FID-21-staff-access`
Base main SHA: `4706e0c8bc9d95fd0007d32e87fd39069960192b`

Goal: implement the access model described by Jira FID-21, including staff roles, store scopes, session lifecycle and the approved external identity integration.

Acceptance focus: tenant membership boundaries, store scope enforcement, revocation of sensitive actions, and restricted cashier capabilities.

Starting state: FID-19 and FID-20 are merged on main. Existing tenant and store routes still use technical audit actors. Tenant/store application scoping already exists. Database RLS is not part of this ticket.

Accepted decision: ADR-011 was accepted by Mahir on 14 September 2026. WorkOS AuthKit is the managed OIDC provider for Fideleo. Use Authorization Code + PKCE for mobile/public clients, server-side web sessions and MFA for privileged Staff. WorkOS authenticates identity/session; Fideleo/PostgreSQL remains the source of truth for tenant memberships, roles, business permissions and explicit store scopes. Keep WorkOS SDK/types out of `packages/domain` and behind infrastructure/adapters.

Roles required by Jira: `OWNER`, `MANAGER`, `CASHIER`, `MARKETING`, `ANALYST`.

Expected areas: staff membership model, authorization policies, API protection, audit actor replacement, session/revocation behavior, and cross-tenant/cross-store tests.

Defer database tenant context and RLS to FID-22 / ADR-005. Keep unrelated product areas out of scope. Do not move Fideleo business authorization into WorkOS.

Current handoff: pull the latest branch, verify Git state, read AGENTS.md, this file, Jira FID-21 and accepted ADR-011, then continue implementation. The previous provider-decision blocker is resolved. Before delivery, validate unit/domain, contract, PostgreSQL integration and API/e2e behavior, including role/store-scope isolation and revocation-sensitive commands.
