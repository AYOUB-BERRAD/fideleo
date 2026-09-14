# FID-23 — Créer l’identité Customer et ses sessions

Status: In Progress
Parent: FID-3
Branch: `feature/FID-23-customer-identity-sessions`
Base main: `8ab3dc9cbc3d57600b4e70529335d1bab47e48db`

## Goal

Create the global Fideleo Customer identity and secure customer session/recovery foundation required by US-010, without creating merchant Memberships (FID-24) or loyalty data.

## Dependencies and accepted decisions

- FID-17 Done: canonical OpenAPI v1, generated client, error contract, semantic compatibility gate.
- FID-19 Done: tenants exist.
- ADR-002 accepted: Customer is global; Membership and all loyalty data are tenant-scoped; no cross-merchant loyalty/history sharing.
- ADR-005 accepted: genuinely global Customer identity must NOT receive artificial `tenant_id` or tenant RLS.
- ADR-011 accepted: WorkOS AuthKit is the managed OIDC provider; native/public clients use Authorization Code + PKCE; WorkOS owns authentication/session identity, Fideleo/PostgreSQL owns business/domain state; provider SDK/types stay outside domain.

## Starting state

- `packages/domain/src/identity` is only a placeholder README.
- `apps/customer` is an Expo 57 / React Native 0.86 scaffold with no account/session flow.
- FID-21 already provides WorkOS JWT verification/session-state/revocation for Staff in `apps/api/src/authentication.ts`; do not duplicate provider verification logic unnecessarily.
- Staff authorization/membership remains separate from Customer authentication.
- Migration history is 0001..0005; use a new additive migration only.

## Required architecture

### Global Customer identity

- Introduce a global `customer` aggregate/table with UUID primary key and no `tenant_id`.
- Map external identity using stable provider + provider subject; provider subject is authoritative for authentication linkage.
- Do not use merchant/tenant as part of Customer uniqueness.
- A repeated authentication of the same verified external subject must resolve to the same Fideleo Customer.
- Keep Customer lifecycle/status explicit and auditable enough for later FID-27 closure/erasure work, without implementing FID-27 now.
- Do not create Membership rows or tenant loyalty state in FID-23.

### Verified coordinates

- Trust only coordinates/claims whose verification state is established by the identity provider or by an explicit verified flow.
- Do not mark email/phone verified merely because a client submitted it.
- Prefer provider-hosted AuthKit verification/recovery flows over inventing local OTP/password reset cryptography.
- WorkOS currently requires email verification by default and safely links credentials only after inbox ownership is verified; preserve this boundary.

### Authentication/session separation

- Refactor reusable external session verification from FID-21 if necessary so Staff and Customer can share infrastructure verification without sharing domain authorization.
- Staff paths must retain all existing RBAC, tenant membership, store-scope and sensitive-session checks.
- Customer endpoints must resolve an authenticated external identity to a global Customer and never require a Staff membership.
- Never infer Customer business permissions from WorkOS organizations/roles.

### Mobile authentication

- Customer mobile auth uses Authorization Code + PKCE and system browser/deep link; no client secret in the Expo app.
- Follow current WorkOS/Expo-supported browser AuthSession pattern rather than embedding credentials in the native app.
- Use Expo-compatible secure storage for refresh/session material if such material is stored client-side; do not use AsyncStorage for bearer/refresh tokens.
- Configure an explicit app scheme/deep-link callback and validate state/PKCE.
- Expired/invalid/revoked session or code must be refused.

### Recovery / non-enumeration

- Account recovery must not reveal whether a Customer exists.
- Prefer WorkOS-hosted password reset/recovery where possible.
- If Fideleo exposes a recovery-request API, its public status/body must be identical for existing and non-existing addresses; provider `not found` must not leak through.
- Do not return provider user IDs, reset tokens, verification codes, or account-existence hints.
- Add tests for public equivalence of existing vs unknown account recovery requests.
- Treat timing side-channel minimization as a concern; do not introduce an obvious database lookup-before-response branch solely to answer existence.

## API/contracts

- Extend canonical OpenAPI v1 only with the Customer/session surface actually required by FID-23.
- Regenerate `@fideleo/api-client` and keep FID-17 compatibility checks green.
- Add stable problem codes/statuses only where needed and keep API/OpenAPI consistency tests green.
- Do not add tenant Membership endpoints; those belong to FID-24.

## Database/security

- New migration must be additive (expected next version: 0006).
- Customer global identity is not tenant-owned and must not be put behind tenant RLS.
- Runtime grants must remain least-privilege; no delete/truncate unless a later accepted lifecycle requirement explicitly needs it.
- Provider+subject uniqueness must prevent duplicate Customer records under retries/races.
- If verified coordinates are persisted, define uniqueness/privacy constraints carefully and do not use mutable email alone as the canonical Customer identifier.

## Required tests

- Same WorkOS provider+subject resolves idempotently to the same Customer.
- Concurrent/race-safe resolution cannot create duplicates.
- Different verified subjects remain distinct Customers.
- Customer global access works without tenant context and does not weaken RLS on tenant-owned tables.
- No Staff regression: all FID-21 auth/RBAC/store-scope/session-revocation tests stay green.
- Expired/invalid token/code/session refused.
- Recovery response for existing vs unknown address is indistinguishable in public status/body.
- Unverified coordinate cannot be promoted to verified Customer contact.
- Mobile PKCE/state/deep-link logic is testable without real secrets.
- No client secret exists in `apps/customer` bundle/source.
- OpenAPI/client generation is current and reproducible.
- Full `pnpm check` and `pnpm build` green in CI with real PostgreSQL/Redis.

## Explicit out of scope

- Merchant Membership creation/consent administration (FID-24).
- QR identity resolution/business QR payloads beyond what is strictly necessary for Customer auth (later backlog).
- Loyalty ledger, points, visits, rewards, tiers, challenges, streaks.
- Customer export/closure/erasure workflows (FID-27).
- Custom password hashing, local password database, home-grown OTP cryptography.
- WorkOS Organizations/RBAC as Customer business authorization.
- Kafka, microservices, event sourcing, payment/wallet.

## Delivery

Before PR: frozen install, targeted domain/application/database/API/mobile tests, migration + rerun/status, OpenAPI compatibility/generation checks, secret scan, boundaries, `pnpm check`, `pnpm build`, compiled API probes, and real GitHub CI. Push branch and open PR to main with `Jira: FID-23` and applicable ADRs (`ADR-002, ADR-005, ADR-011`). Do not merge.
