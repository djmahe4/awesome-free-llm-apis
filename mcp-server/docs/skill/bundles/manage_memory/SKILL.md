---
name: manage_memory
description: Persistent workspace-aware memory across sessions — key-value store, wiki pages, DAG node graph with Ebbinghaus decay, ADRs, Eisenhower matrix, and Pomodoro tracking.
---

# manage_memory — Workspace Memory

## When to Use

- Persist findings, decisions, or context that must survive across turns and sessions.
- **Pre-planning (non-trivial tasks)**: call `adr_list` (past architecture decisions) and `eisenhower_list` (open backlog) first — cheap checks that prevent re-deciding or duplicating existing work. Treat as a standard pre-planning step the same way you'd `search` memory first.
- Record architecture decisions so future sessions honor them instead of re-litigating.
- Maintain a searchable semantic wiki of the codebase and project notes.
- Track task priority and focus sessions alongside the work itself.

> [!IMPORTANT]
> **Before planning or acting on a non-trivial task**: call `adr_list` and `eisenhower_list`. This is a standard pre-planning step for any workspace task.

## Actions

- `search` / `list` / `stats` / `clear`: Key-value workspace memory and compression stats.
- `wiki_write` / `wiki_search` / `wiki_list` / `wiki_read`: Persistent markdown wiki pages.
- `node_add` / `node_link` / `node_list` / `node_get` / `node_review` / `graph_query`: DAG memory node/edge graph with Ebbinghaus decay.
- `adr_write` / `adr_list`: Architecture decision records (wiki pages in a dedicated `adr/` subdir, excluded from `wiki_search`/`wiki_list`).
- `eisenhower_add` / `eisenhower_list` / `eisenhower_complete`: Priority matrix (do/schedule/delegate/delete). `eisenhower_add` takes explicit `urgent`/`important` by default, or `autoClassify: true` to have an LLM infer them from task text — off by default, never triggers implicitly.
- `pomodoro_start` / `pomodoro_stop` / `pomodoro_list`: Focus-session timer tracking.

## Parameters (common)

- `workspace_root` (recommended): Absolute path scoping all memory operations.
- `query`: Search term for `search` / `wiki_search` (semantic/substring match).
- `title`, `content`: For `wiki_write` / `adr_write` / `wiki_read`.
- `limit`: Max results for `search` (default 10).
- `tags`: Per-node or per-page tags; `adr_write` always adds `adr`.

## Reference

- Full schemas, wiki maintainer, foldable DAG, claim verification, auto-ADR, compression, log compaction, and CAS checkpointing: see root `references/` (`manage_memory.md`, `memory-usage.md`, `compression.md`, `log-compaction.md`, `cas-checkpointing.md`).

## Dashboard HTTP Endpoint (RT Testing)

```bash
curl -s -X POST http://localhost:3000/api/tool \
  -H "Content-Type: application/json" \
  -d '{"tool":"manage_memory","params":{"action":"audit_documentation","workspace_root":"/abs/path","filePaths":["docs/skill/SKILL.md"]}}'
```

## Limitations

- Memory is workspace-scoped; passing a different `workspace_root` reads a different namespace.
- `node_add` rejects `.pptx`/`.docx` file paths; `node_link` rejects edges that would create a cycle.
- Wiki pages and ADRs are markdown-only; binary attachments are out of scope.

## Output format

1. Structured JSON per action (`nodes`, `tasks`, `adrs`, `page`, `stats`, or `success` + entity).
2. `search` returns an array of matching entries with metadata; empty array when no memory exists.

## Additional Actions
- `audit_file` — audits a single file for code/doc contract compliance.
- `decompose_task` — splits a complex goal into ordered subtasks.
- `resolve_workspace_lock` — confirms and clears an unextracted workspace lock.
