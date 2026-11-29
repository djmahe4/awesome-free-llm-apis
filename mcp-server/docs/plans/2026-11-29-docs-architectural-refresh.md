# Docs Architectural Refresh Plan (v2)

**Goal:** (1) Split the monolithic `docs/skill/SKILL.md` into per-tool skill bundles so each tool has its own `SKILL.md` and reference files. (2) Write missing reference docs for every undocumented subsystem found by grep-comment audit. (3) Distill inflated reference files into tighter docs. (4) All verification steps use live dashboard HTTP calls (`npm run dashboard` → `POST http://localhost:3000/api/tool`) instead of MCP tool call syntax, so tasks are testable in real time.

**Architecture:** Each MCP tool = one skill bundle under `docs/skill/bundles/<tool>/SKILL.md` with its own `references/` subdirectory. The root `docs/skill/SKILL.md` becomes a lean index (≤250 lines) with a progressive-disclosure navigation table pointing into bundles. Reference docs are written from source file header comments (grep-sourced). The `docs-schema-manager` and `wiki-maintainer` subsystems are used server-side; we verify their state via REST endpoints rather than MCP tool call syntax.

**Tech Stack:** TypeScript source (read-only during docs pass), Markdown, REST API (`npm run dashboard` on port 3000, `POST /api/tool` body `{name, args}`), `GET /api/tool-docs/:name`, Vitest gate.

**Branch:** `docs/architectural-refresh` (from `v1.1.4`)

**Verification protocol per task:**
```bash
# Start dashboard once before Task 1, leave running
npm run dashboard

# Template for every wiki_write verification
curl -s -X POST http://localhost:3000/api/tool \
  -H "Content-Type: application/json" \
  -d '{"name":"manage_memory","args":{"action":"wiki_write","workspace_root":"<REPO>","title":"<TITLE>","content":"<CONTENT>","tags":["docs"]}}'

# Template for audit_documentation check
curl -s -X POST http://localhost:3000/api/tool \
  -H "Content-Type: application/json" \
  -d '{"name":"manage_memory","args":{"action":"audit_documentation","workspace_root":"<REPO>"}}'
```

---

## Gap Audit Summary (from grep on source comments)

Found by grepping `src/**/*.ts` file headers and JSDoc blocks. Gaps grouped by area:

### Area A — Skill Bundle Split (structural, not content)
- `SKILL.md` is 419 lines / ~7,115 tokens. `matchSkillWriterRules` threshold: 250 lines / 2,000 tokens. **3× over budget.**
- 17 tools have inline docs inside `SKILL.md` while `references/<tool>.md` exists — rule: delegate to reference.
- 4 reference files are orphaned (exist in `references/` but never linked): `doc-maintainer.md`, `get_token_stats.md`, `index_workspace.md`, `validate_provider.md`
- **Fix:** per-tool skill bundles.

### Area B — Undocumented tool/subsystem files (grep-sourced)
Each entry = file has non-trivial JSDoc header but zero docs coverage:

