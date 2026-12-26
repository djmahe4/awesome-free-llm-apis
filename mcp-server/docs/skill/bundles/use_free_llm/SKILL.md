---
name: use_free_llm
description: Chat completion with fallback routing, agentic subtask decomposition, workspace grounding, and keyword-steered prompt injection across free LLM providers.
---

# use_free_llm — LLM Orchestration

## When to Use

- **Cost-Effective Inference**: Use free frontier or mid-tier models instead of paid APIs.
- **Resilient Workflows**: Automatic fallback ensures completion even during rate limits.
- **Stateful Context**: Persist findings or decisions across multiple turns/sessions.
- **Workspace Tasks**: Any task touching the codebase (mandatory `agentic: true` + `workspace_root`).
- **Keyword-Driven Context Protection**: Feed external system prompts situationally via `keywords[]` without context window bloat.

> [!IMPORTANT]
> **MANDATORY PROJECT RULE**: For any workspace task, you MUST set `"agentic": true` AND provide `"workspace_root"`. This enables session memory and grounding.

> [!NOTE]
> Agentic calls run under a server-side time budget and may return a partial result that keeps
> completing in the background — poll with `"action": "status"` rather than re-sending the full prompt.

## Quick Routing Reference

| Use Case | Model | Provider | Notes |
|----------|-------|----------|-------|
| Fast Chat | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | `cloudflare` | 100% success, ~1300ms |
| Coding | `qwen/qwen3-coder-480b-a35b:free` | `openrouter` | 480B coder, FREE |
| Deep Reasoning | `deepseek-ai/DeepSeek-R1` | `openrouter` | Chain-of-thought |
| High-Tier Reasoning | `nvidia/nemotron-3.5-bolt-e4b` | `nvidia` | Planning/subtask planner |
| Bulk Tasks | `Qwen/Qwen2.5-72B-Instruct` | `siliconflow` | 1,000 RPM — best for bulk |

## Task Decomposition & Planning

When `"agentic": true` is enabled, the pipeline decomposes the user's goal into subtasks. You can control this in two ways:

1. **Automatic Planning (Recommended)**: Leave the prompt as plain prose. A reasoning/planning model automatically decomposes the goal and determines dependencies.
2. **Explicit DSL Steering**: Manually prefix your task list:
   - `>` for **parallel** tasks (e.g. `> read auth.ts`). Tasks of the same middleware `TaskType` are automatically downgraded to sequential to avoid race conditions.
   - `-` or `*` or `1.` for **sequential** tasks.

```json
{
  "messages": [{ "role": "user", "content": "> read auth.ts\n> search for API keys\n- implement new middleware" }],
  "keywords": ["security", "auth", "middleware"],
  "agentic": true,
  "workspace_root": "c:/Users/mahes/project"
}
```

## Working with `pdf://` / `file://` references

`pdf://`, `file://`, and `artifact://` reference resolution — including PDF-to-wiki indexing — works regardless of `agentic`. For a request narrowly about a document ("summarize this PDF") that doesn't touch the codebase, do **not** set `"agentic": true`:

```json
{
  "messages": [{ "role": "user", "content": "[notes](pdf://docs/manual.pdf:12) summarize this page" }]
}
```

If you genuinely need *both* (e.g. read a PDF spec and implement it), set `"agentic": true` for the coding half. Every agentic call with a `workspace_root` also backgrounds a pre-emptive full-workspace re-index plus wiki-maintenance pass. Opt out with `"skipIndexing": true` on the initial request only — it cannot be toggled mid-pipeline:

```json
{
  "messages": [{ "role": "user", "content": "[notes](pdf://docs/manual.pdf:12) summarize this page" }],
  "agentic": true,
  "workspace_root": "c:/Users/mahes/project",
  "skipIndexing": true
}
```

## Keyword Ingestion & System Prompt Steering

The `keywords[]` parameter on `use_free_llm` steers system reference section injection, memory layer isolation gates (`<memory_context_isolation_gate>`, `<wiki_context_isolation_gate>`), and persona ranking for completion tasks.

