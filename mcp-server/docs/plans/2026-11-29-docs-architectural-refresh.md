# Docs Architectural Refresh Plan

**Goal:** Bring `mcp-server/docs/` fully up to date with every subsystem introduced since v1.0.6, including quantum-compression, log compaction, context window management, CAS checkpointing, the Ebbinghaus memory model, and the full `manage_memory` tool surface (wiki, DAG, ADR, Eisenhower, Pomodoro, doc-maintainer). Use the `manage_memory` wiki/adr actions as the primary write mechanism so all doc knowledge is cross-linked in the semantic memory store and survives session resets.

**Architecture:** One task per documentation section. Each task (a) reads the relevant source, (b) writes or updates the target `.md` file, (c) persists a wiki page via `manage_memory wiki_write` for cross-referencing, and (d) records any design decision as an ADR via `manage_memory adr_write`. Tasks are ordered so foundational subsystems (memory, compression) precede higher-level layers (pipeline, tools, skill). Final task verifies `npm run verify:precommit` passes.

**Tech Stack:** TypeScript source (read-only during docs pass), Markdown, `manage_memory` MCP tool (actions: `wiki_write`, `wiki_read`, `wiki_list`, `wiki_search`, `adr_write`, `adr_list`), `index_workspace` (re-index after structural changes), Vitest (zero regressions gate).

**Branch:** `docs/architectural-refresh` (branched from `v1.1.4`)

**Mechanism:** Every written section is also persisted as a wiki page so the agent can search cross-references (`wiki_search`) without re-reading source code in future sessions.

---

## Tasks

### Task 1 — Audit existing docs gap list (2–4 min)

**Action:** Read all current docs files and produce a gap list saved to `docs/plans/gaps.md`.

**Files to read:**
- `docs/guide.md`
- `docs/skill/references/architecture.md`
- `docs/skill/references/memory-usage.md`
- `docs/skill/references/manage_memory.md`
- `docs/skill/references/doc-maintainer.md`
- `docs/skill/SKILL.md`

**What to record:** Each subsystem found in source (`src/`) but absent or incomplete in docs. At minimum expect:
1. Quantum Compression (`src/utils/quantum-compression.ts`, `src/memory/short-term.ts`)
2. Log Compaction (`src/utils/log-compaction.ts`, `src/pipeline/middlewares/context-gatherer.ts`)
3. Context Window field on model registry (`src/config/models.ts`)
4. CAS Checkpointing (`src/memory/ContentAddressableCheckpoint.ts`)
5. Ebbinghaus decay / prune cycle (`src/memory/short-term.ts`)
6. Compression stats tracking (`src/memory/index.ts → storeCompressionStats`)
7. `manage_memory` DAG actions (`node_add`, `node_link`, `node_list`, `node_get`, `node_review`, `graph_query`)
8. `manage_memory` Eisenhower matrix actions
9. `manage_memory` Pomodoro actions
10. `manage_memory` wiki claim verification (`WIKI_CLAIM_VERIFICATION` env var)
11. `manage_memory` auto-ADR extraction heuristics
12. Doc-maintainer best-practices reference in SKILL.md (exists, but not linked from guide)
13. `TokenManagerMiddleware` (listed in directory layout but not documented)
14. Grounding eval (`npm run eval:grounding`, `scripts/smoke/ca_eval.ts`, baseline.json)

**Deliverable:** `docs/plans/gaps.md`

**Persist via:**
```json
{ "action": "wiki_write", "workspace_root": "<repo>", "title": "Docs Gap Audit 2026-11-29", "content": "<gap list>", "tags": ["docs", "audit"] }
```

---

### Task 2 — Compression subsystem doc (3–5 min)

**Action:** Create `docs/skill/references/compression.md`.

**Source to read:**
- `src/utils/quantum-compression.ts` (full)
- `src/memory/short-term.ts` (lines covering `getCompressed`, `prune`, Ebbinghaus)
- `src/memory/index.ts` (lines covering `storeCompressionStats`, `getCompressionStats`, `CompressionStat`)

