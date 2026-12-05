# Log Compaction (`src/utils/log-compaction.ts`)

## Purpose

Deterministic, non-LLM deduplication of near-identical log and JSON lines in grep context, agentic briefs, and test-failure summaries.

## Algorithm

- **`jaccardSimilarity(s1, s2, preserve?)`**: normalizes digit-containing tokens to `#` (e.g. `"request 4312 took 18ms"` and `"request 4313 took 21ms"` share the same shape), tokenizes to lowercase sets, and computes Jaccard overlap. Markdown headers (`#`) and lines matching `preserve(s)` never match.
- **`collapseSimilarLines(lines, opts?)`**:
  1. Keeps the first `head` (default `3`) and last `tail` (default `3`) lines verbatim (clipped to `maxLineChars`, default `400`).
  2. Collapses contiguous middle runs where `jaccardSimilarity >= threshold` into the first line of the run plus `.. (N similar lines collapsed)`.

## Call Sites

- `src/pipeline/middlewares/context-gatherer.ts`: compaction guard on grep/graph context blocks.
- `src/harness/coding-agent-context.ts`: compacts agentic context briefs.
- `src/tools/coding-agents/verify-guard.ts`: compacts test-failure remainder to ~2 KB.

## Tuning

- **`LOG_COMPACTION_THRESHOLD`**: similarity threshold (`0..1`, default `0.82`).
