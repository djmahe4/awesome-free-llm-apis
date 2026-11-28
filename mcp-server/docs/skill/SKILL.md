---
name: free-llms
description: "Orchestrate multiple free LLM providers, manage persistent workspace memory, and utilize keyword-based steering for project-specific reference extraction and various agentic workflows."
metadata:
  category: utility
  triggers: free models, llm cost, fallback, routing, token tracking, workspace memory, context-aware steering, reference extractor, keyword classification, project discovery, gemini, groq, cohere, cloudflare, deepseek, qwen, compression, execute skill, vision tool, agentic, reasoning, planning, subtask decomposition, pdf grounding, semantic wiki, adr tracking, prompt json, keywords steering
---

# Free LLM APIs — Usage Guide

Discipline for orchestrating multiple free LLM providers via the `@mcp:free-llm-apis` MCP server.

> **v1.0.9 Update**: Consolidated 11 subsystem benchmarks, strict `keywords[]` context bloat prevention, section-based `prompt.json` prompt steering, and local dashboard integration.

---

## 🎯 When to Use

- **Cost-Effective Inference**: Use free frontier or mid-tier models instead of paid APIs.
- **Resilient Workflows**: Automatic fallback ensures completion even during rate limits.
- **Stateful Context**: Persist findings or decisions across multiple turns/sessions.
- **Architectural Steering**: Project-specific documentation or architectural maps guide implementation.
- **Keyword-Driven Context Protection**: Feed external system prompts situationally via `keywords[]` without context window bloat.

---

## ⚡ Quick Routing Reference

| Use Case | Model | Provider | Notes |
|----------|-------|----------|-------|
| Fast Chat | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `cloudflare` | 100% success, ~1300ms ⚡ |
| Coding | `qwen/qwen3-coder-480b-a35b:free` | `openrouter` | 480B coder, FREE |
| Deep Reasoning | `deepseek-ai/DeepSeek-R1` | `openrouter` | Chain-of-thought |
| High-Tier Reasoning | `nvidia/nemotron-3.5-bolt-e4b` | `nvidia` | Planning/subtask planner |
| Bulk Tasks | `Qwen/Qwen2.5-72B-Instruct` | `siliconflow` | 1,000 RPM — best for bulk |

---

## 🔑 Keyword Ingestion & System Prompt Steering

The `keywords[]` parameter serves two distinct steering intents depending on which tool is invoked:

1. **`use_free_llm` Intent**: Steers system reference section injection, memory layer isolation gates (`<memory_context_isolation_gate>`, `<wiki_context_isolation_gate>`), and persona ranking for completion tasks.
2. **`load_skill_prompt` Intent**: Steers dynamic skill discovery, querying the local skill catalog and 36 bundled Hermes skills (`searchHermesSkills`) to retrieve target `SKILL.md` prompt instructions.

### 📋 `use_free_llm` System Prompt Ingestion Summary by Keyword

| Keyword Category | Trigger Keywords | System Prompt Instructions & Context Injected |
|------------------|------------------|-----------------------------------------------|
| **Security & Auth** | `security`, `auth`, `jwt`, `rate-limit`, `isolation` | Injects security governance rules, authorization verification frames, rate-limiting guidelines, and isolation boundary directives. |
| **Debugging & Errors** | `debug`, `error`, `exception`, `traceback`, `crash` | Injects systematic debugging workflows, stack trace analysis rules, CLI diagnostics tips, and root-cause analysis directives. |
| **Reliability & Harness** | `reliability`, `harness`, `evals`, `checkpoint`, `loops` | Injects harness engineering principles, subtask failure recovery workflows, multi-step idempotency rules, and state checkpoint controls. |
| **Architecture & Memory** | `memory`, `wiki`, `vectorstore`, `adr`, `architecture` | Injects `<memory_context_isolation_gate>` and `<wiki_context_isolation_gate>` containing active ADR decision logs and architecture notes. |
| **Browser & Automation** | `browser`, `scrape`, `devtools`, `extract` | Injects ARIA-role node discovery guidelines, network response interceptor protocols, and pausable scraping checkpoint controls. |
| **Cyber Coaching** | `cyber`, `ctf`, `nmap`, `sqlmap`, `ffuf` | Injects security coach persona, CTF decision-graph guidelines (`ctf-graph/{sessionId}`), and binary tool run suggestion memory. |

