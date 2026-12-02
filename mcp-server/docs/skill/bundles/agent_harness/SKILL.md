---
name: agent_harness
description: Multi-agent declarative harness — deploy/resume/reorchestrate research runs under approval gates, budget caps, and per-role task blackboards.
---

# agent_harness — Declarative Multi-Agent Runs

## When to Use

- Kick off unattended research/analysis with hard token budget and approval queue.
- Resume a run parked in `paused_approval` or `paused_budget`.
- Inspect run status, pending approvals, trace, or per-task blackboard.
- Abort or selectively re-orchestrate a single role.

## Actions

- `deploy`: Start a background run (single research role); returns run record. Poll with `status`.
- `resume`: Continue a `paused_approval` run (requires prior approval) or `paused_budget` run.
- `status`: Run state, budget usage, pending-approval count.
- `approvals` / `approve` / `reject`: List or decide pending approvals; approve binds to the exact `(runId, callId, argsHash)`.
- `trace`: Tail append-only debug/trace log.
- `tasks`: Per-task blackboard (`id`/`task`/`status`/`log[]`).
- `abort`: Cancel a running run.

## Key Facts

- **Approval gating**: any tool call outside the allowlist parks in `paused_approval`; `approve`/`reject` then `resume` to continue.
- **Budget gating**: `paused_budget` when token/tool budget would exceed; raise `maxTokens` on fresh deploy or accept partial result.
- **File ownership**: `FileScopeRegistry` claims files in `.free-llm-mcp/harness/scopes.json` to prevent concurrent write collisions.
- **Reasoning collision**: `ReasoningScopeRegistry` detects overlapping agent keywords and relays token-weighted findings across roles.
- **Runner internals**: role allowlist enforcement, `laneCycleMax`, execute_skill / load_skill_prompt wiring, append-only per-run trace with 5MB bloat guard.
- Harness name defaults to `research-analysis`; custom harness via `.free-llm-mcp/harness/<name>.yaml`.

## Parameters (common)

- `action` (required); `goal` (required for `deploy`); `runId` (required for non-deploy actions).
- `harness`, `workspace_root`, `maxTokens`, `role`, `followupContext`, `limit`, `approvalId`, `note`.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Tool overview & schemas | [references/agent_harness.md](../../references/agent_harness.md) |
| Runner, store, handoff, monitor | [subsystems/harness-runner.md](../../subsystems/harness-runner.md) |
| Reasoning strategies, Laya bridge, thought DAG | [subsystems/harness-reasoning.md](../../subsystems/harness-reasoning.md) |
| Policy: lane cycles, workspace root checks | [subsystems/harness-policy.md](../../subsystems/harness-policy.md) |

## Limitations

- Single research role per run in this version; multi-role via `rerun`/`reorchestrate`.
- Approvals bind to exact call identity — approving one call never authorizes another.
- State is per run; `paused_approval` resumes only with a matching approved `approvalId`.

## Output format

1. `deploy` → `{ success, run }`; `status` → `{ success, run, pendingApprovals }`.
2. `approvals` → list; `approve`/`reject` → `{ success, approval }`; `trace`/`tasks` → events/tasks arrays.
