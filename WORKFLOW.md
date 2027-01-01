---
tracker: jira
project: FID
max_concurrency: 3
migration_lane_concurrency: 1
max_fix_cycles: 2
merge_mode: controlled
---

# Fideleo autonomous delivery workflow

## Sources of truth

For each FID ticket, read only what is necessary:
- `AGENTS.md`
- the Jira issue and its current comments
- `docs/codex/tasks/FID-XX.md` when present
- accepted ADRs directly applicable to the ticket
- the current PR diff and CI evidence when resuming review work

Jira is the functional source of truth.
Accepted ADRs are structural decisions.
Git code, migrations and tests are the implementation truth.
A Proposed ADR is never accepted automatically.

## Eligibility

A ticket may start automatically only when all of the following are true:
- Jira label `codex-auto` is present;
- blocking dependencies are satisfied;
- applicable blocking ADRs are Accepted;
- repository `main` is healthy;
- no equivalent branch or open PR already exists;
- its execution lane is available.

Never duplicate a ticket, branch or pull request after an ambiguous result.

## Execution lanes

- CORE: ledger, rewards, redemption, auth/RLS and critical business migrations.
- UI: design system, web/mobile and journeys.
- INTEGRATION: POS, providers and external APIs.

Maximum three tickets may execute concurrently.
Only one business-critical migration lane may execute at a time.

## Per-ticket lifecycle

1. Create or resume one isolated workspace for the Jira ticket.
2. Create or resume one branch and one PR for the ticket.
3. Implement only the current ticket scope.
4. Run targeted tests while iterating.
5. Before delivery run sequentially:
   - `pnpm install --frozen-lockfile`
   - `pnpm check`
   - `pnpm build`
6. Commit and push.
7. Create or update the PR, linked to Jira and applicable accepted ADRs.
8. Wait for GitHub CI on the exact delivered SHA.
9. Run independent review of the delivered SHA.
10. If blocking findings exist, resume the same Codex task/branch, reproduce each finding, fix it and add regression tests.
11. Maximum two automatic fix cycles. A third unresolved blocking cycle becomes `codex-blocked`.
12. Mark `codex-ready-merge` only when required checks are green and no blocking review finding remains.
13. Merge according to the risk policy.
14. Synchronize Jira with PR, SHA, CI, tests and remaining recipe limitations.
15. A merged ticket with outstanding functional/device recipe uses `merged-awaiting-recipe`; merge alone never means Done.

## Jira labels

The orchestrator may use:
- `codex-auto`
- `codex-running`
- `codex-review`
- `codex-fixing`
- `codex-ready-merge`
- `codex-blocked`
- `merged-awaiting-recipe`

Status transitions must be explicitly allowed by the Jira policy implemented by FID-76.

## Reviewer contract

Review the implementation, not the developer summary.

Priorities:
1. ticket acceptance criteria;
2. tenant / Customer / Staff isolation;
3. business invariants;
4. atomicity, concurrency and effective-time decisions;
5. idempotence and recovery after lost responses/crashes;
6. API/UI consistency;
7. missing regression evidence.

Each blocking finding must contain:
- severity;
- file/location;
- concrete reproducible scenario;
- expected behavior;
- regression test required.

Distinguish:
- demonstrated defect;
- code-derived risk;
- missing proof.

Do not block for style-only preferences.

Review one SHA once. On a later SHA, focus on unresolved findings, the delta, and impacted invariants.

## Merge policy

During the pilot, human-controlled merge is mandatory for:
- ledger / FIFO;
- RLS and tenant isolation;
- authentication and sessions;
- redemption and grants;
- business migrations;
- PII/privacy;
- POS security.

Low-risk automatic merge may be enabled only after a separate accepted decision and successful pilots.

The merge gate must verify deterministically:
- current PR head matches the reviewed SHA;
- required GitHub checks are successful;
- no unresolved blocking review threads;
- branch is mergeable/up to date according to repository policy;
- no higher-risk policy requires human approval.

Never bypass branch protection or weaken CI gates.

## Security

- No production secrets in prompts, repository files or workspaces.
- Jira/GitHub/OpenAI credentials are held by the orchestrator, not copied into ticket prompts.
- Use least-privilege app credentials.
- Never grant arbitrary Jira admin or GitHub organization admin access to an agent.
- PostgreSQL and Redis test resources are isolated per workspace when used.

## Pilot

Initial pilot candidates:
- FID-18 in the UI lane.
- FID-55 in the INTEGRATION lane.

FID-37 and other redemption/ledger work remain controlled-merge during the pilot.

## Explicit exclusions

The autonomous workflow never:
- accepts an ADR;
- changes product scope by itself;
- disables a quality/security control;
- deploys production without a separate authorized process;
- marks Jira Done solely because code merged.