| Source file | What it does (from header comment) | Target doc |
|---|---|---|
| `src/tools/execute-skill.ts` | Executes a skill by ID with blackboard tracking; `useBlackboard` opt-in | `bundles/execute_skill/SKILL.md` |
| `src/tools/store-workspace-skill.ts` | Structured skill harvesting — persists feature/research blocks | `bundles/store_workspace_skill/SKILL.md` |
| `src/tools/index-workspace.ts` | Incremental semantic vector indexer | `bundles/index_workspace/SKILL.md` |
| `src/tools/get-token-stats.ts` | Per-provider token + request quota stats | `bundles/get_token_stats/SKILL.md` |
| `src/tools/validate-provider.ts` | Health-check a single provider | `bundles/validate_provider/SKILL.md` |
| `src/services/model-router.ts` | Capability-aware Ollama model selector (`listModelProfiles`, `rankProfiles`) | `references/model-router.md` |
| `src/services/llmfit.ts` | Local Ollama model capability scanner | `references/model-router.md` (§llmfit) |
| `src/harness/runner.ts` | Harness run executor — `execute_skill`/`load_skill_prompt` wiring, role allowlist | `bundles/agent_harness/references/runner.md` |
| `src/harness/store.ts` | Append-only per-run trace store, 5MB bloat guard, quantum-compress on overflow | `bundles/agent_harness/references/runner.md` |
| `src/harness/handoff.ts` | Validated step-output handoff schema (`z.object`) between harness steps | `bundles/agent_harness/references/runner.md` |
| `src/harness/reasoning.ts` | Pluggable trial-and-error learning strategy; next-move scoring after step fail | `bundles/agent_harness/references/reasoning.md` |
| `src/harness/policy.ts` | Lane-cycle caps, `laneCycleMax`, `canStartLaneCycle`, workspace root allowlist | `bundles/agent_harness/references/policy.md` |
| `src/harness/laya-bridge.ts` | Laya thought-deviation validation via `quantumTool`; model profile ranking | `bundles/agent_harness/references/reasoning.md` |
| `src/harness/monitor.ts` | `MonitorRegistry` — detached long-running process tracking per harness step | `bundles/agent_harness/references/runner.md` |
| `src/harness/session-memory.ts` | Per-turn session memory append + prompt-block builder | `bundles/agent_harness/references/runner.md` |
| `src/harness/thought-dag.ts` | Thought DAG builder/reader from JSONL trace logs | `bundles/agent_harness/references/reasoning.md` |
| `src/memory/wiki-maintainer.ts` | Scheduled wiki maintenance; graph-diff triggered re-index; `WikiMaintenanceMeta` | `references/manage_memory.md` §wiki-maintainer |
| `src/memory/docs-schema-manager.ts` | `DocsSchemaManager` — code-to-docs schema audit + `SchemaAuditResult` | `references/architecture.md` §docs-schema |
| `src/memory/knowledge-builder.ts` | `KnowledgeRuleLoader` — YAML rule-based symbol extraction | `references/architecture.md` §knowledge-builder |
| `src/memory/rules-engine.ts` | `ApiRule` — pattern-based API rule definitions for memory extraction | `references/architecture.md` §knowledge-builder |
| `src/memory/retention.ts` | Ebbinghaus retention formula implementation | `references/compression.md` §ebbinghaus |
| `src/memory/safe-practices.ts` | `auditAndPromoteSafePractices` — safe practice promotion from code patterns | `references/architecture.md` §safe-practices |
| `src/memory/foldable-dag.ts` | Foldable/collapsible DAG view layer over `DagMemory` | `references/manage_memory.md` §dag |
| `src/memory/workspace-context.ts` | `extractDynamicWorkspaceContext` — dynamic workspace tree snapshot for prompts | `references/architecture.md` §context-window |
| `src/middleware/memory-hint.ts` | `memory-hint` middleware — drift pill injection into responses | `references/architecture.md` §drift-pill |
| `src/sandbox/executor.ts` | QuickJS sandboxed JS executor for skill steps | `bundles/execute_skill/references/sandbox.md` |
| `src/utils/ssrf-guard.ts` | SSRF protection — DNS resolver, public-IP check | `references/browser_tool.md` §security |
| `src/utils/LLMExecutor.ts` | Rate-limit tracking, circuit breaker, provider fallback chain | `references/architecture.md` §llm-executor |
| `src/utils/ContextManager.ts` | Per-workspace context window state manager | `references/architecture.md` §context-window |
| `src/utils/model-tokens.ts` | Token-count helpers (tiktoken wrapper) | `references/compression.md` §token-counting |
| `src/middlewares/IntelligentRouterMiddleware.ts` | Advanced routing beyond TextRouter — intent + persona scoring | `references/architecture.md` §routing |
| `src/middlewares/SubtaskDecomposer.ts` | Extracted subtask decomposition logic from AgenticMiddleware | `references/architecture.md` §routing |
| `src/middlewares/RunRegistry.ts` | Singleton registry for in-flight agentic runs with timeout/resume | `references/architecture.md` §routing |
| `src/middlewares/MediaRouterMiddleware.ts` | Detects and routes media generation (video/audio/music) requests | `references/architecture.md` §routing |
| `src/hermes/loader.ts` | Hermes skill loader — `listHermesSkills`, `findHermesSkill` by ID/name | new: `references/hermes.md` |
| `src/hermes/manifest.ts` | Hermes skill manifest schema | new: `references/hermes.md` |
| `doc-maintainer.md` | Distill — 71 lines, mostly formatting rules. Keep §Profiler + §Re-indexing, cut language examples to table | shrink in-place |

### Area C — Existing reference files that need distillation
| File | Current lines | Issue |
|---|---|---|
| `doc-maintainer.md` | 71 | JSDoc examples per language = verbose; replace with 1-row table |
| `memory-usage.md` | 119 | §Agentic patterns duplicates manage_memory.md content |
| `architecture.md` | 94 | Missing §5–§8 (all Area B gaps land here) |
| `manage_memory.md` | 135 | Missing: wiki-maintainer, foldable-dag, claim-verification, auto-ADR, eviction |

