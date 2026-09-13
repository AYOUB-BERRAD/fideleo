# FID-20 — Store management

Status: Done
PR: #2
Merged on main: 8787f42580b236fae00661e75c06b82c67583f6e

Delivered: tenant-scoped stores, PostgreSQL migration 0003, POST/GET/PATCH APIs, timezone validation, weekly hours, brand inheritance/override, ETag versioning, audit events, tenant isolation tests and API/database/domain/contract tests.

Durable decisions: store code is unique per tenant; null brand override inherits tenant brand; mutations require an operational tenant; RBAC remains for FID-21; RLS remains for FID-22.

Verification at completion: pnpm check green, 36 tests green, build 12/12 green, GitHub Actions green.

Known limitation: opening intervals are same-day only; overnight schedules require a future explicit product decision.
