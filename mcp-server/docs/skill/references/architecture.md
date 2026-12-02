# Agentic Architecture & Steering Mechanics

This document provides a deep dive into the internal mechanics of the `@mcp:free-llm-apis` server, specifically the decoupled routing layers and the steering engine.

---

## 🛡️ Internal Grounding & Attestation Protocol

The pipeline enforces strict grounding to prevent hallucinations when performing project-scoped tasks.

### 🔄 Pre-emptive Memory Indexing
Triggered automatically for `agentic: true` requests in a valid workspace. The `WorkspaceContextMiddleware` runs a non-force indexing pass to ensure the LLM's vector search is grounded in the absolute latest state of the project files.

### 🧾 Retrieved context is checked against disk
Each vector hit keeps where it came from (`memoryManager.searchWithProvenance` returns `content`, `path`, `contentHash` and the index time; `search` still returns bare content). Before memory entries reach a prompt, `WorkspaceContextMiddleware` re-hashes the cited file: an entry for a file that was edited or deleted since it was indexed is dropped (the debug log names the file and whether it was `stale` or `missing`), and the rest are ordered code first, then config, then everything else. The grep/graph context cache is discarded when a file it quotes (`--- FILE: ... ---` or `--- RELATED FILE: ... (via dep-graph) ---`) was modified after the result was cached. The helpers are in `src/memory/evidence.ts`. Grep candidates are then reranked before the file cap is applied (`src/pipeline/middlewares/rerank.ts`): each file scores the sum of log(1 + N / document frequency) over the goal terms it contains, doubled for a term in its path, so a file holding the goal's rare names beats files that share only its common words. An explicitly named file still comes first, and ties fall back to the old path priority and name. `CONTEXT_RERANK=off` restores the previous order.

### 🏷️ Attestation Tags
The pipeline injects a **Grounding Protocol** into the system prompt of every LLM it calls. This forces the model to tag its claims:
- **`[RETRIEVED]`** — fact is directly present in injected context blocks (e.g., resolved `file://` or `artifact://` URIs, session memory).
- **`[NOT FOUND]`** — the file or context is mentioned but its content was not found or resolved. The model MUST stop and ask the user to provide it.

---

## 🤖 Decoupled Routing & Centralized Classification

The server features a **Context-Aware Steering Engine** (v1.1.0 Hardened) that manages stateful task execution via the `use_free_llm` tool. It splits routing responsibilities into specialized middlewares and centralizes task classification.

```mermaid
graph TD
    Input[User Input] --> Struct[StructuralMarkdownMiddleware]
    Struct --> Cache[ResponseCacheMiddleware]
    Cache --> Workspace[WorkspaceContextMiddleware]
    Workspace --> Agentic[AgenticMiddleware]
    Agentic --> Search[SearchRouterMiddleware]
    Search --> ImageRouter[ImageRouterMiddleware]
    ImageRouter --> TextRouter[TextRouterMiddleware]

    subgraph Execution
        TextRouter --> Classifier[TaskClassifier]
        TextRouter --> Executor[LLMExecutor]
        Search --> SearchReg[SearchProviderRegistry]
    end
```

### 1. `SearchRouterMiddleware`
* **Responsibility**: Detects search grounding requests (`google_search: true` or `TaskType.SemanticSearch`) and dispatches web queries across an automatic free provider fallback cascade (`Parallel AI` &rarr; `TinyFish` &rarr; `Tavily` &rarr; `DuckDuckGo MCP` &rarr; `Jina AI` &rarr; `SearXNG`).
* **Health & Circuit Breaking**: Tracks per-provider failure counts and cooldown timestamps, persisting state across server reboots via `PersistenceManager`.

