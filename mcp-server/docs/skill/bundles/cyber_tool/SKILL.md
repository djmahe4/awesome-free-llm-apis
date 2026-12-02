---
name: cyber_tool
description: Educational cyber security coach plus registry and wiki manager for security binaries (sqlmap, nmap, ffuf) with CTF decision graphs and tool run-suggestion memory.
---

# cyber_tool — Security Coach & Tool Registry

## When to Use

- Learning or teaching authorized security testing techniques (CTF, lab, consent targets).
- Looking up how to run a registered security tool (sqlmap, nmap, ffuf) with grounded guidance.
- Maintaining CTF decision graphs and per-tool run suggestions across a session.
- Registering new tool sources (GitHub, apt, Docker) into the local registry.

## Actions

`list_tools` | `get_tool` | `register_tool` | `wiki_lookup` | `learn` | `coach` | `save_graph` | `load_graph` | `tool_memory` | `osint` | `osint_status` | `run_action` | `resolve_tool`.

## Parameters

- `action` (required): One of the actions above.
- `toolName` (optional): Security tool name (e.g. `sqlmap`, `nmap`, `ffuf`).
- `sessionId` (optional): Session/CTF-challenge id — keys progress records and decision graphs.
- `goal` (optional): Natural-language objective for `learn` (e.g. "find SQLi on a lab web app").
- `bridge` / `actionName` / `args`: For `run_action`, dispatched to a project-declared bridge subprocess (argv only, no shell) gated by `.free-llm-mcp/bridges.json`.
- `authorization` (required for `run_action`): `ctf` | `lab` | `consent` framing for the target.

## How it Works

Manages dynamic security binary URL resolution and CTF decision-graph nodes in wiki namespace `ctf-graph/{sessionId}`. The tool never executes commands itself — teaching, registry, and wiki actions are read/write knowledge operations; only `run_action` spawns an explicitly declared bridge, and only with authorization framing.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference & examples | [references/cyber_tool.md](../../references/cyber_tool.md) |
| Keyword steering for cyber coaching | [bundles/use_free_llm/SKILL.md](../use_free_llm/SKILL.md) |

## Limitations

- Educational/registry tool: it teaches commands, it does not run them — except `run_action`, which requires an authorized `ctf`/`lab`/`consent` target and a project-declared bridge.
- OSINT dorks run in the background; poll `osint_status` with the same `sessionId` + `target` until `searchStatus: "done"`.
- Decision graphs are per-session; use `save_graph`/`load_graph` to persist across sessions.

## Output format

1. Action-specific JSON (`tool`, `graph`, `skills`, `suggestions`, or `searchStatus`).
2. `run_action` returns bridge subprocess output (argv-only dispatch).
