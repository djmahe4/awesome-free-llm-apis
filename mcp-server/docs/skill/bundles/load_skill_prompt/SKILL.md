---
name: load_skill_prompt
description: Discover and load dynamic agent skills — search the index, load by name, or list bundled skills with background downloads.
---

# load_skill_prompt — Dynamic Skill Loader

## When to Use

- Load a specific skill's `prompt.md` + `skill.yaml` into context by name.
- Search the agentic-awesome index for skills matching a goal/keywords.
- List bundled Hermes skills (`source: "hermes"`).
- Resume a multi-file skill download that was started earlier.

## Parameters

- `type` (required): `"load"` | `"search"` | `"list"`.
- `name` (required for `load`): Skill directory name under `.free-llm-mcp/skills/`.
- `keywords` (required for `search`): Terms to match against the skill index.
- `source` (optional): `"agentic-awesome"` | `"hermes"` (Hermes tried first, then agentic-awesome).
- `sessionId` (optional): Identifies a background download run across calls.
- `pollAction` (optional): `"run"` (default) starts/continues a download; `"status"` polls.
- `workspaceDir` (optional): Absolute path for local skill storage (defaults to user home).

## How it Works

- `load` of a multi-file skill downloads in the **background** — returns immediately with `status: "running"`; poll `pollAction: "status"` + same `sessionId` until the prompt loads.
- `search` matches the remote skill index; `list` enumerates bundled skills for the chosen source.
- Loaded prompts are injected into the conversation with references to their sibling files.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference | [references/load_skill_prompt.md](../../references/load_skill_prompt.md) |

## Limitations

- Skill availability depends on the remote index / local skill dirs; missing skills fail with not-found.
- Background downloads can take a while — poll `status`, don't re-fire `run`.
- `name` must match a directory under `.free-llm-mcp/skills/` exactly.

## Output format

1. `run` → loaded prompt content, or `{ status: "running" }` for background loads.
2. `status` → progress / final prompt for the given `sessionId`.
3. `search`/`list` → matching skill names + metadata.
