# Docs Gap Audit — 2026-11-29

Source: grep over `src/**/*.ts` file headers and JSDoc blocks, cross-checked against `docs/skill/`.
Full plan: [2026-11-29-docs-architectural-refresh.md](2026-11-29-docs-architectural-refresh.md)

## Area A — Skill Bundle Split (structural)

- `docs/skill/SKILL.md` is 419 lines / ~7,115 tokens. `matchSkillWriterRules` threshold: 250 lines / 2,000 tokens — **3× over budget**.
- 17 tools have inline docs inside `SKILL.md` while `references/<tool>.md` exists (rule: delegate to reference).
- 4 reference files are orphaned (exist in `references/` but never linked): `doc-maintainer.md`, `get_token_stats.md`, `index_workspace.md`, `validate_provider.md`.
- **Fix:** per-tool skill bundles under `docs/skill/bundles/<tool>/SKILL.md` + lean root index.

## Area B — Undocumented tool/subsystem files (35 entries)

Each entry = source file has a non-trivial JSDoc header but zero docs coverage.

| # | Source file | What it does (from header comment) | Target doc |
|---|---|---|---|
| 1 | `src/tools/execute-skill.ts` | Executes a skill by ID with blackboard tracking; `useBlackboard` opt-in | `bundles/execute_skill/SKILL.md` |
| 2 | `src/tools/store-workspace-skill.ts` | Structured skill harvesting — persists feature/research blocks | `bundles/store_workspace_skill/SKILL.md` |
| 3 | `src/tools/index-workspace.ts` | Incremental semantic vector indexer | `bundles/index_workspace/SKILL.md` |
| 4 | `src/tools/get-token-stats.ts` | Per-provider token + request quota stats | `bundles/get_token_stats/SKILL.md` |
| 5 | `src/tools/validate-provider.ts` | Health-check a single provider | `bundles/validate_provider/SKILL.md` |
| 6 | `src/services/model-router.ts` | Capability-aware Ollama model selector (`listModelProfiles`, `rankProfiles`) | `subsystems/model-router.md` |
| 7 | `src/services/llmfit.ts` | Local Ollama model capability scanner | `subsystems/model-router.md` (§llmfit) |
| 8 | `src/harness/runner.ts` | Harness run executor — `execute_skill`/`load_skill_prompt` wiring, role allowlist | `subsystems/harness-runner.md` |
| 9 | `src/harness/store.ts` | Append-only per-run trace store, 5MB bloat guard, quantum-compress on overflow | `subsystems/harness-runner.md` |
| 10 | `src/harness/handoff.ts` | Validated step-output handoff schema (`z.object`) between harness steps | `subsystems/harness-runner.md` |
| 11 | `src/harness/reasoning.ts` | Pluggable trial-and-error learning strategy; next-move scoring after step fail | `subsystems/harness-reasoning.md` |
| 12 | `src/harness/policy.ts` | Lane-cycle caps, `laneCycleMax`, `canStartLaneCycle`, workspace root allowlist | `subsystems/harness-policy.md` |
| 13 | `src/harness/laya-bridge.ts` | Laya thought-deviation validation via `quantumTool`; model profile ranking | `subsystems/harness-reasoning.md` |
| 14 | `src/harness/monitor.ts` | `MonitorRegistry` — detached long-running process tracking per harness step | `subsystems/harness-runner.md` |
| 15 | `src/harness/session-memory.ts` | Per-turn session memory append + prompt-block builder | `subsystems/harness-runner.md` |
| 16 | `src/harness/thought-dag.ts` | Thought DAG builder/reader from JSONL trace logs | `subsystems/harness-reasoning.md` |
| 17 | `src/memory/wiki-maintainer.ts` | Scheduled wiki maintenance; graph-diff triggered re-index; `WikiMaintenanceMeta` | `references/manage_memory.md` §wiki-maintainer |
| 18 | `src/memory/docs-schema-manager.ts` | `DocsSchemaManager` — code-to-docs schema audit + `SchemaAuditResult` | `references/architecture.md` §docs-schema |
| 19 | `src/memory/knowledge-builder.ts` | `KnowledgeRuleLoader` — YAML rule-based symbol extraction | `references/architecture.md` §knowledge-builder |
| 20 | `src/memory/rules-engine.ts` | `ApiRule` — pattern-based API rule definitions for memory extraction | `references/architecture.md` §knowledge-builder |
| 21 | `src/memory/retention.ts` | Ebbinghaus retention formula implementation | `subsystems/compression.md` §ebbinghaus |
| 22 | `src/memory/safe-practices.ts` | `auditAndPromoteSafePractices` — safe practice promotion from code patterns | `references/architecture.md` §safe-practices |
| 23 | `src/memory/foldable-dag.ts` | Foldable/collapsible DAG view layer over `DagMemory` | `references/manage_memory.md` §dag |
| 24 | `src/memory/workspace-context.ts` | `extractDynamicWorkspaceContext` — dynamic workspace tree snapshot for prompts | `references/architecture.md` §context-window |
| 25 | `src/middleware/memory-hint.ts` | `memory-hint` middleware — drift pill injection into responses | `references/architecture.md` §drift-pill |
| 26 | `src/sandbox/executor.ts` | QuickJS sandboxed JS executor for skill steps | `subsystems/sandbox.md` |
| 27 | `src/utils/ssrf-guard.ts` | SSRF protection — DNS resolver, public-IP check | `references/browser_tool.md` §security |
| 28 | `src/utils/LLMExecutor.ts` | Rate-limit tracking, circuit breaker, provider fallback chain | `references/architecture.md` §llm-executor |
| 29 | `src/utils/ContextManager.ts` | Per-workspace context window state manager | `references/architecture.md` §context-window |
| 30 | `src/utils/model-tokens.ts` | Token-count helpers (tiktoken wrapper) | `subsystems/compression.md` §token-counting |
| 31 | `src/middlewares/IntelligentRouterMiddleware.ts` | Advanced routing beyond TextRouter — intent + persona scoring | `references/architecture.md` §routing |
| 32 | `src/middlewares/SubtaskDecomposer.ts` | Extracted subtask decomposition logic from AgenticMiddleware | `references/architecture.md` §routing |
| 33 | `src/middlewares/RunRegistry.ts` | Singleton registry for in-flight agentic runs with timeout/resume | `references/architecture.md` §routing |
| 34 | `src/middlewares/MediaRouterMiddleware.ts` | Detects and routes media generation (video/audio/music) requests | `references/architecture.md` §routing |
| 35 | `src/hermes/loader.ts` + `src/hermes/manifest.ts` | Hermes skill loader (`listHermesSkills`, `findHermesSkill`) + manifest schema | `subsystems/hermes.md` |