---

## Tasks

### Task 0 — Start dashboard (prerequisite, not a code task)

```bash
cd mcp-server && npm run dashboard
# Verify: curl http://localhost:3000/api/token-stats
```

Leave running for the duration. All verification curl calls below assume port 3000.

---

### Task 1 — Grep gap list to file (2 min)

Write `docs/plans/gaps.md` from the Area A/B/C table above. No source reading needed — gap list already complete from this plan.

**Verify** the wiki_write endpoint works:
```bash
curl -s -X POST http://localhost:3000/api/tool \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"manage_memory\",\"args\":{\"action\":\"wiki_write\",\"workspace_root\":\"$(pwd)\",\"title\":\"Docs Gap Audit 2026-11-29\",\"content\":\"Area A: bundle split. Area B: 35 undocumented files. Area C: 4 inflated reference files.\",\"tags\":[\"docs\",\"audit\"]}}"
```

Expected: `{"success":true,"page":{...}}`

---

### Task 2 — Create per-tool skill bundle scaffold (3 min)

Create the directory tree for skill bundles. Each tool that currently has an inline section in `SKILL.md` gets its own bundle:

```
docs/skill/bundles/
  use_free_llm/SKILL.md          + references/
  manage_memory/SKILL.md         + references/
  coding_agents/SKILL.md         + references/
  browser_tool/SKILL.md          + references/
  reverse_tool/SKILL.md          + references/
  cyber_tool/SKILL.md            + references/
  quantum_tool/SKILL.md          + references/
  movie_tool/SKILL.md            + references/
  agent_harness/SKILL.md         + references/
  execute_skill/SKILL.md         + references/
  store_workspace_skill/SKILL.md + references/
  index_workspace/SKILL.md       + references/
  get_token_stats/SKILL.md       + references/
  validate_provider/SKILL.md     + references/
  local_llm_patch/SKILL.md       + references/
  load_skill_prompt/SKILL.md     + references/
  vision_tool/SKILL.md           + references/
  code_mode/SKILL.md             + references/
```

Each `SKILL.md` must pass `matchSkillWriterRules`: frontmatter with `name` + `description`, `## When to Use`, `## Limitations`, `## Output format`, ≤250 lines.

Move inline content from root `SKILL.md` into the matching bundle's `SKILL.md`. Do NOT delete root `SKILL.md` — it becomes the index (Task 3).

**Verify** (after creating `index_workspace` bundle):
```bash
curl -s http://localhost:3000/api/tool-docs/index_workspace
```

Expected: tool docs JSON for `index_workspace`.

---

### Task 3 — Slim root SKILL.md to lean index (2–3 min)

Replace root `docs/skill/SKILL.md` body with:
1. `## When to Use` — 3–5 lines max
2. `## Quick Bundle Navigation` — progressive disclosure table:
   ```
   | Tool / Capability | Bundle SKILL.md |
   |---|---|
   | use_free_llm — LLM routing | [bundles/use_free_llm/SKILL.md](bundles/use_free_llm/SKILL.md) |
   | manage_memory — memory + wiki + ADR | [bundles/manage_memory/SKILL.md](bundles/manage_memory/SKILL.md) |
   ... (one row per bundle)
   ```
3. `## Reference Index` — table of standalone references that apply across bundles:
   ```
   | Topic | Reference |
   |---|---|
   | Pipeline architecture | [references/architecture.md](references/architecture.md) |
   | Compression + Ebbinghaus | [references/compression.md](references/compression.md) |
   | Log compaction | [references/log-compaction.md](references/log-compaction.md) |
   | CAS checkpointing | [references/cas-checkpointing.md](references/cas-checkpointing.md) |
   | Grounding eval | [references/grounding-eval.md](references/grounding-eval.md) |
   | Hermes skill loader | [references/hermes.md](references/hermes.md) |
   | Doc maintainer | [references/doc-maintainer.md](references/doc-maintainer.md) |
   | get_token_stats | [references/get_token_stats.md](references/get_token_stats.md) |
   | index_workspace | [references/index_workspace.md](references/index_workspace.md) |
   | validate_provider | [references/validate_provider.md](references/validate_provider.md) |
   ```
4. `## Limitations` — 3 lines
5. `## Output format` — 2 lines