### 🛠️ `load_skill_prompt` Dynamic Skill Discovery Intent

- **Skill Search Mode (`type: 'search'`)**: Uses `keywords[]` to match against local skill manifests (`.free-llm-mcp/skills/`) and bundled Hermes skills (`src/external/hermes/`).
- **Prompt Auto-Extraction**: If `keywords` parameter is omitted during skill search, keywords are automatically derived from the `name` string (`name.split(/\s+/)`).
- **Empty Keywords Guard (`keywords: []`)**: Passing `keywords: []` on skill search returns `{ success: true, skills: [] }` immediately with **0 tokens bloat**.
- **Hermes Adapter Note**: Ingesting a Hermes skill prepends a 101-token override note enforcing native server tools (`manage_memory`, `browser_tool`).

---

## 🛠️ Tool Reference

### `use_free_llm`
Perform chat completion with optional fallback and workspace memory.

> [!IMPORTANT]
> **MANDATORY PROJECT RULE**: For any workspace task, you MUST set `"agentic": true` AND provide `"workspace_root"`. This enables session memory and grounding.

> [!NOTE]
> Agentic calls run under a server-side time budget and may return a partial result that keeps
> completing in the background — poll with `"action": "status"` rather than re-sending the full
> prompt. See "⚠️ Agentic Behavior & Limits" below.

#### ⚡ Task Decomposition & Planning
When `"agentic": true` is enabled, the pipeline decomposes the user's goal into subtasks. You can control this in two ways:
1. **Automatic Planning (Recommended)**: Leave the prompt as plain prose. The system will use a reasoning/planning model to automatically decompose the goal and determine dependencies.
2. **Explicit DSL Steering**: Manually prefix your task list using:
   - `>` for **parallel** tasks (e.g. `> read auth.ts`). Tasks of the same middleware `TaskType` are automatically downgraded to sequential to avoid race conditions.
   - `-` or `*` or `1.` for **sequential** tasks.

**Example:**
```json
{
  "messages": [{ "role": "user", "content": "> read auth.ts\n> search for API keys\n- implement new middleware" }],
  "keywords": ["security", "auth", "middleware"],
  "agentic": true,
  "workspace_root": "c:/Users/mahes/project"
}
```

#### Working with `pdf://`/`file://` references that aren't a workspace task
`pdf://`, `file://`, and `artifact://` reference resolution — including PDF-to-wiki indexing — works regardless of `agentic`. It does **not** require workspace mode. So for a request that's narrowly about a document (e.g. "summarize this PDF") and doesn't touch the codebase, the simplest and cheapest option is to just **not** set `"agentic": true` at all:
```json
{
  "messages": [{ "role": "user", "content": "[notes](pdf://docs/manual.pdf:12) summarize this page" }]
}
```
This resolves the reference and indexes it into the wiki (under a workspace-scoped `pdf/` subdirectory, kept separate from codebase-architecture pages) with none of the overhead below.

If you genuinely need *both* — e.g. "read this PDF spec and implement it in `src/routes.ts`" — you still want `"agentic": true` for the coding half. In that mixed case only, every agentic call with a `workspace_root` also backgrounds (non-blocking) a pre-emptive full-workspace re-index followed by a wiki-maintenance pass (regenerating general codebase-architecture wiki pages). That's the right default when the task is genuinely about the codebase, but you can opt out of it with `"skipIndexing": true` if you know this particular call doesn't need it — this flag must be set on the initial request itself; it cannot be toggled mid-pipeline:
```json
{
  "messages": [{ "role": "user", "content": "[notes](pdf://docs/manual.pdf:12) summarize this page" }],
  "agentic": true,
  "workspace_root": "c:/Users/mahes/project",
  "skipIndexing": true
}
```