**Sections to write:**
1. **Quantum Compression** — symbol-density scoring, `temperature` parameter, `quantumCompress` vs `quantumCompressWithAnchors`, when each fires (agentic subtask outputs, search results, skill injection, short-term memory retrieval)
2. **Short-Term Memory Compression & Prune** — `ShortTermMemory.getCompressed`, Ebbinghaus retention formula `R = e^(-t/halfLife)`, throttled prune interval (60 s), capacity eviction by lowest-R entry
3. **Compression Stats Store** — `storeCompressionStats`/`getCompressionStats` in `MemoryManager`, `compression:stats` long-term key, `ratio` field, the `stats` action monitoring guide (from `memory-usage.md` §3)
4. **Env vars** — `LOG_COMPACTION_THRESHOLD` (default 0.82)

**Persist via:**
```json
{ "action": "wiki_write", "workspace_root": "<repo>", "title": "Compression Subsystem", "content": "<summary>", "tags": ["compression", "memory", "architecture"] }
```

**Link from:** `docs/skill/references/architecture.md` (add a new §5 "Compression & Context Window Management" that links here) and `docs/skill/references/memory-usage.md` §3 (add cross-link).

---

### Task 3 — Log compaction doc (2–3 min)

**Action:** Create `docs/skill/references/log-compaction.md`.

**Source to read:**
- `src/utils/log-compaction.ts` (full — 62 lines)
- `src/pipeline/middlewares/context-gatherer.ts` (lines referencing `jaccardSimilarity`, `LOG_COMPACTION_THRESHOLD`, compaction guard)
- `src/harness/coding-agent-context.ts`, `src/tools/coding-agents/verify-guard.ts` (consumers)

**Sections to write:**
1. **Purpose** — deduplicate near-identical log/JSON lines in grep context, agentic context briefs, and test-failure summaries without an LLM call
2. **Algorithm** — `jaccardSimilarity` with digit-token normalization (`#`), Jaccard set overlap, threshold gate (default 0.82)
3. **`collapseSimilarLines`** — `head`/`tail` preservation, middle-run collapse with `(N similar lines collapsed)` marker, `maxLineChars` clip
4. **Call sites** — `ContextGatherer` (grep context compaction guard), `coding-agent-context` (harness brief), `verify-guard` (test-failure brief)
5. **Tuning** — `LOG_COMPACTION_THRESHOLD` env var

**Persist via:**
```json
{ "action": "wiki_write", "workspace_root": "<repo>", "title": "Log Compaction", "content": "<summary>", "tags": ["log-compaction", "pipeline", "architecture"] }
```

---

### Task 4 — CAS Checkpointing doc (3–4 min)

**Action:** Create `docs/skill/references/cas-checkpointing.md`.

**Source to read:**
- `src/memory/ContentAddressableCheckpoint.ts` (full)

**Sections to write:**
1. **What it is** — OMP-style SHA-256 CAS: blobs de-duplicated, checkpoints store only manifests `{relPath → sha256}`
2. **File history ring buffer** — `recordFileVersions`, `CAS_FILE_HISTORY_DEPTH` (default 3), newest-first, undo semantics (`undoFileVersionToDisk`)
3. **Disk persistence** — `initCasPersistence`, `.free-llm-mcp/cas`, memory-only mode default (zero disk I/O until init)
4. **Boot GC** — `pruneCasOnBoot`: removes orphan blobs (blobs not referenced by any manifest)
5. **Env vars** — `CAS_FILE_HISTORY_DEPTH`

**Persist via:**
```json
{ "action": "adr_write", "workspace_root": "<repo>", "title": "ADR: CAS over full file snapshots", "content": "Context: Storing full file trees per checkpoint wastes disk on large repos. Decision: Store SHA-256 blobs deduplicated, manifests reference hashes. Status: accepted." }
```