Also missing standalone references (source-swept, no prior file):

| Source file | Target doc |
|---|---|
| `src/utils/quantum-compression.ts`, `src/memory/short-term.ts`, `src/memory/retention.ts`, `src/memory/index.ts` (storeCompressionStats), `src/utils/model-tokens.ts` | `subsystems/compression.md` |
| `src/utils/log-compaction.ts`, `src/pipeline/middlewares/context-gatherer.ts` | `subsystems/log-compaction.md` |
| `src/memory/ContentAddressableCheckpoint.ts` | `subsystems/cas-checkpointing.md` |
| `architecture.md` §grounding evaluation, `scripts/smoke/ca_eval.ts` | `subsystems/grounding-eval.md` |

Note: the 5 standalone references (compression, log-compaction, cas-checkpointing, grounding-eval, hermes) plus the 5 deep subsystem refs (model-router, harness-runner/reasoning/policy, sandbox) live under `docs/subsystems/` (decision v3 — dev-facing docs), registered in `.free-llm-mcp/docs-schema.yaml` with `audience: dev`. User-facing SKILL.md bundles stay under `docs/skill/`.

## Area C — Existing reference files that need distillation

| File | Current lines | Issue |
|---|---|---|
| `doc-maintainer.md` | 71 | JSDoc examples per language = verbose; replace with 1-row-per-language table |
| `memory-usage.md` | 119 | §Agentic patterns duplicates `manage_memory.md` content |
| `architecture.md` | 94 | Missing §5–§9 (Area B gaps 17–25, 28–34 land here) |
| `manage_memory.md` | 135 | Missing: wiki-maintainer, foldable-dag, claim-verification, auto-ADR, eviction |
