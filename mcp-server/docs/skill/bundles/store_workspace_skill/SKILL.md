---
name: store_workspace_skill
description: Harvest structured knowledge and scripts into the workspace as a reusable skill — structured what/why/files fields, optional background script generation.
---

# store_workspace_skill — Skill Harvest

## When to Use

- Persist complex research or multi-step implementations as a reusable skill.
- Prefer over raw string memory when an output exceeds ~2000 tokens and will be re-read later.
- Capture scripts alongside narrative knowledge (`scripts` map of filename → code).

## Parameters

- `name` (required): Lowercase-hyphenated skill slug (e.g. `cas-checkpointing`).
- `description` (required): One-sentence description of the skill and when to trigger it.
- `what` (required): Array of key decisions, findings, or implementation details.
- `why`: Supporting rationale / background context.
- `files`: Files modified or referenced.
- `example`: Code snippet or usage example.
- `scripts`: Map of script filename → instruction or code content.
- `workspace_root` (required): Absolute path to the workspace root.
- `sessionId`: Identifies a background script-generation run.
- `script_instructions`: Map of filename → instruction; when present, script generation runs in the background (call returns `status: "running"` + `sessionId`; poll with `pollAction: "status"`).

## How it Works

Writes a structured SKILL.md (frontmatter + what/why/files/example/scripts) under the workspace skills store. With `script_instructions`, internal generation of one or more scripts runs in the background — poll until final result returns.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference | [references/store_workspace_skill.md](../../references/store_workspace_skill.md) |

## Limitations

- `name` must be lowercase-hyphenated; duplicates overwrite the prior skill of the same name.
- Background script generation can be aborted via `pollAction: "abort"` but is not instantly cancellable mid-LLM-call.
- Stored as markdown only — binary assets are out of scope.

## Output format

1. Synchronous: `{ success, skill }` with the written skill record.
2. Background: `{ status: "running", sessionId }`, then `{ status: "done", result }` on poll.
