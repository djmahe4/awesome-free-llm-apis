---
name: local_llm_patch
description: DEPRECATED — single-file patch generation via a local Ollama instance with workspace context enrichment; superseded by coding_agents.
---

# local_llm_patch — Local Patch (Deprecated)

## When to Use

- Legacy only — prefer `coding_agents` (plan/execute/resume with blackboard + repair loops).
- Still useful for a quick one-file patch when `coding_agents` overhead is unwanted and a local Ollama model is installed.

## Parameters

- `filePath` (required): Relative or absolute path to patch/create.
- `instruction` (required): What to change or add.
- `workspace_root` (optional): Root directory for context enrichment.
- `model` (optional): Specific local Ollama model; otherwise ranked list with first-choice + fallbacks.
- `temperature` (optional): Default 0 (deterministic edits).
- `think` (optional): `"off"` | `"auto"` | `"on"` for reasoning models.
- `allowCreate` (optional): Create the file if missing (default `true`).
- `sessionId` (optional): Audit-log correlation ID.

## How it Works

Ranks installed local coding models, enriches the request with workspace context, and returns a proposed patch (or file content for new files). Applies nothing itself — the caller applies the returned patch.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference | [references/local_llm_patch.md](../../references/local_llm_patch.md) |
| Successor tool | [references/coding_agents.md](../../references/coding_agents.md) |

## Limitations

- **Deprecated** — superseded by `coding_agents`; no repair loop, no plan/resume, no AST edits.
- Requires a running local Ollama instance with at least one coding model.
- Returns a proposal only; never writes files itself.
- No verification command integration.

## Output format

1. Proposed unified patch for the target file (or full content when `allowCreate` creates a file).
2. Failure surfaces the local model error; empty result when no model is installed.