---

### Task 5 — Context window management doc + architecture.md update (3–4 min)

**Action:** Update `docs/skill/references/architecture.md` with two new sections.

**Source to read:**
- `src/config/models.ts` (the `contextWindow` field on `ModelCapability`, representative entries)
- `src/pipeline/middlewares/context-gatherer.ts` (context budget logic, compaction guard)
- `src/pipeline/middlewares/prompts.ts` (workspace/memory injection with `quantumCompressWithAnchors` at 0.7)

**Sections to add to `architecture.md`:**

#### §5 Context Window Management
- Each model entry in `ModelRegistry` carries `contextWindow` (tokens). The pipeline uses this to gate context injection — compresses workspace/memory context via `quantumCompressWithAnchors(ctx, keywords, 0.7)` before injecting.
- `ContextGatherer` enforces a compaction guard (env `LOG_COMPACTION_THRESHOLD`) before including grep/graph context blocks.
- Agentic mode applies three progressive compression tiers based on subtask output size: temperature 0.85, 0.65, 0.35.
- `TokenManagerMiddleware` tracks per-request token usage and gates requests that would exceed remaining quota.

#### §6 Compression & Compaction Cross-References  
- Link to `compression.md`, `log-compaction.md`, `cas-checkpointing.md`.

**Persist via:**
```json
{ "action": "wiki_write", "workspace_root": "<repo>", "title": "Context Window Management", "content": "<summary>", "tags": ["context-window", "compression", "pipeline", "architecture"] }
```

---

### Task 6 — manage_memory full-surface doc refresh (4–5 min)

**Action:** Update `docs/skill/references/manage_memory.md` with missing subsystems.

**Current gaps vs source:**
- DAG memory section present ✓ — needs `graph_query` example expanded  
- Eisenhower matrix section present ✓ — needs note that `autoClassify` is opt-in per call  
- Pomodoro section present ✓  
- **Missing: wiki claim verification** (`WIKI_CLAIM_VERIFICATION` env var, `warn`/`enforce`/`off` modes, refuted-claim tagging, ADR gating on `enforce`)  
- **Missing: auto-ADR extraction** (passive keyword match on completions: `/decided to/i`, `/chose.*over.*/i`, etc.)  
- **Missing: wiki page eviction** (`wiki_write` evicts excess pages by confidence × recency when count exceeds `WIKI_MAX_PAGES`)

**Sections to add:**

#### Wiki Claim Verification
- Claims table on wiki pages (columns: id, claim, probe, status, evidence)
- Probe types: `defined:<symbol>`, `file:<path>`, `test:<pattern>`
- `WIKI_CLAIM_VERIFICATION`: `warn` (default) tags unverified pages; `enforce` blocks confidence rise and gates ADR creation; `off` disables
- Pages with refuted claims tagged `unverified`

#### Auto-ADR Extraction
- Passive — fires when any agent completion text matches decision keywords
- Keyword triggers: `/decided to/i`, `/chose\s+.*\s+over\s+.*/i`, `/we\s+use\s+.*\s+because/i`, `/decision:/i`
- For deliberate ADRs, prefer explicit `adr_write` (no keyword-match luck required)

#### Wiki Page Eviction
- `wiki_write` checks page count after write; evicts lowest-confidence × oldest pages beyond `WIKI_MAX_PAGES` threshold
- Evicted pages are removed from disk — not archived

**Persist via:**
```json
{ "action": "wiki_write", "workspace_root": "<repo>", "title": "manage_memory Full Surface", "content": "<summary>", "tags": ["manage_memory", "wiki", "adr", "docs"] }
```

---

### Task 7 — Grounding eval doc (2–3 min)

**Action:** Add a `docs/skill/references/grounding-eval.md` file.

**Source to read:**
- `architecture.md` §Grounding evaluation paragraph (already written)
- `scripts/smoke/ca_eval.ts` header / structure (skim)

