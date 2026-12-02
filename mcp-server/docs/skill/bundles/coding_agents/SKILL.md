---
name: coding_agents
description: Autonomous multi-file refactoring and feature implementation engine implementing the OMP (oh-my-pi) architecture with DAG task planning, AST rewriting, and an assumption gate.
---

# coding_agents — Multi-file Coding Engine

## When to Use

- Multi-file refactoring or feature work that spans more than one source file.
- Goals that benefit from a written plan (`tasks.md`) with pause/resume checkpoints.
- Safe autonomous edits guarded by workspace verification (assumption gate, refusal guard).
- Cross-language edits needing AST-aware rewrites (TS/JS, Python, Rust, Go, C, HTML/CSS).

## Actions

- `plan` (or `pauseOnTaskPlan: true`): decompose the goal into `tasks.md` and pause for review.
- `execute` (default): run the goal directly (dryRun default true for sync plan/rollback).
- `resume`: advance the next pending `tasks.md` task.
- `status`: poll a background run started by a dryRun:false call.
- `abort`: cancel an in-progress background run (queue stays resumable).

## Key Capabilities

- **DAG Workflow**: `tasks.md` creation, pause, and resume cycle with active task context passing.
- **Target Files & Doc Filter**: Default code auto-scan ignores `docs/`, `site/`, and `.md` files; explicit `targetFiles` overrides allow targeting markdown/markup safely.
- **Automatic Wiring Discovery**: Auto-detects parent barrel files (`index.ts`) and consumer modules when creating new target files.
- **Multi-Tier AST Rewriting**: In-memory `ts-morph` compiler AST for TS/JS, `@ast-grep/cli` (tree-sitter) for Python/Rust/Go/C/HTML/CSS, and safe token regex for plain text.
- **Refusal Guard**: Rejects canned refusal messages, logging actionable failure diagnostics.
- **Assumption Gate**: Before editing, the goal's named code and target files are checked against the workspace (no model involved) and recorded in `hypotheses.md`. `hypothesisGate` in `.free-llm-mcp/coding-agents.json` is `off`, `warn` (default), or `enforce` (stop before any edit).

## Parameters (common)

- `goal` (required): The refactoring, feature addition, or bugfix objective.
- `workspaceRoot`: Defaults to current working directory; code patches are hard-blocked outside it.
- `targetFiles`: Explicit list of files to edit/create (bypasses RAG location).
- `dryRun`: `true` (default) returns a line-anchored patch plan without mutating disk; `false` runs in the background.
- `verifyCommand`: Allowlisted runner (`npx`, `npm`, `pnpm`, `yarn`, `node`, `pytest`, `python`, `go`, `cargo`, `dotnet`, `mvn`, `gradle`, `make`) executed before/after an apply.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full parameter & repair-loop reference | [references/coding_agents.md](../../references/coding_agents.md) |
| Skill creation for `execute_skill` | [references/code-mode-logic.md](../../references/code-mode-logic.md) |

## Limitations

- Patches cannot modify `tasks.md` or grant their own approval (human-in-the-loop is enforced).
- Code patches are hard-blocked outside `workspaceRoot`; no shell syntax or quoted commands in `verifyCommand`.
- Background runs (dryRun:false) may take minutes for large goals; poll `status` instead of re-sending.

## Output format

1. Dry-run: line-anchored patch plan (no disk mutation).
2. Execution: `status` (`running`/`completed`/`failed`) plus per-task blackboard logs in `tasks.md`.
3. On failed check: `result.verification.repairBrief` with the failing output; files rolled back.