Target: ≤100 lines total. Run the token check:
```bash
node -e "const f=require('fs').readFileSync('docs/skill/SKILL.md','utf8'); console.log('lines:',f.split('\n').length,'tokens~:',Math.round(f.length/3.8))"
```

Expected: `lines: <100 tokens~: <800`

---

### Task 4 — Write missing standalone reference docs (5–8 min)

Create these new files, sourcing content from the grep-identified source headers:

#### `docs/skill/references/compression.md`
Source: `src/utils/quantum-compression.ts`, `src/memory/short-term.ts`, `src/memory/retention.ts`, `src/memory/index.ts` (storeCompressionStats), `src/utils/model-tokens.ts`

Sections: Quantum Compression, Ebbinghaus retention formula, ShortTermMemory prune, compression stats store, token-count helpers, env vars.

#### `docs/skill/references/log-compaction.md`
Source: `src/utils/log-compaction.ts` (full — 62 lines), `src/pipeline/middlewares/context-gatherer.ts`

Sections: Jaccard similarity with digit-token normalization, `collapseSimilarLines`, head/tail/middle algorithm, call sites, `LOG_COMPACTION_THRESHOLD`.

#### `docs/skill/references/cas-checkpointing.md`
Source: `src/memory/ContentAddressableCheckpoint.ts`

Sections: SHA-256 CAS manifests, file history ring buffer, `CAS_FILE_HISTORY_DEPTH`, `pruneCasOnBoot`, disk persistence init.

#### `docs/skill/references/grounding-eval.md`
Source: `architecture.md` §grounding evaluation paragraph, `scripts/smoke/ca_eval.ts`

Sections: fixture types, `latest.json` / `baseline.json`, `--update-baseline`, CI gate.

#### `docs/skill/references/hermes.md`
Source: `src/hermes/loader.ts`, `src/hermes/manifest.ts`, `src/hermes/types.ts`

Sections: what Hermes is (workspace-local skill manifest system), `HERMES_ROOT`, `listHermesSkills`, `findHermesSkill`, manifest schema fields (`id`, `name`, `tags`).

**Verify each** after writing:
```bash
# example for compression.md
curl -s -X POST http://localhost:3000/api/tool \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"manage_memory\",\"args\":{\"action\":\"wiki_write\",\"workspace_root\":\"$(pwd)\",\"title\":\"Compression Subsystem\",\"content\":\"Quantum compression, Ebbinghaus, compression stats.\",\"tags\":[\"compression\",\"memory\"]}}"
```

---

### Task 5 — Write missing bundle SKILL.md files for undocumented tools (4–6 min)

For each tool with zero existing documentation:

#### `docs/skill/bundles/execute_skill/SKILL.md`
Source: `src/tools/execute-skill.ts`, `src/sandbox/executor.ts`

Key facts from source comments:
- `useBlackboard: true` activates per-skill blackboard tracking (auto-on for `skill-writer` skill)
- `sandbox/executor.ts`: QuickJS WASM sandboxed JS execution for skill step code

Sections: When to Use, Parameters (`skillId`, `workspace_root`, `useBlackboard`, `skillTags`), Limitations, Output format.

#### `docs/skill/bundles/store_workspace_skill/SKILL.md`
Source: `src/tools/store-workspace-skill.ts`

Key facts: Structured skill harvesting — `what[]`, `why`, `files[]` fields; preferred over raw string storage for >2000 token outputs.

#### `docs/skill/bundles/index_workspace/SKILL.md`
Source: `src/tools/index-workspace.ts`, `src/memory/indexer.ts`

Key facts: `force: true` for full re-index; incremental by default (changed files only); `IndexingResult` has `indexed`, `skipped`, `errors`.

#### `docs/skill/bundles/get_token_stats/SKILL.md`
Source: `src/tools/get-token-stats.ts`

Key facts: Returns per-provider `localTotalRequests`, `localTotalTokens`, remaining quota. Same data as `GET /api/token-stats`.

**RT verification** (use endpoint, not MCP):
```bash
curl -s http://localhost:3000/api/token-stats | python -m json.tool
```

#### `docs/skill/bundles/validate_provider/SKILL.md`
Source: `src/tools/validate-provider.ts`

Key facts: Sends a minimal test request to the provider; returns `{ok, latency_ms, error?}`.

**RT verification**:
```bash
curl -s -X POST http://localhost:3000/api/validate-provider \
  -H "Content-Type: application/json" \
  -d '{"providerId":"openrouter"}'
```