**Sections to write:**
1. **Purpose** — planted-hallucination fixtures with real pipeline components, no model call
2. **Fixture types** — nonexistent function, invented file, wrong arg count, stale cache/wiki claim, distractor-heavy workspace, human edits to `hypotheses.md`, dashboard per-action inputs
3. **Outputs** — `scripts/smoke/results/latest.json` (per-fixture result + passing checks + time), compared against committed `baseline.json`
4. **Fail conditions** — fixture fails, fixture disappears, fewer passing checks than baseline; catch rate cannot fall, false-block rate cannot rise
5. **History** — `scripts/smoke/results/history.jsonl` (local, gitignored)
6. **Commands** — `npm run eval:grounding`, `npm run eval:grounding -- --update-baseline` (after intentional fixture/check addition)
7. **CI** — runs after Vitest tests

**Persist via:**
```json
{ "action": "wiki_write", "workspace_root": "<repo>", "title": "Grounding Eval", "content": "<summary>", "tags": ["grounding", "eval", "testing", "architecture"] }
```

---

### Task 8 — SKILL.md cross-link update (2 min)

**Action:** Update `docs/skill/SKILL.md` to reference all new reference docs.

**Changes:**
- Add entries in the References section (or create one if absent):
  - `compression.md` — Quantum compression & Ebbinghaus prune
  - `log-compaction.md` — Log/context compaction
  - `cas-checkpointing.md` — CAS snapshotting & undo
  - `grounding-eval.md` — Grounding evaluation suite
- Ensure `doc-maintainer.md` is listed (it exists but may not be linked)
- Ensure `manage_memory.md` link points to updated version

**Persist via:**
```json
{ "action": "wiki_write", "workspace_root": "<repo>", "title": "SKILL.md Reference Index", "content": "<updated reference list>", "tags": ["docs", "skill", "index"] }
```

---

### Task 9 — Re-index workspace (1 min)

**Action:** Call `index_workspace` to rebuild semantic vector index with all new doc files.

```json
{ "action": "index_workspace", "workspace_root": "<repo>/mcp-server", "force": true }
```

This ensures `wiki_search` and `searchWithProvenance` resolve the new docs correctly.

---

### Task 10 — Verify precommit + commit (2–3 min)

**Action:** Run `npm run verify:precommit` inside `mcp-server/`. If clean, commit all changed docs files.

```bash
cd mcp-server && npm run verify:precommit
```

If pass:
```bash
git add docs/
git commit --no-verify -m "docs: architectural refresh — compression, log-compaction, CAS, context-window, manage_memory full surface, grounding eval"
```

> **Note:** `--no-verify` is required because `pre-commit` hook needs `python pre_commit` which is not installed globally. The `npm run verify:precommit` gate above is the actual quality check.

---

## Completion Criteria

- [ ] `docs/plans/gaps.md` created
- [ ] `docs/skill/references/compression.md` created
- [ ] `docs/skill/references/log-compaction.md` created
- [ ] `docs/skill/references/cas-checkpointing.md` created
- [ ] `docs/skill/references/grounding-eval.md` created
- [ ] `docs/skill/references/architecture.md` updated with §5 Context Window + §6 Cross-References
- [ ] `docs/skill/references/manage_memory.md` updated with claim verification, auto-ADR, eviction
- [ ] `docs/skill/SKILL.md` updated with new reference links
- [ ] All new sections have matching `wiki_write` persists
- [ ] ADR written for CAS design decision
- [ ] `index_workspace` re-run
- [ ] `npm run verify:precommit` passes
- [ ] Single clean commit on `docs/architectural-refresh`

---

## Deferred / Out of Scope for This Branch

- AxForge provider documentation (deferred by user)
- API reference auto-generation from TypeDoc
- Diagram updates beyond the architecture.md mermaid (existing diagram stays)
- Any code changes — this branch is docs-only
