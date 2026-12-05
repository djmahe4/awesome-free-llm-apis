# Agent Harness Reasoning & Thought DAG

## Reasoning Strategy (`src/harness/reasoning.ts`)

- Pluggable trial-and-error learning interface (`createReasoningStrategy`).
- Scores conflicting options and selects the next move after a `StepFailure` using `LessonNode` history.

## Laya Bridge (`src/harness/laya-bridge.ts`)

- `validateThoughtDeviation` and `enforceDeviationPolicy` validate reasoning drift using `quantumTool` and rank model profiles via `services/model-router.ts`.

## Thought DAG (`src/harness/thought-dag.ts`)

- Streams JSONL trace logs via `readline` to construct and query a deduplicated thought DAG.
