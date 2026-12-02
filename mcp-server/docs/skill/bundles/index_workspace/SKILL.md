---
name: index_workspace
description: Proactively index workspace files for semantic search — incremental by default, force full re-index, auto-excludes caches and graph metadata.
---

# index_workspace — Semantic Indexing

## When to Use

- Refresh semantic memory after significant code changes.
- Start a new session with a clean, up-to-date index.
- Recover from stale search results by forcing a full rebuild.

## Parameters

- `workspace_root` (required): Absolute path to the workspace root to index.
- `force` (optional): `true` wipes the existing index and rebuilds from scratch (self-healing).

## How it Works

- Hash-based tracking indexes only changed files (incremental by default).
- Automatic exclusion of caches, graph metadata, and userdir data.
- Returns counts so you can confirm coverage before relying on `search`.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference | [references/index_workspace.md](../../references/index_workspace.md) |

## Limitations

- Index is workspace-scoped; a different `workspace_root` is a different index.
- `force: true` is destructive to the prior index — use only when a rebuild is intended.
- Excluded paths (caches, graph metadata) are intentionally unsearchable.

## Output format

1. `IndexingResult` JSON: `{ totalFiles, indexedFiles, skippedFiles, errors }`.
2. Empty `errors` array on a clean pass; non-empty entries name the failing paths.
