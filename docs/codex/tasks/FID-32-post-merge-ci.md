# FID-32 — Post-merge CI recovery

## Context

FID-32 PR #17 was squash-merged into `main` at:

`689c94583a98c37786c7df2882b914a2908eec63`

The PR CI was green, but the `push main` CI run `35280126663` failed in `pnpm check` with one test failure:

`packages/database/src/activities.database.integration.test.ts`

Test:

`replays retired version N purely after publishing N+1 with a different gain`

Observed assertion:

- before global `ledger_entry` count: 57
- after global `ledger_entry` count: 58

The test currently proves historical replay purity by comparing a **global** count:

```sql
SELECT count(*)::text AS count FROM ledger_entry
```

before and after `gateway.explainHistorical(...)`.

This assertion is not isolated from other test files. FID-32 added legitimate ledger-writing integration tests that Vitest can run concurrently. Another test can therefore insert a ledger row between the two reads even when `explainHistorical()` is perfectly read-only.

## Required fix

Scope the before/after ledger assertion to the historical Activity under test, not the whole table.

Preferred query:

```sql
SELECT count(*)::text AS count
FROM ledger_entry
WHERE source_key = $1
```

with:

```ts
[`activity:${historicalActivityId}`]
```

Use the same scoped query before and after `gateway.explainHistorical(...)`.

The intent remains:

- `explainHistorical()` must not create any ledger entry;
- the historical Activity's existing ledger state must remain unchanged;
- unrelated concurrent tests must not affect the assertion.

Do not serialize the entire test suite and do not disable Vitest file concurrency merely to hide the problem.

## Scope constraints

- Change only the flaky test isolation unless another directly related isolation defect is proven.
- No business logic change.
- No migration change.
- No API/OpenAPI change.
- No FID-33 work.
- Do not alter the FID-32 debt implementation.

## Validation

Run at minimum:

- the targeted Activity PostgreSQL integration test repeatedly;
- `pnpm check`;
- `pnpm build`;
- PostgreSQL 18 + Redis 7 CI;
- migrations `0001→0015`, second migrate `applied=[]`, `pending=[]`.

Prefer proving stability with several consecutive targeted/full-suite executions if practical.

Open a PR from:

`hotfix/FID-32-post-merge-ci-isolation`

to `main`.

PR body must include:

`Jira: FID-32`

and explain that this is post-merge CI test isolation only.

Do not merge the hotfix PR. Return final SHA, PR number, test results and CI run.