---

### `load_skill_prompt`
Search for or load a dynamic skill from the agentic-awesome skills index or bundled Hermes manifest (`src/external/hermes/`).

- **Parameters**:
  - `type` (required): `"load"` to download/load a specific skill, or `"search"` to find skills.
  - `name` (required if type is `"load"`): The name or ID of the skill to load.
  - `keywords` (optional): Array of string keywords to search for skills. If omitted, extracted automatically from `name`.
  - `source` (optional): `"agentic-awesome"` or `"hermes"`.
  - `workspaceDir` (optional): Absolute path to the workspace directory for local storage.
- **How it Works**: If type is `"search"`, queries local skill indices and bundled Hermes skills using `keywords[]`. If `keywords: []` is empty, returns `{ success: true, skills: [] }` to prevent context bloat. If type is `"load"`, loads SKILL.md prompt ready for system injection.

---

### `execute_skill`
Execute a prompt using a specific local or Hermes skill's instructions and reference files.

- **Parameters**:
  - `skill` (required): Name of the skill directory under `.free-llm-mcp/skills/` or bundled Hermes skills.
  - `input` (required): The prompt or instruction to run.
  - `model` (optional): Specific model override.
  - `workspace_root` (optional): Absolute path to the project root.
- **How it Works**: Automatically extracts relative file paths referenced in `SKILL.md` (e.g., `references/*.md`), loads their contents, injects a 101-token Hermes adapter note if applicable, and executes the model.

---

### `vision_tool`
Analyze local images or remote image URLs in single-pass (`isOnePass: true`) or multi-pass agentic mode (`isOnePass: false`).
- **Parameters**:
  - `image_path` (required): Absolute path or `file:///` URI to the local image.
  - `prompt` (optional): Text prompt accompanying the image.
- **How it Works**: Resolves Windows paths, converts image to base64, and routes to an available vision provider (Gemini, Llama-Vision).

---

### `manage_memory`
Manage persistent, workspace-aware memory across sessions — key-value memory, wiki pages, a DAG node/edge graph with Ebbinghaus decay, architecture decision records, an Eisenhower priority matrix, and Pomodoro focus-session tracking. Full reference in [manage_memory.md](references/manage_memory.md).

> [!IMPORTANT]
> **Before planning or acting on a non-trivial task**: call `adr_list` (past architecture decisions) and `eisenhower_list` (open backlog). Cheap checks that prevent re-deciding or duplicating existing work — treat this as a standard pre-planning step for any workspace task, the same way you'd `search` memory first.

- `search` / `list` / `stats` / `clear`: Key-value workspace memory and compression stats.
- `wiki_write` / `wiki_search` / `wiki_list` / `wiki_read`: Persistent markdown wiki pages.
- `node_add` / `node_link` / `node_list` / `node_get` / `node_review` / `graph_query`: DAG memory node/edge graph.
- `adr_write` / `adr_list`: Architecture decision records (wiki pages in a dedicated `adr/` subdir, excluded from `wiki_search`/`wiki_list`).
- `eisenhower_add` / `eisenhower_list` / `eisenhower_complete`: Priority matrix (do/schedule/delegate/delete). `eisenhower_add` takes explicit `urgent`/`important` by default, or `autoClassify: true` to have an LLM infer them from the task text — off by default, never triggers implicitly.
- `pomodoro_start` / `pomodoro_stop` / `pomodoro_list`: Focus-session timer tracking.

---

### `store_workspace_skill`
Save structured knowledge and scripts into the workspace.
- `name`: Lowercase-hyphenated skill name.
- `what`: List of key decisions or implementation details.

---

