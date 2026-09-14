# FID-16 — Task context

Status: In Progress
Parent: FID-1
Branch: `chore/FID-16-github-gates`
Base main SHA: `876022af965c511115c959c2b77d19340233436c`

## Goal

Complete US-003 / FID-16: make GitHub pull-request quality gates explicit, reproducible and enforceable as far as the current GitHub plan allows, without regressing the existing CI delivered by FID-19 through FID-22.

## Jira acceptance

- CI covers install, typecheck, tests and build.
- Pull requests are linked to Jira and applicable ADRs.
- Module boundaries are checked.
- A type error fails the PR checks.
- A forbidden module import is detected.
- Secrets must not leak through CI logs or artifacts.

## Starting state already delivered

- `.github/workflows/ci.yml` runs PostgreSQL 18 and Redis 7, frozen pnpm install, database role creation, migrations, `pnpm check`, `pnpm build` and compiled API probes.
- `pnpm check` includes architecture/OpenAPI/lint/typecheck/tests/format checks.
- `scripts/check-boundaries.mjs` enforces package/application boundaries and pure-domain restrictions.
- `scripts/check-boundaries.test.mjs` already exercises boundary validation.
- `.github/pull_request_template.md` contains Jira / Confluence / ADR reference sections but they are not currently enforced.
- Current CI trigger is `on: [push, pull_request]`, which creates duplicate checks for an open feature branch.
- `main` is currently reported by GitHub as unprotected.

## External GitHub-plan constraint

As of 2026-09-14, GitHub's API reports that repository rulesets are unavailable for this private repository without a compatible paid GitHub plan. GitHub documentation states that protected branches/rulesets for private repositories require GitHub Pro, Team or Enterprise.

Do not claim branch protection is enabled unless a real GitHub API/UI read proves it. Do not weaken repository privacy merely to obtain protection. If server-side branch protection cannot be configured under the current plan, document that limitation precisely and make every repository-enforceable gate robust; report the remaining external blocker in the PR/Jira handoff.

## Implementation focus

- Remove duplicate feature-branch CI while preserving PR validation and a post-merge/main validation path. Prefer clear event scoping (`pull_request` to main plus `push` to main) rather than running both for every branch.
- Keep one stable, unambiguous required-check job name suitable for future branch protection.
- Add an automated PR-metadata policy check that rejects missing/invalid Jira references and handles ADR references deliberately. Do not require a fake ADR when none applies; define an explicit `ADR: N/A` form or equivalent and validate it.
- Keep/strengthen architecture-boundary tests so a deliberately forbidden import demonstrably fails the checker.
- Add an explicit secret-leak prevention check suitable for this repository. Avoid printing secret values. Prefer scanning tracked source/config and PR changes with deterministic tests; if a third-party action/tool is added, justify it, pin it appropriately where practical, and keep permissions minimal.
- Review GitHub Actions permissions, logs and artifact behavior. Do not upload environment files, database dumps, tokens, AuthKit credentials or generated artifacts containing secrets.
- Keep CI local-development credentials clearly non-production and do not mistake them for production secrets.
- If feasible with authenticated `gh`/GitHub API and the current account plan, configure `main` protection to require PRs and the stable status check, block force pushes/deletion, and verify it by reading the live repository configuration. If GitHub rejects this because of plan constraints, capture the exact limitation instead of bypassing it.
- Do not introduce unrelated product functionality.

## Verification required

- Frozen install still passes.
- Existing `pnpm check` and `pnpm build` remain green.
- Test proving a TypeScript error would fail the applicable check or equivalent deterministic verification of the typecheck gate.
- Test proving a forbidden cross-boundary/deep import is rejected.
- Tests for PR metadata policy: valid FID key; missing Jira; malformed Jira; applicable ADR; explicit no-ADR case.
- Secret-check tests with safe fake fixtures: known fake-secret pattern rejected; ordinary configuration/local development placeholders accepted as intended.
- Validate workflow syntax and permissions.
- On the PR, confirm only one PR-triggered CI run/check set is created for the head commit; main push validation remains configured separately.
- Verify no workflow artifacts/log steps expose sensitive values.
- Read live GitHub branch/ruleset state and report whether server-side protection is actually enabled or externally blocked.

## Durable decisions

- GitHub/Jira/ADR traceability should be machine-checked rather than relying only on the PR template.
- Do not make every PR invent an ADR. A machine-readable explicit no-ADR value is acceptable when no ADR applies.
- Repository source controls are not a substitute for server-side branch protection; any plan limitation must remain visible until resolved.
- Keep workflow permissions least-privilege.

## Risks / deferred

- Full prevention of direct pushes to a private `main` cannot be guaranteed by repository code alone if the GitHub plan does not support branch protection for this private repo.
- Production deployment hardening (pinned deployment image digests, production secrets infrastructure, release gates) remains outside this ticket unless Jira explicitly expands the scope.

## Handoff

Before editing: verify Git state and HEAD, read AGENTS.md, this file, Jira FID-16, `.github/workflows/ci.yml`, `.github/pull_request_template.md`, `package.json`, `scripts/check-boundaries.mjs` and its test. Inspect only additional files necessary to implement the gates. Maintain this file with durable state/results. Push the branch and open a PR to main when all repository-enforceable gates are green. Do not merge the PR.