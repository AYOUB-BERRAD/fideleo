# FID-21 — Task context

Status: To Do
Depends on: FID-19 and FID-20
Parent: FID-2

Goal: implement the access model described by Jira FID-21, including staff roles, store scopes, session lifecycle and the approved external identity integration.

Acceptance focus: tenant membership boundaries, store scope enforcement, revocation of sensitive actions, and restricted cashier capabilities.

Starting state: FID-19 and FID-20 are merged on main. Existing tenant and store routes still use technical audit actors. Tenant/store application scoping already exists. Database RLS is not part of this ticket.

Before coding: verify the accepted ADRs and project documentation for the provider and access model. Do not invent a provider or structural decision.

Expected areas: staff membership model, authorization policies, API protection, audit actor replacement, session/revocation behavior, and cross-tenant/cross-store tests.

Defer database tenant context and RLS to FID-22. Keep unrelated product areas out of scope.

Start from current main after the context-resilience change is merged, then update this file with branch, base SHA, confirmed ADRs and remaining work.