### `browser_tool` [v1.0.8]
Owns a real, live `chrome-devtools-mcp` browser session per `sessionId` with a granular action surface — full reference in [browser_tool.md](references/browser_tool.md).
- **Parameters**:
  - `action` (required): `navigate` | `snapshot` | `click` | `scroll` | `wait` | `evaluate` | `network` | `api_replay` | `extract` | `deep_scrape` | `screenshot` | `checkpoint` | `session` | `site_memory` | `scrape` (legacy one-call macro).
  - `url` (required for `navigate`/`scrape`; optional elsewhere): Target website URL.
  - `sessionId` (optional): Reuses a live pooled browser session + checkpoint across calls.
  - `params` (optional): Action-specific object — see [browser_tool.md](references/browser_tool.md) for the per-action schema.
  - `userInstructions` (optional): Prompt/instructions for extraction actions.
  - `outputDir` (optional): Directory for exported datasets/checkpoints/network dumps.
  - `strict` (optional, default `true`): Extraction failures return `data: null` + errors instead of a best-effort guess.
- **How it Works**: `BrowserSessionPool` spawns/reuses a real `chrome-devtools-mcp` child process per session. Discovers interactive nodes purely by ARIA role/text, captures network response bodies via an injected interceptor, ranks/replays private API endpoints, detects Cloudflare/CAPTCHA block pages, persists pausable checkpoints, and flattens structured datasets.

---

### `cyber_tool`
Educational cyber security coach plus isolated security binary tool registry and dedicated wiki manager.
- **Parameters**:
  - `action` (required): `'list_tools'`, `'get_tool'`, `'register_tool'`, `'wiki_lookup'`, `'learn'`, `'coach'`, `'save_graph'`, `'load_graph'`, or `'tool_memory'`.
  - `toolName` (optional): Security tool name (e.g. `sqlmap`, `nmap`, `ffuf`).
  - `sessionId` (optional): Session/CTF-challenge id.
  - `goal` (optional): Natural-language objective for `learn`.
- **How it Works**: Manages dynamic security binary URL resolution and CTF decision-graph nodes in wiki namespace `ctf-graph/{sessionId}`.

---

### `quantum_tool` [v1.0.9]
Multi-perspective reasoning tool using quantum-circuit vocabulary as a metaphor for hypothesis exploration with real single-qubit rotation composition.
- **Parameters**:
  - `action` (required): `'setup'` | `'step'` | `'pause'` | `'continue'` | `'modify'` | `'reset'` | `'status'` | `'get_state'` | `'analyze'`.
  - `sessionId` (required): Unique session ID.
  - `presetCircuit` (optional): `'superposition_exploration'` | `'adversarial_debate'` | `'consensus_alignment'` | `'grover_amplification'` | `'entangled_verification'`.
  - `numBranches` (optional): Number of reasoning qubits/branches (default 3).
  - `personas` (optional): Custom persona titles for branches.
  - `gates` (optional): Custom gate operations (`H`, `X`, `Y`, `Z`, `RY`, `RZ`, `CNOT`, `CZ`, `SWAP`, `MEASURE`, `BARRIER`).
  - `query` (required for `analyze`): Question to synthesize across branches.
  - `temperature` (optional): Symbol-density compression budget (0..1).
- **Telemetry**: Returns `executionMetrics` (latencies), `tokenEfficiencyMatrix` (compression stats, token savings %, tokens per branch/sec), and `quantumStateMetrics` (circuit depth, active gate count, confidence divergence, entropy score). Full reference in [quantum_tool.md](references/quantum_tool.md).

---

### `index_workspace`
Proactively index all relevant files in the workspace for semantic search with automatic exclusion of caches, graph metadata, and userdir data.

---

### `validate_provider`
Test connectivity, live authentication, and measure response latency for a target provider (e.g. `groq`, `openrouter`, `gemini`).

---

### `get_token_stats`
Audit real-time rate limits, quota counters, and global server totals across all registered providers.

---

### `list_models` / `listAvailableFreeModels`
Query all available models across providers with optional filtering by provider or availability status.

