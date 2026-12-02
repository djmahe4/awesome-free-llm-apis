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
| use_free_llm — LLM routing | [bundles/use_free_llm/SKILL.md](bundles/use_free_llm/SKILL.md) |
| manage_memory — memory + wiki + ADR | [bundles/manage_memory/SKILL.md](bundles/manage_memory/SKILL.md) |
| coding_agents — multi-file code agents | [bundles/coding_agents/SKILL.md](bundles/coding_agents/SKILL.md) |
| browser_tool — live Chrome session | [bundles/browser_tool/SKILL.md](bundles/browser_tool/SKILL.md) |
| reverse_tool — RE/forensics engine | [bundles/reverse_tool/SKILL.md](bundles/reverse_tool/SKILL.md) |
| cyber_tool — security coach + registry | [bundles/cyber_tool/SKILL.md](bundles/cyber_tool/SKILL.md) |
| quantum_tool — multi-perspective reasoning | [bundles/quantum_tool/SKILL.md](bundles/quantum_tool/SKILL.md) |
| movie_tool — media timeline engine | [bundles/movie_tool/SKILL.md](bundles/movie_tool/SKILL.md) |
| agent_harness — multi-agent harness | [bundles/agent_harness/SKILL.md](bundles/agent_harness/SKILL.md) |
| execute_skill — run a local/Hermes skill | [bundles/execute_skill/SKILL.md](bundles/execute_skill/SKILL.md) |
| store_workspace_skill — save skill knowledge | [bundles/store_workspace_skill/SKILL.md](bundles/store_workspace_skill/SKILL.md) |
| index_workspace — semantic file index | [bundles/index_workspace/SKILL.md](bundles/index_workspace/SKILL.md) |
| get_token_stats — quota audit | [bundles/get_token_stats/SKILL.md](bundles/get_token_stats/SKILL.md) |
| validate_provider — connectivity test | [bundles/validate_provider/SKILL.md](bundles/validate_provider/SKILL.md) |
| local_llm_patch — local Ollama patch (deprecated) | [bundles/local_llm_patch/SKILL.md](bundles/local_llm_patch/SKILL.md) |
| load_skill_prompt — dynamic skill loader | [bundles/load_skill_prompt/SKILL.md](bundles/load_skill_prompt/SKILL.md) |
| vision_tool — image analysis | [bundles/vision_tool/SKILL.md](bundles/vision_tool/SKILL.md) |
| code_mode — sandboxed code exec | [bundles/code_mode/SKILL.md](bundles/code_mode/SKILL.md) |
| coach_tool — structured learning coach | one-liner; see diagnostics below |
| list_models / listAvailableFreeModels — model catalog | one-liner; see diagnostics below |

## Reference Index

| Topic | Reference |
|---|---|
| Pipeline architecture | [references/architecture.md](references/architecture.md) |
| Compression + Ebbinghaus | [references/compression.md](references/compression.md) |
| Log compaction | [references/log-compaction.md](references/log-compaction.md) |
| CAS checkpointing | [references/cas-checkpointing.md](references/cas-checkpointing.md) |
| Grounding eval | [references/grounding-eval.md](references/grounding-eval.md) |
| Hermes skill loader | [references/hermes.md](references/hermes.md) |
| Doc maintainer | [references/doc-maintainer.md](references/doc-maintainer.md) |
| Memory usage guide | [references/memory-usage.md](references/memory-usage.md) |
| Skill & sandbox logic | [references/code-mode-logic.md](references/code-mode-logic.md) |
| get_token_stats | [references/get_token_stats.md](references/get_token_stats.md) |
| index_workspace | [references/index_workspace.md](references/index_workspace.md) |
| validate_provider | [references/validate_provider.md](references/validate_provider.md) |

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

nvidia       (12 models)
pollinations (9 models)
openrouter   (9 models)
kilocode     (8 models)
cloudflare   (4 models)
huggingface  (4 models)
runcrate     (4 models)
gonka        (3 models)
ovhcloud     (3 models)
modelscope   (3 models)
siliconflow  (1 model)
cohere       (1 model)
gemini       (1 model)
groq         (1 model)
```
