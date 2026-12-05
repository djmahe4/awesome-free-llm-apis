# Grounding Evaluation (`scripts/smoke/ca_eval.ts`)

## Purpose

Runs planted-hallucination fixtures against real pipeline components with no LLM call, catching regressions in grounding and context verification.

## Fixture Types

- Nonexistent function name in goal
- Invented target file path
- Wrong argument count
- Stale cached result or wiki claim whose source changed on disk
- Distractor-heavy workspace
- Human edits to `hypotheses.md`
- Dashboard per-action inputs

## Outputs & CI Gate

- Writes `scripts/smoke/results/latest.json` (per-fixture result, passing checks, timing) and compares against committed `scripts/smoke/results/baseline.json`.
- Fails if any fixture fails, disappears, or has fewer passing checks than baseline, or if catch rate falls / false-block rate rises.
- Appends each run to `scripts/smoke/results/history.jsonl` (gitignored).

## Commands

```bash
npm run eval:grounding
npm run eval:grounding -- --update-baseline
```