---

### `code_mode`
Execute code in a secure sandbox with automatic mode detection (`coding`, `research`, `chat`), stateful file writes (`file:<path>`), and compression ratio tracking.

---

### `coach_tool`
Interactive learning coach tool that breaks down concepts into structured explanation frames (`Concept`, `Example`, `Exercise`, `Hint`) with strict token budget enforcement.

---

### `local_llm_patch`
Context-aware surgical code patch generator utilizing workspace grounding and fast local diff application. Strictly intercepts canned refusals and extracts clean code blocks.

---

### `coding_agents` [v1.1.1]
Autonomous multi-file refactoring and feature implementation engine implementing the **OMP (`oh-my-pi`)** architecture.
- **DAG Workflow**: Supports `tasks.md` creation (`action: 'plan'` / `pauseOnTaskPlan: true`), pause, and resume (`action: 'resume'`) cycle with active task context passing.
- **Target Files & Doc Filter**: Default code auto-scan ignores `docs/`, `site/`, and `.md` files; explicit `targetFiles` overrides allow targeting markdown/markup safely.
- **Automatic Wiring Discovery**: Auto-detects parent barrel files (`index.ts`) and consumer modules when creating new target files.
- **Multi-Tier AST Rewriting**: In-memory `ts-morph` compiler AST for TS/JS, `@ast-grep/cli` (tree-sitter) for Python/Rust/Go/C/HTML/CSS, and safe token regex for plain text.
- **Refusal Guard**: Rejects canned refusal messages, logging actionable failure diagnostics.
- **Assumption Gate**: Before editing, the goal's named code and target files are checked against the workspace (no model involved) and recorded in `hypotheses.md`; `hypothesisGate` in `.free-llm-mcp/coding-agents.json` is `off`, `warn` (default) or `enforce` (stop before any edit).
- Full reference in [coding_agents.md](references/coding_agents.md).

---

### `movie_tool` [v1.1.1]
Vibe Movie Engine and multi-lane media generation orchestrator.
- **Timeline Manifest Architecture**: JSON schema-driven clip manifest with timestamp windows, track separation, and reversible effect stacks (`_path_history`, `_original_path`).
- **Multi-Lane Media Routers**: Specialized sub-routers for Audio/TTS (Kokoro ONNX, Pollinations), Video (Wan-2.2, CogVideoX, LTX-Video), Music (MusicGen, Lyria), Lyrics/Story, and SEO metadata.
- **Roleplaying Model Isolation**: Uses dedicated AionLabs models (`aion-3.5`, `aion-rp-llama-3.1-8b`) strictly isolated from general reasoning/coding tasks.
- Full reference in [movie_tool.md](references/movie_tool.md).

---

### `agent_harness` [v1.2.0]
Multi-agent declarative harness execution and coordination engine.
- **Actions**: `'deploy'` | `'resume'` | `'rerun'` | `'reorchestrate'` | `'status'` | `'approvals'` | `'approve'` | `'reject'` | `'trace'` | `'tasks'` | `'abort'`.
- **Selective Role Re-orchestration**: Rerun a specific role (`action: 'rerun' | 'reorchestrate'`, `role`, `followupContext`) from a completed or paused run without discarding prior step logs or resetting `tasks.md`.
- **Multi-Agent File Ownership**: `FileScopeRegistry` tracks file claims in `.free-llm-mcp/harness/scopes.json` to prevent concurrent write collisions across agents.
- **Reasoning Collision & Context Passing**: `ReasoningScopeRegistry` detects overlapping agent keywords, syncs with `ShortTermMemory` decay, and relays token-weighted findings chunks across roles.
- Full reference in [agent_harness.md](references/agent_harness.md).

---

