# Compression & Ebbinghaus Retention

## Quantum Compression (`src/utils/quantum-compression.ts`)

Lightweight, non-LLM text compressor used to bound prompt and trace sizes without a summarization round-trip.

- **Symbol density**: ratio of unique meaningful tokens (non-stop-words, with `+0.5` weight for paths, numbers, identifiers, and ports) to total tokens in a sentence.
- **`quantumCompress(text, temperature, focusTokens?)`**: retains the top `temperature` (`0..1`) fraction of sentences by symbol density, always preserving the first and last sentence. `temperature=1` returns text unchanged; `temperature=0` keeps only first/last.
- **`quantumCompressWithAnchors(text, keywords, temperature)`**: preserves sentences matching `keywords` verbatim and compresses the remainder.
- **Call sites**:
  - `AgenticMiddleware.ts`: progressive compression tiers (`0.85`, `0.65`, `0.35`) on subtask outputs.
  - `prompts.ts`: compresses workspace/memory context at `0.7` and injected guides at `0.75`.
  - `ShortTermMemory.getCompressed`: compresses retrieved entries on demand.
  - `HarnessStore` (`src/harness/store.ts`): compresses oversized trace events (`>2000` chars) at `0.5`.

## Short-Term Memory & Ebbinghaus Retention (`src/memory/short-term.ts`, `src/memory/retention.ts`)

- **Retention formula**: `R = e^(-t / halfLife)` where `t` is elapsed time since last review.
- **Throttled prune**: `ShortTermMemory.prune()` runs at most once every `60000ms` under normal operation, evicting entries that expired or decayed below `R < 0.05`.
- **Capacity eviction**: evicts entries with the lowest Ebbinghaus retention score when capacity is exceeded.

## Compression Stats (`src/memory/index.ts`)

- `storeCompressionStats(original, compressed, tool)` persists `{ tool, original, compressed, ratio, timestamp }` under long-term key `compression:stats`.
- `getCompressionStats()` returns recorded ratios; `manage_memory` `action: "stats"` exposes them (`ratio < 1.0` = efficient, `ratio > 1.5` = overhead).

## Token Counting (`src/utils/model-tokens.ts`)

- Tiktoken-backed helpers for estimating prompt and context-window token budgets.