### 2. `ImageRouterMiddleware`
* **Responsibility**: Detects and processes multi-modal inputs.
* **Path Resolution**: Automatically scans messages for `file:///` URIs. If the URL points to a supported image format (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif`), it reads the file, converts it to base64, and routes the request to an available vision provider (e.g., Gemini or Llama-Vision). Text-only file references are ignored and passed down.

### 3. `TextRouterMiddleware`
* **Responsibility**: Routes text prompts to the most appropriate models.
* **Integration**: Uses `TaskClassifier.autoClassify` to infer the task type. If the task is a complex multiline goal, it automatically triggers the **Task Decomposition** loop to break it down into sequential subtasks. Employs quantum-inspired state vector probability scoring and collapse.

### 4. `TaskClassifier`
* **Responsibility**: Centralizes all task classification heuristics.
* **Mechanics**: Uses single-pass compiled regexes with word boundaries (`\b`) and a keyword weighting map (`keywordTaskMap`) to classify the task type (e.g., `coding`, `reasoning`, `search`, `summarization`, `chat`) in under 0.05ms.

---

## 📂 Consolidated Pipeline Directory Layout

All core pipeline components and middlewares are consolidated under `src/pipeline/`:

```
mcp-server/src/
├── config/
│   └── models.ts             # Centralized model metadata & capabilities
├── pipeline/
│   ├── index.ts              # Pipeline exports
│   ├── instances.ts          # Singleton registry for middlewares
│   ├── middleware.ts         # Base PipelineExecutor & Middleware types
│   └── middlewares/
│       ├── AgenticMiddleware.ts       # Subtask decomposition & execution
│       ├── ImageRouterMiddleware.ts   # Image detection & vision routing
│       ├── SearchRouterMiddleware.ts  # Multi-provider free web search fallback
│       ├── TextRouterMiddleware.ts    # Quantum model routing & task classification
│       ├── StructuralMiddleware.ts    # Session history & grounding context
│       ├── ResponseCacheMiddleware.ts # Cache lookup
│       ├── TokenManagerMiddleware.ts  # Token tracking & quota gates
│       └── WorkspaceContextMiddleware.ts # Workspace directory tree injection
├── search/
│   ├── registry.ts           # SearchProviderRegistry with persistent health
│   └── providers/            # Parallel, TinyFish, Tavily, DDGS, Jina, SearXNG
└── utils/
    ├── FileUtils.ts          # Resilient atomic writes with retry-rename
    ├── LLMExecutor.ts        # Rate-limit tracking, circuits & fallback
    ├── PersistenceManager.ts # Encrypted disk persistence for LLM & search health
    └── TaskClassifier.ts     # Centralized task classification
```

**Grounding evaluation.** `npm run eval:grounding` (`scripts/smoke/ca_eval.ts`) runs the planted-hallucination fixtures with real components and no model call: a goal naming a function that does not exist, an invented target file, a wrong argument count, a cached result or wiki claim whose source has changed, a distractor-heavy workspace, human edits to `hypotheses.md`, and the dashboard per-action inputs. It writes `scripts/smoke/results/latest.json` (per-fixture result, passing checks, time) and compares it with the committed `baseline.json`: it fails when a fixture fails, disappears, or has fewer passing checks than the baseline. The gate-off-versus-on fixture also records METRIC lines (catch rate and false-block rate with the gate off and on, and what the check costs per goal); the catch rate may not fall and the false-block rate may not rise against the baseline. Each run is appended to `scripts/smoke/results/history.jsonl` (local, gitignored) so the trend can be read. The goal set is small and written by us, so the rates show regressions, not real-world accuracy. Time is reported but never gated. After adding a fixture or check on purpose, run it with `--update-baseline`. CI runs it after the tests.


---

## 5. Context Window Management

- **Model Registry (`src/config/models.ts`)**: Every `ModelCapability` entry carries `contextWindow` (in tokens) to gate prompt sizing.
- **ContextManager (`src/utils/ContextManager.ts`)**: Tracks per-workspace context-window state across turns.
- **Workspace Context (`src/memory/workspace-context.ts`)**: `extractDynamicWorkspaceContext` builds a dynamic workspace tree snapshot for prompt injection.
- **Progressive Compression**: `prompts.ts` applies `quantumCompressWithAnchors(ctx, keywords, 0.7)` before injecting workspace/memory context; `AgenticMiddleware` applies a 3-tier temperature cascade (`0.85` / `0.65` / `0.35`) on subtask outputs; `ContextGatherer` enforces `LOG_COMPACTION_THRESHOLD` (default `0.82`).

## 6. Routing Extensions

- **`IntelligentRouterMiddleware` (`src/pipeline/middlewares/IntelligentRouterMiddleware.ts`)**: Intent and persona scoring beyond keyword classification.
- **`SubtaskDecomposer` (`src/pipeline/middlewares/SubtaskDecomposer.ts`)**: Pure goal decomposition extracted from `AgenticMiddleware`.
- **`RunRegistry` (`src/pipeline/middlewares/RunRegistry.ts`)**: Singleton registry for in-flight agentic runs with timeout and resume support.
- **`MediaRouterMiddleware` (`src/pipeline/middlewares/MediaRouterMiddleware.ts`)**: Routes video, audio, and music generation requests before `TextRouterMiddleware`.

## 7. LLM Executor & Circuit Breaker (`src/utils/LLMExecutor.ts`)

- Tracks per-provider rate limits, failure counts, and cooldowns across fallback chains.
- Debounces and flushes `PersistentUsage` state via `PersistenceManager`.

## 8. Knowledge Builder, Safe Practices & Docs Schema

- **`KnowledgeRuleLoader` (`src/memory/knowledge-builder.ts`)** & **`rules-engine.ts`**: YAML-driven `ApiRule` symbol extraction (`ExtractedSymbol`).
- **`auditAndPromoteSafePractices` (`src/memory/safe-practices.ts`)**: Promotes verified safe code patterns from audit results.
- **`DocsSchemaManager` (`src/memory/docs-schema-manager.ts`)**: Code-to-docs schema audit (`SchemaAuditResult`), initialized via `init_workspace` / `resolve_workspace_lock`.

## 9. Memory Drift Pill (`src/middleware/memory-hint.ts`, `src/memory/memory-auditor.ts`)

- `formatCompactDriftPill` emits a ≤300-character markdown alert when docs or skills drift, prompting `manage_memory action:"audit_documentation"` or `"resolve_workspace_lock"`.

See also: [compression.md](compression.md), [log-compaction.md](log-compaction.md), [cas-checkpointing.md](cas-checkpointing.md), [grounding-eval.md](grounding-eval.md), [hermes.md](hermes.md).