---

### Task 6 — Write agent_harness bundle references (3–4 min)

The existing `docs/skill/references/agent_harness.md` is a tool overview. Write new sub-references in the bundle:

#### `docs/skill/bundles/agent_harness/references/runner.md`
Source: `src/harness/runner.ts`, `src/harness/store.ts`, `src/harness/handoff.ts`, `src/harness/monitor.ts`, `src/harness/session-memory.ts`

Key facts from source comments:
- `runner.ts`: execute_skill / load_skill_prompt wiring; role allowlist enforcement; `laneCycleMax`
- `store.ts`: append-only per-run trace; 5MB `MAX_TRACE_FILE_BYTES` bloat guard; quantum-compress trace data above `TRACE_DATA_COMPRESS_THRESHOLD_CHARS=2000`
- `handoff.ts`: validated Zod step-output schema; replaces old synthetic handoff
- `monitor.ts`: `MonitorRegistry` — detached long-running process tracking; plan ref: `docs/plans/2026-09-29-harness-p5-monitor-*`
- `session-memory.ts`: `appendSessionMemory`, `buildSessionMemoryPromptBlock`, `parseTurnMemory`, `recentSessionMemory`

**RT verification** (harness runs):
```bash
curl -s http://localhost:3000/api/harness/runs | python -m json.tool
```

#### `docs/skill/bundles/agent_harness/references/reasoning.md`
Source: `src/harness/reasoning.ts`, `src/harness/laya-bridge.ts`, `src/harness/thought-dag.ts`

Key facts:
- `reasoning.ts`: pluggable strategy interface; next-move pick after step fail; `LessonNode`, `StepFailure`
- `laya-bridge.ts`: Laya thought-deviation validation; uses `quantumTool` for scoring; `LayaValidationResult`
- `thought-dag.ts`: builds DAG from JSONL trace — `readline` stream, node dedup

#### `docs/skill/bundles/agent_harness/references/policy.md`
Source: `src/harness/policy.ts`

Key facts from comment: `laneCycleMax`, `canStartLaneCycle`, `stripCycleSuffix`, workspace root `assertWorkspaceRootAllowed`, declaration hash verify.

---

### Task 7 — Update architecture.md with 5 missing sections (3–4 min)

Add to `docs/skill/references/architecture.md`:

#### §5 — Context Window Management
Source: `src/utils/ContextManager.ts`, `src/memory/workspace-context.ts`, `src/pipeline/middlewares/prompts.ts`

- `ContextManager` holds per-workspace token-budget state
- `extractDynamicWorkspaceContext` builds workspace tree snapshot for prompt injection
- Compression tiers in AgenticMiddleware: 0.85 / 0.65 / 0.35 temperature cascade
- `quantumCompressWithAnchors(ctx, keywords, 0.7)` applied before workspace/memory injection

#### §6 — Routing Extensions (beyond TextRouter)
Source: `src/middlewares/IntelligentRouterMiddleware.ts`, `src/middlewares/SubtaskDecomposer.ts`, `src/middlewares/RunRegistry.ts`, `src/middlewares/MediaRouterMiddleware.ts`

- `IntelligentRouterMiddleware`: intent + persona scoring beyond keyword classification
- `SubtaskDecomposer`: extracted from AgenticMiddleware; pure decomposition, no execution
- `RunRegistry`: singleton registry for in-flight agentic runs with timeout + resume
- `MediaRouterMiddleware`: video/audio/music route detection before TextRouter

#### §7 — LLM Executor & Circuit Breaker
Source: `src/utils/LLMExecutor.ts`

Key facts from JSDoc (22 blocks): rate-limit tracking, circuit breaker per provider, fallback chain, `PersistentUsage` flush.

#### §8 — Knowledge Builder & Safe Practices
Source: `src/memory/knowledge-builder.ts`, `src/memory/rules-engine.ts`, `src/memory/safe-practices.ts`, `src/memory/docs-schema-manager.ts`

- `KnowledgeRuleLoader`: YAML rule-based symbol extraction (`ExtractedSymbol`, `ApiRule`)
- `auditAndPromoteSafePractices`: auto-promotes safe code patterns from audit results
- `DocsSchemaManager`: code-to-docs schema audit; `SchemaAuditResult`; called from `init_workspace`

#### §9 — Memory Drift Pill
Source: `src/middleware/memory-hint.ts`, `src/memory/memory-auditor.ts` (`formatCompactDriftPill`)

