/**
 * @file _changed-models.ts
 * @description Model IDs added/removed per provider by upstream data.json merges
 * (including 2026-08-21 167013f, 2026-10-05 41197cb and 2026-10-23 upstream/main). Used by the provider
 * smoke-test scripts to verify newly added models and confirm whether removed
 * models are truly dead.
 * Gemini is excluded per user instruction.
 * Cerebras, GitHub Models, and Mistral AI are fully deprecated.
 */

export interface ChangedModels {
  added: string[];
  removed: string[];
}

export const CHANGED_MODELS: Record<string, ChangedModels> = {
  // cerebras entry removed as of v1.1.0 — provider fully deprecated (free tier replaced by mandatory payment method)
  // github-models entry removed as of v1.0.9 — provider fully deprecated (see src/providers/github-models.ts)
  // mistral entry removed as of v1.1.3 — provider fully deprecated (free tier removed upstream in PR #232 / #234)
  axforge: {
    added: [
      'qwen3.8-27b',
      'qwen3.8-flash-next',
      'glm-5.3-flash',
      'mimo-v2.6-flash',
    ],
    removed: [],
  },
  cohere: {
    added: [],
    removed: [],
  },
  groq: {
    added: [
      'qwen/qwen3.8-27b',
    ],
    removed: [
      'groq/compound',
      'groq/compound-mini',
      'qwen/qwen3.6-27b',
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
    ],
  },
  huggingface: {
    added: [],
    removed: [],
  },
  kilocode: {
    added: [
      'tencent/hy3:free',
      'nvidia/nemotron-3.5-lightning:free',
      'cohere/north-mini-code:free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      'kilo-auto/free',
      'inclusionai/ling-3.1-flash',
      'apodex/apodex-1.1-mini:free',
      'dots-studio/dots-3-note-preview:free',
      'nvidia/nemotron-3.5-super-vl:free',
    ],
    removed: [
      'poolside/laguna-s-2.1:free',
      'poolside/laguna-xs-2.1:free',
      'liquid/lfm-2.5-2.6b:free',
      'recursive/flint-v1.0:free',
      'xingchen-agi/xing4.0-29b-a4b:free',
      'reflection/beam-free',
      'nvidia/nemotron-3.5-content-safety:free',
      'nvidia/nemotron-3-super-120b-a12b:free',
      'inclusionai/ling-3.0-flash:free',
      'inclusionai/ling-3.0-flash-sante:free',
      'stepfun/step-3.7-flash:free',
      'qwen/qwen3.8-27b:free',
    ],
  },
  mistral: {
    added: [],
    removed: [],
  },
  nvidia: {
    added: [
      'moonshotai/kimi-k3_1-pro',
      'mistralai/mistral-large-4-1t-a52b',
      'nvidia/nemotron-3.5-bolt-e4b',
      'minimaxai/minimax-m3.1-flash',
      'black-forest-labs/flux-3-image-klein',
    ],
    removed: [
      'google/gemma-4-31b-it',
      'nvidia/nemotron-3-nano-30b-a3b',
      'meta/llama-3.3-70b-instruct',
      'mistralai/mistral-nemotron',
      'minimaxai/minimax-m3',
      'openai/gpt-oss-120b',
      'deepseek-ai/deepseek-v4-flash',
      'mistralai/mistral-medium-3.5-128b',
      'deepseek-ai/deepseek-v4-pro',
    ],
  },
  'ollama-cloud': {
    added: [],
    removed: [],
  },
  openrouter: {
    added: [
      'apodex/apodex-1.1-mini:free',
      'inclusionai/ling-3.0-flash-sante:free',
      'qwen/qwen3.8-27b:free',
      'dots-studio/dots-3-note-preview:free',
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      'nvidia/nemotron-3.5-super-vl:free',
    ],
    removed: [
      'poolside/laguna-s-2.1:free',
      'poolside/laguna-xs-2.1:free',
      'liquid/lfm-2.5-2.6b:free',
      'recursive/flint-v1.0:free',
      'xingchen-agi/xing4.0-29b-a4b:free',
      'thinkingmachines/inkling:free',
      'thinkingmachines/inkling-small:free',
      'nvidia/nemotron-3.5-content-safety:free',
      'nvidia/nemotron-3-super-120b-a12b:free',
      'openai/gpt-oss-20b:free',
      'inclusionai/ling-3.0-flash:free',
      'nvidia/nemotron-3-nano-30b-a3b:free',
      'nvidia/nemotron-nano-12b-v2-vl:free',
      'nvidia/nemotron-nano-9b-v2:free',
    ],
  },
  llm7: {
    added: [
      'gpt-oss:20b',
      'mistral-Nemo-Instruct-2407',
      'codestral-latest',
    ],
    removed: [
      'minimax-m2.7',
      'nemotron-3-nano:30b',
      'DeepSeek-V4-Flash-0731',
      'deepseek-r1-0528',
      'deepseek-v3-0324',
      'gemini-2.5-flash-lite',
      'gpt-4o-mini',
      'mistral-small-3.1-24b',
      'qwen2.5-coder-32b',
    ],
  },
  siliconflow: {
    added: [
      'XingChenAGI/Xing4.0-29B',
    ],
    removed: [
      'deepseek-ai/DeepSeek-R1-Distill-Qwen-7B',
      'Qwen/Qwen3-8B',
    ],
  },
  modelscope: {
    added: [
      'Qwen/Qwen3.5-35B-A3B',
      'Qwen/Qwen3.5-27B',
    ],
    removed: [],
  },
  cloudflare: {
    added: [
      '@cf/google/gemma-4-26b-a4b-it',
      '@cf/zai-org/glm-4.7-flash',
    ],
    removed: [
      '@cf/moonshotai/kimi-k2.7-code',
      '@cf/zhipuai/glm-4.7-flash',
    ],
  },
  // gonka-broker: new upstream provider (2026-10-23) - MiniMaxAI/MiniMax-M2.7, deepseek-ai/DeepSeek-V4-Flash-0731,
  // zai-org/GLM-5.3-Flash, BAAI/bge-m3 (embeddings); no local provider adapter yet.
  gonka: {
    added: [
      'zai-org/GLM-5.3-Flash',
      'MiniMaxAI/MiniMax-M2.7',
      'deepseek-ai/DeepSeek-V4-Flash-0731',
    ],
    removed: [],
  },
  ovhcloud: {
    added: [
      'Qwen3.5-397B-A17B',
      'gpt-oss-120b',
      'gpt-oss-20b',
      'Meta-Llama-3_3-70B-Instruct',
      'Qwen3.8-27B',
      'Qwen3.6-27B',
      'Qwen3.5-9B',
      'Qwen2.5-VL-72B-Instruct',
      'Mistral-Small-3.2-24B-Instruct-2506',
    ],
    removed: [
      'Mistral-Nemo-Instruct-2407',
    ],
  },
  runcrate: {
    added: [
      'deepseek-ai/DeepSeek-V4.1-Flash',
      'zai-org/GLM-5.3-Flash',
      'zai-org/GLM-5.3',
      'Qwen/Qwen3.8-Flash',
      'openai/gpt-oss-120b',
    ],
    removed: [],
  },
  zhipu: {
    added: [],
    removed: [],
  },
};