### `reverse_tool` [v1.1.3]
Reverse engineering analysis engine and static artifact forensics inspector.
- **Authorization Framing**: Enforces `'ctf'` | `'lab'` | `'consent'` on all deep analysis actions (`analyze_javascript`, `analyze_artifact`, `get_evidence`, `scan_github`).
- **GitHub Recon & Asset Forensics**: Discovers release binaries/ASARs/models, indexes tree descriptors, extracts AST symbols/call flows on demand, and generates architectural wiki documentation (`scan_github`).
- **Resilient AST Extraction**: Sliding-window AST scanner for JavaScript/TypeScript routes, sinks, and API secrets.
- **Artifact Forensics**: Format detection (ELF, PE, WASM, ASAR, GGUF), Shannon entropy calculation, dual 1-byte/wide-character extraction, and Trojan Source detection.
- **Cryptographic Evidence Ledger**: SHA-256 evidence bundles with deterministic IDs and discrepancy tracking.
- **Optional Dependencies Required for ML / Studio / Audio Forensics**:
  - Python 3.9+ with `numpy` is required for ML actions (`inspect_model`, `quantize_layer`, `reverse_vlm_generate`, `inspect_ocr_tokens`, etc.).
  - `torch` and `torchvision` are required for NN engine execution (`run_yolo_nn`, layer extraction, and model weights ablation).
  - `PIL` (`Pillow`) and `cv2` (`opencv-python`) are required for object isolation, GrabCut, and 2.5D/3D parallax rendering (`run_depth_parallax`, `animate_still`, `run_scene_augmentation`).
  - `demucs` or `torchaudio` is required for stem separation (`separate_audio_stems`).
  - `fitz` (`PyMuPDF`) or `pytesseract` (with Tesseract binary) is required for vector glyphs and OCR bounding (`inspect_ocr_tokens`).
- Full reference in [reverse_tool.md](references/reverse_tool.md).

---

## 🧭 Prompting & Steering Directives

### 1. The `override` keyword (in-prompt, bypasses `.gitignore`)
Typing the literal word **`override`** anywhere in your prompt text tells the workspace context gatherer to **scan every file, including `.gitignore`d ones**.

```
"Check the override — read all files under dist/ for the compiled output"
```

### 2. Task-lane DSL prefixes (in-prompt, controls sequential vs. parallel subtasks)
- `>` — run this subtask **in parallel** with others.
- `-`, `*`, or `1.` — run this subtask **sequentially**.

```
> read auth.ts
> search for API keys
- implement new middleware
```

### 3. Persona auto-detection (in-prompt phrasing, changes context ranking and response style)
Scans prompt text for keywords to assign a persona (`debugger`, `researcher`, `student`, `marketer`, `planner`, `coder`, `generic`). Pin explicitly in `AGENTS.md`:
```
preferred persona: coder
```

