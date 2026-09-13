# FID-21 — Task context

Status: In Progress
Depends on: FID-19 and FID-20
Parent: FID-2
Branch: `feature/FID-21-staff-access`
Base main SHA: `4706e0c8bc9d95fd0007d32e87fd39069960192b`

Goal: implement the access model described by Jira FID-21, including staff roles, store scopes, session lifecycle and the approved external identity integration.

Acceptance focus: tenant membership boundaries, store scope enforcement, revocation of sensitive actions, and restricted cashier capabilities.

Starting state: FID-19 and FID-20 are merged on main. Existing tenant and store routes still use technical audit actors. Tenant/store application scoping already exists. Database RLS is not part of this ticket.

Before coding: verify the accepted ADRs and project documentation for the provider and access model. Do not invent a provider or structural decision.

Expected areas: staff membership model, authorization policies, API protection, audit actor replacement, session/revocation behavior, and cross-tenant/cross-store tests.

Defer database tenant context and RLS to FID-22. Keep unrelated product areas out of scope.

Current handoff: fetch origin, check out this branch, verify the base SHA, read AGENTS.md and this file, then read Jira FID-21 and only the ADRs/modules/tests directly required before editing code.
