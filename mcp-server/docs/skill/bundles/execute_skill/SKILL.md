---
name: execute_skill
description: Run a prompt using a local or Hermes skill's instructions — auto-extracts reference files, optional blackboard tracking, QuickJS sandbox for skill step code.
---

# execute_skill — Skill Execution

## When to Use

- Apply a loaded skill's SKILL.md instructions and reference files to a concrete input.
- Run skill-authored step code (sandboxed JS) as part of a skill workflow.
- Track per-skill progress on a blackboard for multi-step skills (e.g. `skill-writer`).

## Parameters

- `skill` (required): Name of the skill directory under `.free-llm-mcp/skills/` or a bundled Hermes skill.
- `input` (required): The prompt or instruction to run with the skill.
- `model` (optional): Specific model override.
- `workspace_root` (optional): Absolute path to the project root.
- `useBlackboard` (optional): `true` activates per-skill blackboard tracking (auto-on for the `skill-writer` skill).
- `skillTags` (optional): Tags to scope skill resolution.

## How it Works

1. Resolves the skill (workspace-local `.free-llm-mcp/skills/` or bundled Hermes manifest).
2. Automatically extracts relative file paths referenced in `SKILL.md` (e.g. `references/*.md`) and loads their contents.
3. Injects a 101-token Hermes adapter note when the skill is Hermes-sourced.
4. Executes the model with skill instructions + references + input.
5. Skill step code runs in a QuickJS WASM sandbox (`src/sandbox/executor.ts`).

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference | [references/execute_skill.md](../../references/execute_skill.md) |
| QuickJS sandbox internals | [subsystems/sandbox.md](../../subsystems/sandbox.md) |
| Hermes skill loader | [subsystems/hermes.md](../../subsystems/hermes.md) |

## Limitations

- Skill must exist under `.free-llm-mcp/skills/` or the bundled Hermes manifest; unknown names fail resolution.
- Blackboard state is workspace-scoped; wrong `workspace_root` reads a different blackboard.
- Sandbox is WASM QuickJS — no native module access.

## Output format

1. Model response text produced under the skill's instructions.
2. When blackboard is active, structured per-step progress records alongside the response.