### 4. The `keywords` parameter (API param, steers prompt injection & skill search)
`keywords` is a `string[]` field passed on `use_free_llm` and `load_skill_prompt`. It is the primary explicit steering signal for section-level prompt injection (`prompt.json`), wiki note matching, and dynamic skill discovery (see [Keyword Ingestion & System Prompt Steering](#-keyword-ingestion--system-prompt-steering) above).

---

## ⚠️ Agentic Behavior & Limits

- **Subtask cap**: Pipeline executes at most **3 subtasks** per request.
- **Time budget & background execution**: Bounded by wall-clock budget (`MCP_SUBTASK_BUDGET_MS`, default 20s). Background runs can be checked via `"action": "status"` or resumed via `"action": "continue"`.
- **Pipeline Pause**: Pauses on terminal commands or subtask failure. Resume with `"action": "continue"`.
- **Agentic gate**: Set `ENABLE_AGENTIC_MIDDLEWARE=true` or pass `"agentic": true`.
- **`AGENTS.md` Workspace Rules**: Auto-loaded from workspace root or `.agents/AGENTS.md`.

---

## 📚 Deep Dives & References

- [**System Architecture**](references/architecture.md): Deep dive into grounding protocols, decoupled routing mechanics, and advanced agentic patterns.
- [**Skill & Sandbox Logic**](references/code-mode-logic.md): Guide to creating custom skills for `execute_skill` and QuickJS sandbox execution.
- [**Memory Usage Guide**](references/memory-usage.md): Architectural details of persistent memory, wiki structure, and PDF offset caching.
- [**Per-Tool Reference Documentation**]:
  - [`use_free_llm`](references/use_free_llm.md)
  - [`load_skill_prompt`](references/load_skill_prompt.md)
  - [`execute_skill`](references/execute_skill.md)
  - [`vision_tool`](references/vision_tool.md)
  - [`browser_tool`](references/browser_tool.md)
  - [`cyber_tool`](references/cyber_tool.md)
  - [`quantum_tool`](references/quantum_tool.md)
  - [`local_llm_patch`](references/local_llm_patch.md)
  - [`coding_agents`](references/coding_agents.md)
  - [`agent_harness`](references/agent_harness.md)
  - [`movie_tool`](references/movie_tool.md)
  - [`reverse_tool`](references/reverse_tool.md)
  - [`manage_memory`](references/manage_memory.md)
  - [`store_workspace_skill`](references/store_workspace_skill.md)

---

## 🔍 Quick Agent Diagnostics & Dashboard

### 1. Locating the MCP Server Folder & Clone Setup
If the `@mcp:free-llm-apis` server or `mcp-server/` folder is not found in the immediate directory:

1. **Search candidate locations first**:
   - PowerShell:
     ```powershell
     Get-ChildItem -Path . -Filter "mcp-server" -Recurse -Depth 2 -Directory -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName
     ```
   - Bash:
     ```bash
     find . -maxdepth 3 -type d -name "mcp-server" 2>/dev/null
     ```
   - Common locations to check: `mcp-server/`, `../mcp-server/`, `./tools/mcp-server/`, or the active repository root.

2. **Clone repo with depth 1 if missing**:
   If the repository or MCP server is not present locally, clone it using shallow depth (`--depth 1`):
   ```bash
   git clone --depth 1 https://github.com/djmahe4/awesome-free-llm-apis.git
   cd awesome-free-llm-apis/mcp-server
   npm install --legacy-peer-deps
   ```

### 2. Runtime & Provider Diagnostics
1. **Verify Server Health**: Call `validate_provider` with target provider (e.g. `groq`).
2. **Check Token Budgets**: Call `get_token_stats` to audit quota consumption.
3. **Monitor Visual Dashboard (`http://localhost:3000`)**: Open `http://localhost:3000` to view real-time latency, token usage by memory layer, `keywords[]` match highlights, and `agentic: true` vs `agentic: false` payload comparisons.
4. **Reverse Tool Optional Dependencies**:
   Inspect optional Python dependencies via `python -c "import torch, PIL, cv2; print('OK')"` or verify via `reverse_tool` action `status`. Install required extras in the virtualenv:
   ```bash
   pip install numpy pillow opencv-python torch torchvision torchaudio pymupdf
   ```

> [!WARNING]
> **Consecutive Subtask Failures**: If the agent experiences consecutive failures during execution, it is likely due to:
> 1. **Invalid or Missing API Keys** for the selected provider.
> 2. **Lack of Active Reasoning/Planning Providers** configured in the server. Reasoning models are required to decompose goals into subtasks.
>
> Ensure at least one of the following reasoning/planning providers is active with valid credentials:
>
> ```text
> --- 5. REASONING / PLANNING PROVIDERS ---
> (Critical for agentic subtask decomposition, ordered by active model count)
>
> nvidia       (12 models)
> pollinations (9 models)
> openrouter   (9 models)
> kilocode     (8 models)
> cloudflare   (4 models)
> huggingface  (4 models)
> runcrate     (4 models)
> gonka        (3 models)
> ovhcloud     (3 models)
> modelscope   (3 models)
> siliconflow  (1 model)
> cohere       (1 model)
> gemini       (1 model)
> groq         (1 model)
> ```
