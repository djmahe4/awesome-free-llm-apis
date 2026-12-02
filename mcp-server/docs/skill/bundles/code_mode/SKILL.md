---
name: code_mode
description: Code-mode execution surface — structured JSON I/O with agent-facing self-description, schema validation, and safety guardrails.
---

# code_mode — Code-Mode CLI Surface

## When to Use

- Invoke structured, schema-validated tool execution with machine-readable results.
- Rely on explicit error contracts and exit codes instead of free-form text.
- Integrate tools into agent pipelines that require self-describing interfaces.

## Key Capabilities

- Structured JSON output for every command (predictable parse shape).
- Self-describing interfaces: tools expose schemas agents can read before calling.
- Input contracts + safety guardrails (validated params, blocked shell syntax).
- Deterministic exit codes for success/failure classification.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Code-mode logic & contracts | [references/code-mode-logic.md](../../references/code-mode-logic.md) |

## Limitations

- Structured surface only — not a general shell; shell-style chaining/quotes are rejected by guardrails.
- Schemas are authoritative for params; unknown fields are dropped or error per tool contract.
- Agent-facing descriptions reflect registered tools at server start; restart to pick up new ones.

## Output format

1. JSON object per call: success payload or `{ error, detail }` with a stable failure shape.
2. Exit codes: `0` success, non-zero failure — map per documented code-mode contract.
