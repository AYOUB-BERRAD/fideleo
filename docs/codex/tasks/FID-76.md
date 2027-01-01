# FID-76 — Autonomous delivery Jira → Codex → Review → PR/Merge

## Objective

Build a production-grade, bounded orchestration layer for Fideleo that turns eligible Jira tickets into isolated Codex development runs, GitHub pull requests, CI/review/fix loops, controlled merge decisions and Jira synchronization without manual prompt copying.

## Jira

- Ticket: FID-76
- Parent: FID-1 / Foundations, monorepo and delivery.
- Labels: autonomous-delivery, codex-auto-platform, devex, fideleo, symphony.

## Design constraints

- Prefer adapting the OpenAI Symphony orchestration pattern/specification instead of inventing a large agent platform.
- Jira FID remains the tracker/control-plane input.
- GitHub remains the code/PR/CI source of truth.
- Codex is the developer.
- Independent review may be Codex Code Review and/or ChatGPT Work, but deterministic CI and merge checks must not require LLM reasoning.
- One Jira ticket = one isolated workspace = one branch = one pull request.
- Preserve Fideleo AGENTS/governance rules.
- Maximum 3 concurrent tickets and only 1 critical migration lane.
- Maximum 2 automated correction cycles.
- Controlled merge first; no automatic merge of critical domains during the pilot.
- Never auto-accept an ADR.
- Never mark a ticket Done merely because code merged.

## Required components

1. **Jira dispatcher**
   - poll/query FID for `codex-auto`;
   - read dependencies and status;
   - reject blocked/ambiguous tickets;
   - persist orchestration state.

2. **Workspace manager**
   - deterministic isolated workspace per ticket;
   - resume after restart;
   - duplicate protection for branch/PR.

3. **Codex runner**
   - start/resume Codex headlessly using supported Codex platform interfaces;
   - concise ticket prompt based on AGENTS + task file + accepted ADRs;
   - collect structured outcome and artifacts.

4. **GitHub integration**
   - branch/PR creation or reuse;
   - exact head SHA tracking;
   - CI state retrieval;
   - review thread retrieval;
   - controlled squash merge with expected head SHA.

5. **Review/fix loop**
   - review only delivered SHAs;
   - CHANGES_REQUIRED resumes the same task;
   - preserve findings across retries;
   - stop after two automated fix cycles.

6. **Merge gate**
   - deterministic required-check evaluation;
   - unresolved blocking review detection;
   - risk-class policy;
   - human approval for controlled domains.

7. **Jira synchronizer**
   - comments with PR, SHA, CI, tests and limits;
   - labels/state reflecting orchestration state;
   - merged-awaiting-recipe when functional/device recipe remains.

8. **Security/ops**
   - least privilege;
   - secrets outside repository and prompts;
   - structured logs;
   - crash/restart recovery;
   - idempotent external writes.

## Acceptance criteria

- [ ] A labelled eligible Jira ticket is discovered without manual prompt copy/paste.
- [ ] A ticket gets exactly one isolated workspace, branch and PR.
- [ ] Codex can develop, commit and push without VS Code handoff.
- [ ] Exact PR-head CI is evaluated deterministically.
- [ ] Review can return READY_FOR_MERGE or CHANGES_REQUIRED.
- [ ] CHANGES_REQUIRED resumes the same ticket/branch and preserves context.
- [ ] A third unresolved blocking cycle stops as codex-blocked.
- [ ] Merge cannot occur when required gates are not green.
- [ ] Critical tickets require human merge authorization during the pilot.
- [ ] Jira receives automatic delivery evidence.
- [ ] Merge alone never causes Jira Done.
- [ ] Restarting the orchestrator preserves ticket/workspace state.
- [ ] No production secret is written to prompts, logs or Git.

## Pilot sequence

After the infrastructure itself is reviewed:
1. FID-18 — UI lane.
2. FID-55 — Integration lane.

Do not use FID-37 as the first autonomous-merge pilot.

## Delivery

Keep this ticket and its implementation on a dedicated branch/PR.
Do not modify current business-ticket branches.
No deployment.
No Jira Done transition without explicit acceptance of the ticket.