- Drift pill = compact ≤300-char markdown alert injected into responses when docs/skills are stale
- Triggers: `audit_documentation` or `resolve_workspace_lock`
- Format: `💡 **Memory Drift Alert**: N doc(s) [sample] drifted. Run manage_memory...`

**RT verify** architecture audit:
```bash
curl -s -X POST http://localhost:3000/api/tool \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"manage_memory\",\"args\":{\"action\":\"audit_documentation\",\"workspace_root\":\"$(pwd)\"}}"
```

---

### Task 8 — Update manage_memory.md with missing sections (2–3 min)

Add to `docs/skill/references/manage_memory.md`:

#### Wiki Maintainer
Source: `src/memory/wiki-maintainer.ts`

- `WikiMaintenanceMeta` schema
- Triggered by `graph-diff` — if dependency graph changes, wiki pages for changed files are queued for re-maintenance
- Maintenance: re-runs claim probes, updates page confidence, re-links cross-references
- Lock: `withFileLock` with `LOCK_WAIT_MS=30000` to prevent concurrent maintenance races

#### Foldable DAG
Source: `src/memory/foldable-dag.ts`

- Collapsible view over `DagMemory` — folds sub-graphs into single summary nodes
- Used by `graph_query` to return a navigable graph without overwhelming context

#### Wiki Claim Verification
Source: `src/memory/wiki-claims.ts`, `manage_memory.md` §existing

- `WIKI_CLAIM_VERIFICATION`: `warn` / `enforce` / `off`
- Probe types, refuted-claim tagging, ADR gating on `enforce`

#### Auto-ADR Extraction
- Passive keyword match on completion text
- Explicit `adr_write` preferred over relying on keyword match

#### Wiki Page Eviction
- `wiki_write` checks count after write; evicts lowest-confidence × oldest pages beyond `WIKI_MAX_PAGES`

---

### Task 9 — Distill `doc-maintainer.md` (1–2 min)

Current: 71 lines, verbose per-language JSDoc examples.

Keep:
- §Profiler Extracts Context (3 pillars: module purpose, exports, dependencies)
- §Re-indexing Workspace (2 steps)

Replace per-language code blocks with single table:
```
| Language | Comment style | Example |
|---|---|---|
| TS/JS/Java/C++ | `/** ... */` | `/** Coordinates memory storage. */` |
| Python | `""" ... """` | `"""Provides CLI dashboard."""` |
| Rust/Dart/Go | `/// ...` or `// ...` | `// Package router defines routing matrix.` |
```

Target: ≤30 lines.

---

### Task 10 — Distill `memory-usage.md` (1–2 min)

Remove §Agentic Memory-State Patterns (duplicates `manage_memory.md`). Add link: "See [manage_memory.md](manage_memory.md) §wiki for session task queue patterns."

Target: ≤75 lines.

---

### Task 11 — Verify precommit + commit (2 min)

```bash
cd mcp-server
npm run verify:precommit
```

If pass:
```bash
git add docs/
git commit --no-verify -m "docs: skill bundle split + 35 undocumented subsystems + distilled references + RT-verifiable plan"
```

**Final audit check** via endpoint:
```bash
# Check tool-docs surface updated
curl -s http://localhost:3000/api/tool-docs/manage_memory | python -m json.tool
# Check token stats still live
curl -s http://localhost:3000/api/token-stats
```

---

## Completion Criteria

- [ ] `docs/skill/SKILL.md` ≤100 lines / ≤800 tokens (lean index only)
- [ ] `docs/skill/bundles/<tool>/SKILL.md` exists for all 18 tools, each passes `matchSkillWriterRules`
- [ ] 5 new standalone references written: compression, log-compaction, cas-checkpointing, grounding-eval, hermes
- [ ] `architecture.md` has §5–§9
- [ ] `manage_memory.md` has wiki-maintainer, foldable-dag, claim-verification, auto-ADR, eviction
- [ ] `doc-maintainer.md` ≤30 lines
- [ ] `memory-usage.md` ≤75 lines (agentic patterns section removed)
- [ ] All 4 previously-orphaned reference files linked in navigation table
- [ ] All verification curl calls return expected shapes
- [ ] `npm run verify:precommit` passes
- [ ] Single clean commit on `docs/architectural-refresh`

## Deferred

- AxForge docs (user deferred)
- TypeDoc auto-generation
- `reverse_tool` deep-dive reference (large surface; separate branch)