| Keyword Category | Trigger Keywords | System Prompt Instructions & Context Injected |
|------------------|------------------|-----------------------------------------------|
| **Security & Auth** | `security`, `auth`, `jwt`, `rate-limit`, `isolation` | Security governance rules, authorization verification frames, rate-limiting guidelines, isolation boundary directives. |
| **Debugging & Errors** | `debug`, `error`, `exception`, `traceback`, `crash` | Systematic debugging workflows, stack trace analysis rules, CLI diagnostics tips, root-cause analysis directives. |
| **Reliability & Harness** | `reliability`, `harness`, `evals`, `checkpoint`, `loops` | Harness engineering principles, subtask failure recovery workflows, multi-step idempotency rules, state checkpoint controls. |
| **Architecture & Memory** | `memory`, `wiki`, `vectorstore`, `adr`, `architecture` | `<memory_context_isolation_gate>` and `<wiki_context_isolation_gate>` containing active ADR decision logs and architecture notes. |
| **Browser & Automation** | `browser`, `scrape`, `devtools`, `extract` | ARIA-role node discovery guidelines, network response interceptor protocols, pausable scraping checkpoint controls. |
| **Cyber Coaching** | `cyber`, `ctf`, `nmap`, `sqlmap`, `ffuf` | Security coach persona, CTF decision-graph guidelines (`ctf-graph/{sessionId}`), binary tool run suggestion memory. |

## Prompting & Steering Directives

### The `override` keyword (in-prompt, bypasses `.gitignore`)
Typing the literal word **`override`** anywhere in your prompt text tells the workspace context gatherer to **scan every file, including `.gitignore`d ones**.

```
"Check the override — read all files under dist/ for the compiled output"
```

### Task-lane DSL prefixes (in-prompt)
- `>` — run this subtask **in parallel** with others.
- `-`, `*`, or `1.` — run this subtask **sequentially**.

### Persona auto-detection (in-prompt phrasing)
Scans prompt text for keywords to assign a persona (`debugger`, `researcher`, `student`, `marketer`, `planner`, `coder`, `generic`). Pin explicitly in `AGENTS.md`:

```
preferred persona: coder
```

### The `keywords` parameter (API param)
A `string[]` field on `use_free_llm` and `load_skill_prompt`. It is the primary explicit steering signal for section-level prompt injection (`prompt.json`), wiki note matching, and dynamic skill discovery.

## Agentic Behavior & Limits

- **Subtask cap**: Pipeline executes at most **3 subtasks** per request.
- **Time budget & background execution**: Bounded by wall-clock budget (`MCP_SUBTASK_BUDGET_MS`, default 20s). Background runs can be checked via `"action": "status"` or resumed via `"action": "continue"`.
- **Pipeline Pause**: Pauses on terminal commands or subtask failure. Resume with `"action": "continue"`.
- **Agentic gate**: Set `ENABLE_AGENTIC_MIDDLEWARE=true` or pass `"agentic": true`.
- **`AGENTS.md` Workspace Rules**: Auto-loaded from workspace root or `.agents/AGENTS.md`.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full parameter & streaming reference | `references/use_free_llm.md` (via `skill 'free-llms'`) |
| System architecture & grounding | `references/architecture.md` (via `skill 'free-llms'`) |
| Prompt steering deep dive | `references/code-mode-logic.md` (via `skill 'free-llms'`) |

## Limitations

- Agentic runs are budget-capped (3 subtasks, ~20s default); long goals require `continue` polling.
- Free-provider quotas and rate limits apply; fallback chains can still exhaust on sustained load.
- `skipIndexing` is settable only on the initial request, never mid-pipeline.

## Output format

1. Model/provider metadata and completion text (or partial-result status for agentic runs).
2. Usage/token counts per memory layer when workspace mode is active.

## Action Index
- `abort` — cancels an active/paused agentic execution run.
