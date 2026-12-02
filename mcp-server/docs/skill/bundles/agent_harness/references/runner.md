# Agent Harness Runner & Store

## Runner (`src/harness/runner.ts`)

- Executes multi-step harness runs with role-based tool allowlists (`execute_skill`, `load_skill_prompt`).
- Enforces `laneCycleMax` and `canStartLaneCycle` policies per run.
- Integrates `RunRegistry`, `ContextManager`, `MonitorRegistry`, and `ThoughtDatasetWriter`.

## Trace Store (`src/harness/store.ts`)

- Append-only per-run trace log under `.free-llm-mcp/harness/<runId>/`.
- **Path safety**: `assertSafeRunId` validates `/^[A-Za-z0-9_-]{1,64}$/`.
- **Bloat guard**: `MAX_TRACE_FILE_BYTES` = `5MB` per run; trace data exceeding `TRACE_DATA_COMPRESS_THRESHOLD_CHARS` (`2000`) is compressed via `quantumCompressWithAnchors(..., 0.5)`.

## Handoff (`src/harness/handoff.ts`)

- Zod-validated step-output handoff schema (`buildHandoff`, `validateHandoff`) between harness steps.

## Monitor & Session Memory (`src/harness/monitor.ts`, `src/harness/session-memory.ts`)

- `MonitorRegistry`: in-process registry of detached long-running processes attached via `gatedDetach`.
- `session-memory.ts`: `appendSessionMemory`, `buildSessionMemoryPromptBlock`, `parseTurnMemory`, `recentSessionMemory`.
