---
name: free-llms
description: "Orchestrate multiple free LLM providers, manage persistent workspace memory, and utilize keyword-based steering for project-specific reference extraction and various agentic workflows."
metadata:
  category: utility
  triggers: free models, llm cost, fallback, routing, token tracking, workspace memory, context-aware steering, reference extractor, keyword classification, project discovery, gemini, groq, cohere, cloudflare, deepseek, qwen, compression, execute skill, vision tool, agentic, reasoning, planning, subtask decomposition, pdf grounding, semantic wiki, adr tracking, prompt json, keywords steering
---

# Free LLM APIs — Index

Discipline for orchestrating multiple free LLM providers via the `@mcp:free-llm-apis` MCP server.

## When to Use

- Route prompts across free providers with automatic fallback and token/quota tracking.
- Persist workspace memory, wiki pages, ADRs, and DAG knowledge across sessions.
- Run agentic multi-step tasks, browser automation, security coaching, and multi-media generation.
- Load project skills, ground context with `keywords[]`, and inspect the live dashboard.

## Quick Bundle Navigation

| Tool / Capability | Bundle SKILL.md |
|---|---|
| use_free_llm — LLM routing | skill `use_free_llm` |
| manage_memory — memory + wiki + ADR | skill `manage_memory` |
| coding_agents — multi-file code agents | skill `coding_agents` |
| browser_tool — live Chrome session | skill `browser_tool` |
| reverse_tool — RE/forensics engine | skill `reverse_tool` |
| cyber_tool — security coach + registry | skill `cyber_tool` |
| quantum_tool — multi-perspective reasoning | skill `quantum_tool` |
| movie_tool — media timeline engine | skill `movie_tool` |
| agent_harness — multi-agent harness | skill `agent_harness` |
| execute_skill — run a local/Hermes skill | skill `execute_skill` |
| store_workspace_skill — save skill knowledge | skill `store_workspace_skill` |
| index_workspace — semantic file index | skill `index_workspace` |
| get_token_stats — quota audit | skill `get_token_stats` |
| validate_provider — connectivity test | skill `validate_provider` |
| local_llm_patch — local Ollama patch (deprecated) | skill `local_llm_patch` |
| load_skill_prompt — dynamic skill loader | skill `load_skill_prompt` |
| vision_tool — image analysis | skill `vision_tool` |
| code_mode — sandboxed code exec | skill `code_mode` |
| coach_tool — structured learning coach | one-liner; see diagnostics below |
| list_models / listAvailableFreeModels — model catalog | one-liner; see diagnostics below |

## Reference Index

| Topic | Reference |
|---|---|
| Pipeline architecture | [references/architecture.md](references/architecture.md) |
| Doc maintainer | [references/doc-maintainer.md](references/doc-maintainer.md) |
| Memory usage guide | [references/memory-usage.md](references/memory-usage.md) |
| Skill & sandbox logic | [references/code-mode-logic.md](references/code-mode-logic.md) |
| get_token_stats | [references/get_token_stats.md](references/get_token_stats.md) |
| index_workspace | [references/index_workspace.md](references/index_workspace.md) |
| validate_provider | [references/validate_provider.md](references/validate_provider.md) |
| Dashboard curl debugging | [references/dashboard-curl-debugging.md](references/dashboard-curl-debugging.md) |

## Limitations

- Free providers rate-limit and change quotas; fallback mitigates but does not guarantee availability.
- Agentic runs are time-budgeted (default 20s, max 3 subtasks) and may return partial background results.
- TypeScript sources are read-only during docs work; schema audit only checks mapped `docs-schema.yaml` entries.

## Output format

1. Per-tool usage: open the matching bundle `SKILL.md` via the navigation table above.
2. Cross-cutting subsystems: open the matching reference row; deep per-tool docs live under `references/`.


---

## Reasoning / Planning Providers (Diagnostics)

```text
--- 5. REASONING / PLANNING PROVIDERS ---
(Critical for agentic subtask decomposition, ordered by active model count)

nvidia       (14 models)
pollinations (9 models)
openrouter   (8 models)
kilocode     (7 models)
cloudflare   (4 models)
huggingface  (4 models)
runcrate     (4 models)
gonka        (3 models)
ovhcloud     (3 models)
modelscope   (3 models)
inpherio     (3 models)
clod         (3 models)
gemini       (2 models)
cohere       (1 model)
groq         (1 model)
```
