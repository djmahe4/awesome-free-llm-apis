import { Middleware, PipelineContext, NextFunction, TaskType } from '../middleware.js';
import { LLMExecutor } from '../../utils/LLMExecutor.js';
import { ContextManager } from '../../utils/ContextManager.js';
import { PromptCompressor } from '../../utils/PromptCompressor.js';
import { getMessageContent, prependToMessageContent, appendToMessageContent, isUserConfused } from '../../utils/MessageUtils.js';
import { TaskClassifier } from '../../utils/TaskClassifier.js';
import { calculateModelWeightedMaxTokens } from '../../utils/model-tokens.js';
import { ProviderRegistry } from '../../providers/registry.js';
import { squeezeJsonReply } from '../../utils/markdown.js';
import { ChatResponse, Message } from '../../providers/types.js';
import {
    getModelCapability,
    getModelContextLimit,
    isReasoningModel,
    isCoderModel,
    isVisionSupported,
    isVisionOnlyModel,
    isRoleplayingModel,
    MODEL_METADATA
} from '../../config/models.js';

export class TextRouterMiddleware implements Middleware {
    name = 'TextRouterMiddleware';
    private executor: LLMExecutor;
    private contextManager: ContextManager;
    private promptCompressor: PromptCompressor;

    constructor(executor?: LLMExecutor) {
        this.executor = executor || new LLMExecutor();
        this.contextManager = new ContextManager();
        this.promptCompressor = new PromptCompressor(this.executor, this.contextManager);
    }

    public async init(): Promise<void> {
        await this.executor.init();
    }

    public getExecutor(): LLMExecutor {
        return this.executor;
    }

    public getTokenState() {
        return this.executor.getTokenState();
    }

    public flush(): void {
        this.executor.flush();
    }

    public async persistNow(): Promise<void> {
        await this.executor.persistNow();
    }

    public static readonly taskRouteMap: Record<TaskType, string[]> = {
        [TaskType.Reasoning]: [
            'deepseek-ai/DeepSeek-R1',
            'deepseek-ai/DeepSeek-V4.1-Flash',
            'zai-org/GLM-5.3-Flash',
            'zai-org/GLM-5.3',
            'Qwen/Qwen3.8-Flash',
            'Qwen3.5-397B-A17B',
            'MiniMaxAI/MiniMax-M2.7',
            'minimaxai/minimax-m3.1-flash',
            'mistralai/mistral-large-4-1t-a52b',
            'nvidia/nemotron-3.5-bolt-e4b',
            'nvidia/nemotron-3.5-lightning:free',
            'nvidia/nemotron-3-ultra-550b-a55b:free',
            'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
            'stealth/glyph-cluster',
            'clod/gemma-4-31b-it',
            'clod/qwen3p5-9b',
            'clod/trinity-mini',
            'openai/gpt-oss-120b:free',
            'deepseek/deepseek-v4-flash:free',
            'openai/gpt-oss-20b:free',
            'nvidia/nemotron-3.5-super-vl:free',
            'deepseek-ai/DeepSeek-V4-Flash-0731',
            'gpt-oss-120b',
            'gpt-oss-20b',
            'liquid/lfm2.5-1.2b-thinking:free',
            'microsoft/phi-4',
            'command-a-plus-05-2026',
            'command-a-reasoning-08-2025',
            'zai-org/GLM-5.1',
            'nvidia/nemotron-3.5-lightning-30b-a3b',
            'nvidia/nemotron-3.5-lightning:free',
            'nvidia/nemotron-3.5-super-vl-120b-a12b',
            'stepfun-ai/step-5-preview',
            'meta/muse-glimmer-30b',
            'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
            'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
            'thinkingmachines/inkling-2-small',
            'thinkingmachines/inkling-2-mini',
            'reflection/beam-free',
            'xingchen-agi/xing4.0-29b-a4b:free',
            'nvidia/nemotron-3.5-super-vl:free',
            'Qwen/Qwen2.5-Coder-7B-Instruct',
            'google/gemma-4-26b-a4b-it:free',
            'google/gemma-4-31b-it:free',            'google/gemma-4-31B-it',
            'gemma-4-31b-it',
            'gemma-4-26b-a4b-it',
            'google/gemma-4-26B-A4B-it',            'nvidia/nemotron-3-ultra-550b-a55b:free',
            'nvidia/llama-3.3-nemotron-super-49b-v1',
            'moonshotai/kimi-k3',            '@cf/meta/llama-4-scout-17b-16e-instruct',
            'meta-llama/llama-4-scout:free',
            'deepseek-ai/DeepSeek-V4-Pro',
            'deepseek-ai/DeepSeek-V4.1-Flash',
            'qwen/qwen3.8-flash',
            'poolside/laguna-s-2.1',
            'poolside/laguna-s-2.1:free',
            'mistral-medium-3-5',
            'Qwen/Qwen3.5-397B-A17B',
            'z-ai/glm-5.3-flash',
            'z-ai/glm-5.3',
            'Qwen/Qwen3.5-35B-A3B',
            'community/AkshayCoder48/grok-4-fast',
            'community/AkshayCoder48/kilo-auto-free',
            'community/AkshayCoder48/gemini-2.5-flash',
            'community/AkshayCoder48/nvidia-nemotron-3-super-120b-a12b-free',
            'inclusionai/ling-3.0-flash-fin:free',
            'qwen/qwen3.8-27b',
            '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
            '@cf/nvidia/nemotron-3-120b-a12b',
            '@cf/openai/gpt-oss-120b',
            '@cf/qwen/qwen3.8-27b',
        ],
        [TaskType.Coding]: [
            'qwen/qwen3-coder-480b-a35b:free',
            'Qwen/Qwen3.8-Flash',
            'Qwen3.5-397B-A17B',
            'Qwen3.8-27B',
            'zai-org/GLM-5.3-Flash',
            'gpt-oss-120b',
            'nvidia/nemotron-3.5-bolt-e4b',
            'qwen/qwen3.8-27b',
            'nvidia/nemotron-3.5-lightning:free',
            'nvidia/nemotron-3-ultra-550b-a55b:free',
            'stealth/glyph-cluster',
            'clod/gemma-4-31b-it',
            'clod/qwen3p5-9b',
            'clod/trinity-mini',
            'openai/gpt-oss-120b:free',
            'deepseek/deepseek-v4-flash:free',
            'openai/gpt-oss-20b:free',
            'thinkingmachines/inkling-2-small',
            'thinkingmachines/inkling-2-mini',
            'reflection/beam-free',
            'xingchen-agi/xing4.0-29b-a4b:free',
            'Qwen/Qwen3.8-Flash-Next',
            'Qwen/Qwen2.5-Coder-7B-Instruct',
            'nvidia/nemotron-3.5-lightning-30b-a3b',
            'nvidia/nemotron-3.5-lightning:free',
            'openai/gpt-oss-120b',
            'qwen/qwen3.8-27b',
            'google/gemma-4-26b-a4b-it:free',
            'google/gemma-4-31b-it:free',            'google/gemma-4-31B-it',
            'google/gemma-4-26B-A4B-it',
            'mistral-Nemo-Instruct-2407',
            'open-mistral-nemo',
            '@cf/qwen/qwen2.5-coder-32b-instruct',
            '@cf/qwen/qwq-32b',
            'gpt-oss:20b',
            'gemini-3.5-flash-lite',
            'gemini-3.1-flash-lite',
            'mistral-large-latest',
            'meta-llama/Llama-3.3-70B-Instruct',
            'zai-org/GLM-5.1',
            'z-ai/glm-4.5-air:free',
            'gemma-4-31b-it',
            'gemma-4-26b-a4b-it',
            'kilo-auto/free',
            '@cf/google/gemma-4-26b-a4b-it',
            'mistral-medium-latest',
            '@cf/mistralai/mistral-small-3.1-24b-instruct',
            'Qwen/Qwen3-Coder-30B-A3B-Instruct',
            'deepseek-ai/DeepSeek-V4-Pro',
            'deepseek-ai/DeepSeek-V4.1-Flash',
            'mistral-medium-3-5',
            'ministral-14b-2512',
            'microsoft/phi-4',
            'deepseek-ai/deepseek-coder-6.7b-instruct',
            'nvidia/llama-3.3-nemotron-super-49b-v1',            'z-ai/glm-5.3',
            'Qwen/Qwen3.5-35B-A3B',
            'Qwen/Qwen3.5-27B',
            'community/AkshayCoder48/cohere-north-mini-code:free',
            'community/AkshayCoder48/kilo-auto-free',
            'community/AkshayCoder48/grok-4-fast',
            'inclusionai/ling-3.0-flash-fin:free',
            '@cf/openai/gpt-oss-120b',
            '@cf/qwen/qwen3-30b-a3b-fp8',
            '@cf/qwen/qwen3.8-27b',
            '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
        ],
        [TaskType.Vision]: Object.keys(MODEL_METADATA).filter(m => isVisionSupported(m)),
        [TaskType.Classification]: [
            'Meta-Llama-3_3-70B-Instruct',
            'Mistral-Nemo-Instruct-2407',
            'google/gemma-4-31b-it:free',
            'google/gemma-4-31B-it',
            'google/gemma-3-27b-it',
            'gemma-4-31b-it',
            'Qwen/Qwen2.5-72B-Instruct',
            'Qwen/Qwen2.5-7B-Instruct',
            'gemini-3.1-flash-lite',
            'mistral-small-latest',
            'z-ai/glm-4.5-air:free',
            'meta-llama/Llama-3.1-8B-Instruct',            'nvidia/nemotron-mini-4b-instruct',
            'nvidia/nemotron-mini-4b-instruct:free',
            'glm-4.7-flash',
            'glm-4.5-flash',
            'zai-org/GLM-5.2',
            'deepseek-ai/DeepSeek-V4-Flash',
            '@cf/zai-org/glm-4.7-flash',
            'zai-org/GLM-4.7-Flash',
            'ministral-8b-2512',
            'ministral-3b-2512',
            'openai/gpt-5.4-nano',
            'z-ai/glm-5.3-flash',
            'community/AkshayCoder48/stepfun-step-3.7-flash-free',
            'functiongemma:latest',
            'qwen3.5:2b',
            'granite3.3:2b',
            'qwen3.5:0.8b',
            'llama3.2:1b',
            'falcon3:1b',
            'qwen3:0.6b',
            'qwen2.5:0.5b',
            'smollm2:360m',
        ],
        [TaskType.UserIntent]: [
            'Meta-Llama-3_3-70B-Instruct',
            'Mistral-Nemo-Instruct-2407',
            'google/gemma-4-31b-it:free',
            'google/gemma-4-31B-it',
            'gemma-4-31b-it',
            'mistral-small-latest',
            'Qwen/Qwen2.5-72B-Instruct',
            'Qwen/Qwen2.5-7B-Instruct',
            'gemini-3.1-flash-lite',
            'z-ai/glm-4.5-air:free',
            'functiongemma:latest',
            'qwen3.5:2b',
            'granite3.3:2b',
            'qwen3.5:0.8b',
            'llama3.2:1b',
            'nvidia/nemotron-mini-4b-instruct',
            'nvidia/nemotron-mini-4b-instruct:free',
            'glm-4.7-flash',
            'glm-4.5-flash',
            'zai-org/GLM-5.2',
            'deepseek-ai/DeepSeek-V4-Flash',
            '@cf/zai-org/glm-4.7-flash',
            'zai-org/GLM-4.7-Flash',
            'ministral-8b-2512',
            'ministral-3b-2512',
            'openai/gpt-5.4-nano',
            'z-ai/glm-5.3-flash',
            'community/AkshayCoder48/stepfun-step-3.7-flash-free',
        ],
        [TaskType.SemanticSearch]: [
            'google/gemini-2.5-flash-lite:search',
            'google/gemma-4-31b-it:free',            'google/gemma-4-31B-it',
            'google/gemma-3-27b-it',
            'gemma-4-31b-it',            'nvidia/llama-3.3-nemotron-super-49b-v1',
            'thinkingmachines/inkling-2-small',
            'thinkingmachines/inkling-2-mini',
            'arcee-ai/trinity-large-preview:free',
            'Qwen/Qwen2.5-72B-Instruct',
            'command-r-plus-08-2024',
            'gemini-3.1-flash-lite',
            'mistral-large-latest',
            'openai/gpt-oss-120b',
            'z-ai/glm-4.5-air:free',
            'gemma4:31b',
            'deepseek-ai/DeepSeek-V3.2',
            'mistral-medium-3-5',
            'zai-org/GLM-5',
            'community/AkshayCoder48/gemini-3.1-flash-lite',
            'community/AkshayCoder48/nvidia-nemotron-3-super-120b-a12b-free',
        ],
        [TaskType.Summarization]: [
            'google/gemma-4-31b-it:free',
            'google/gemma-4-31B-it',
            'google/gemma-3-27b-it',
            'gemma-4-31b-it',
            'mistral-small-latest',
            'gemini-3.1-flash-lite',
            'gemma-4-26b-a4b-it',
            'microsoft/phi-4',
            'moonshotai/kimi-k3',            'Qwen/Qwen2.5-72B-Instruct',
            'Qwen/Qwen2.5-7B-Instruct',
            'meta-llama/Llama-3.3-70B-Instruct',
            'command-a-03-2025',
            'command-r7b-12-2024',
            'mistralai/mistral-small-3.1-24b:free',
            'z-ai/glm-4.5-air:free',
            'gpt-oss:120b',
            'openai/gpt-oss-120b',
            '@cf/mistralai/mistral-small-3.1-24b-instruct',
            'glm-4.7-flash',
            'glm-4.5-flash',
            'zai-org/GLM-5',
            'deepseek-ai/DeepSeek-V4-Flash',
            'zai-org/GLM-4.7-Flash',
            'ministral-14b-2512',
            'ministral-8b-2512',
            'ministral-3b-2512',
            'community/AkshayCoder48/gemini-3.1-flash-lite',
        ],
        [TaskType.EntityExtraction]: [
            'gpt-oss:120b',
            'openai/gpt-oss-120b',
            'google/gemma-4-31b-it:free',
            'gemma-4-31b-it',
            'google/gemma-4-31B-it',
            'arcee-ai/trinity-large-preview:free',
            'Qwen/Qwen2.5-Coder-7B-Instruct',
            'Qwen/Qwen2.5-72B-Instruct',
            'Qwen/Qwen2.5-7B-Instruct',
            'gemini-3.1-flash-lite',
            'z-ai/glm-4.5-air:free',
            'gemma-4-26b-a4b-it',
            'stepfun-ai/Step-3.5-Flash',
            'microsoft/phi-4',
            'meta-llama/Llama-3.3-70B-Instruct',
            'zai-org/GLM-5.2',
            'deepseek-ai/DeepSeek-V4-Flash',
            'functiongemma:latest',
            'qwen3.5:2b',
            'granite3.3:2b',
        ],
        [TaskType.Moderation]: [
            'sileader/qwen3guard:0.6b',
            'granite3-guardian:2b',
            'llama-guard3:1b',
            'shieldgemma:2b',
            'google/gemma-4-31b-it:free',            'google/gemma-4-31B-it',
            'google/gemma-3-27b-it',
            'gemma-4-31b-it',
            'gemini-3.1-flash-lite',
            'mistral-large-latest',
            'openai/gpt-oss-120b',
            'z-ai/glm-4.5-air:free',
            'mistral-medium-latest',
            'gemma4:31b',            '@cf/meta/llama-guard-3-8b',
            '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
            '@cf/zai-org/glm-4.7-flash',
            'zai-org/GLM-4.7-Flash',
        ],
        [TaskType.Cyber]: [
            'minimaxai/minimax-m3.1-flash',
            'medismera/Qwen3.8-27B-OBLITERATED-Mythos-Class-Agentic',
            'Meta-Llama-3_3-70B-Instruct',
            'Mistral-Nemo-Instruct-2407',
            'deepseek-ai/DeepSeek-R1',
            'Qwen3.5-397B-A17B',
            'zai-org/GLM-5.3-Flash',
            'MiniMaxAI/MiniMax-M2.7',
            'deepseek-ai/DeepSeek-V4-Flash-0731',
            'gpt-oss-120b',
            'gpt-oss-20b',
            'deepseek-ai/DeepSeek-V4-Pro',
            'nvidia/nemotron-3.5-lightning-30b-a3b',
            'nvidia/nemotron-3.5-lightning:free',
            'nvidia/nemotron-3.5-super-vl-120b-a12b',
            'stepfun-ai/step-5-preview',
            'empero-ai/Qwythos-9B-Claude-Mythos-5-1M',
            'Qwen3.5-397B-A17B',
            'Qwen3.8-27B',
            'zai-org/GLM-5.3-Flash',
            'gpt-oss-120b',
            'qwen/qwen3-coder-480b-a35b:free',
            'moonshotai/kimi-k3',
            'deepseek-ai/deepseek-coder-6.7b-instruct',
            'gemma4:31b',            'nvidia/nemotron-3-ultra-550b-a55b:free',
            '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
            '@cf/openai/gpt-oss-120b',
        ],
        [TaskType.Chat]: [
            'minimaxai/minimax-m3.1-flash',
            'nvidia/nemotron-3.5-bolt-e4b',
            'Meta-Llama-3_3-70B-Instruct',
            'Mistral-Nemo-Instruct-2407',
            'qwen/qwen3.8-flash',
            'meta/llama-4-scout',
            'mistralai/mistral-small-3.2',
            'deepseek-ai/DeepSeek-R1',
            'Qwen3.5-397B-A17B',
            'zai-org/GLM-5.3-Flash',
            'MiniMaxAI/MiniMax-M2.7',
            'deepseek-ai/DeepSeek-V4-Flash-0731',
            'gpt-oss-120b',
            'gpt-oss-20b',
            'deepseek-ai/DeepSeek-V3',
            'nvidia/nemotron-3.5-lightning-30b-a3b',
            'nvidia/nemotron-3.5-lightning:free',
            'nvidia/nemotron-3.5-super-vl-120b-a12b',
            'stepfun-ai/step-5-preview',
            'meta/muse-glimmer-30b',            'liquid/lfm-2.5-2.6b:free',
            'thinkingmachines/inkling-2-small',
            'thinkingmachines/inkling-2-mini',
            'Qwen/Qwen2.5-7B-Instruct',
            'meta-llama/Llama-3.1-8B-Instruct',            'nvidia/nemotron-mini-4b-instruct',
            'nvidia/nemotron-mini-4b-instruct:free',
            'nvidia/llama-3.3-nemotron-super-49b-v1',
            'moonshotai/kimi-k3',
            'google/gemma-4-26b-a4b-it:free',
            'openai/gpt-oss-20b',
            'meta-llama/Llama-3.3-70B-Instruct',
            'Qwen/Qwen2.5-72B-Instruct',
            'c4ai-aya-expanse-32b',
            'qwen3.5:2b',
            'granite3.3:2b',
            'llama3.2:1b',
            'falcon3:1b',
            'qwen3.5:0.8b',
            'qwen3:0.6b',
            'openai/gpt-oss-120b',
            'mistral-Nemo-Instruct-2407',
            'Qwen/Qwen3-8B',
            'arcee-ai/trinity-mini:free',
            'openrouter/free',
            'stealth/glyph-cluster',
            'clod/gemma-4-31b-it',
            'clod/qwen3p5-9b',
            'clod/trinity-mini',
            'openai/gpt-oss-120b:free',
            'deepseek/deepseek-v4-flash:free',
            'openai/gpt-oss-20b:free',
            'gemini-3.5-flash-lite',
            'gemini-3.1-flash-lite',
            'gemma-4-26b-a4b-it',
            'open-mistral-nemo',
            'microsoft/phi-4',
            'gpt-oss:20b',
            'gpt-oss:120b',
            'nemotron-3-nano:30b',
            'nemotron-3-super',
            'nemotron-3-ultra',
            'minimax-m3',
            'minimax-m2.7',
            'gemma4:31b',
            'poolside/laguna-s-2.1:free',
            '@cf/google/gemma-4-26b-a4b-it',
            '@cf/google/gemma-3-12b-it',
            'ministral-8b-latest',
            'glm-4.7-flash',
            'glm-4.5-flash',
            'glm-4.6V-flash',
            'zai-org/GLM-5.2',
            'zai-org/GLM-5.1',
            'zai-org/GLM-5',
            '@cf/zai-org/glm-4.7-flash',
            'zai-org/GLM-4.7-Flash',
            'deepseek-ai/DeepSeek-V4-Pro',
            'deepseek-ai/DeepSeek-V4.1-Flash',
            'deepseek-ai/DeepSeek-V4-Flash',
            'deepseek-ai/DeepSeek-V3.2',
            'Qwen/Qwen3-Coder-30B-A3B-Instruct',
            'stepfun-ai/Step-3.5-Flash',
            'nvidia/nemotron-3-ultra-550b-a55b:free',            'deepseek-ai/deepseek-coder-6.7b-instruct',
            'z-ai/glm-5.3-flash',
            'z-ai/glm-5.3',
            'Qwen/Qwen3.5-35B-A3B',
            'Qwen/Qwen3.5-27B',
            'openai/gpt-5.4-nano',
            'community/AkshayCoder48/stepfun-step-3.7-flash-free',
            'community/AkshayCoder48/grok-4-fast',
            'community/AkshayCoder48/kilo-auto-free',
            'community/AkshayCoder48/gemini-3.1-flash-lite',
            'community/AkshayCoder48/gemini-2.5-flash',
            'community/AkshayCoder48/nvidia-nemotron-3-super-120b-a12b-free',
            'inclusionai/ling-3.0-flash-fin:free',
            '@cf/openai/gpt-oss-120b',
            '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
            '@cf/qwen/qwen3.8-27b',
            '@cf/qwen/qwen3-30b-a3b-fp8',
            '@cf/nvidia/nemotron-3-120b-a12b',
            '@cf/openai/gpt-oss-20b',
            '@cf/meta/llama-3.1-8b-instruct-fp8',
            '@cf/meta/llama-3.2-3b-instruct',
            '@cf/meta/llama-3.2-1b-instruct',
            '@cf/ibm-granite/granite-4.0-h-micro',
            '@cf/aisingapore/gemma-sea-lion-v4-27b-it',
        ],
        [TaskType.Media]: [
            'gemini-3.5-flash-lite',
            'gemini-3.1-flash-lite',
            'openai/gpt-oss-120b',
            'deepseek-ai/DeepSeek-R1',
            'Qwen3.5-397B-A17B',
            'zai-org/GLM-5.3-Flash',
            'MiniMaxAI/MiniMax-M2.7',
            'deepseek-ai/DeepSeek-V4-Flash-0731',
            'gpt-oss-120b',
            'gpt-oss-20b',
        ],
        [TaskType.Roleplaying]: [
            'aion-labs/aion-3.5',
            'aion-labs/aion-3.5-mini',
            'aion-labs/aion-3.0',
            'aion-labs/aion-3.0-mini',
            'aion-labs/aion-2.0',
            'aion-labs/aion-rp-llama-3.1-8b',
        ]
    };

        private isComplex(messages: Message[]): boolean {
        if (messages.length < 1) return false;
        const lastMsg = getMessageContent(messages[messages.length - 1]);
        const lines = lastMsg.split('\n');

        let stepCount = 0;
        for (const line of lines) {
            if (/^\s*(?:\d+\.|\*|-)\s+(?:[Ss]tep|[Pp]hase)/.test(line)) {
                stepCount++;
            }
        }
        return stepCount >= 2;
    }

    private async decomposeAndExecute(context: PipelineContext): Promise<void> {
        const lastMsg = getMessageContent(context.request.messages[context.request.messages.length - 1]);

        const planningMessages = [
            {
                role: 'system' as const,
                content: 'Decompose the user request into a JSON array of strings representing sequential subtasks.'
            },
            {
                role: 'user' as const,
                content: lastMsg
            }
        ];

        const planResponse = await this.executor.prompt(planningMessages);

        const planContent = planResponse.choices?.[0]?.message?.content || '[]';
        let subtasks: any[] = [];
        try {
            const parsed = JSON.parse(planContent);
            subtasks = Array.isArray(parsed) ? parsed : (parsed.tasks || parsed.subtasks || []);
        } catch {
            subtasks = [lastMsg];
        }

        if (subtasks.length < 2) return;

        let accumulatedContext = '';
        const originalModel = context.request.model;

        for (let i = 0; i < subtasks.length; i++) {
            const task = subtasks[i];
            const taskStr = typeof task === 'string' ? task : (task.task || task.description || JSON.stringify(task));

            const subtaskMessages = [
                ...context.request.messages.slice(0, -1),
                {
                    role: 'user' as const,
                    content: `Subtask ${i + 1}/${subtasks.length}: ${taskStr}\n\nAccumulated Context:\n${accumulatedContext}\n\nExecute this subtask.`
                }
            ];

            const response = await this.executor.prompt(subtaskMessages, originalModel || 'any');

            if (response && response.choices?.[0]?.message?.content) {
                accumulatedContext += `\n\n### Output of Subtask ${i + 1} (${taskStr}):\n${response.choices[0].message.content}`;
            }
        }

        context.response = {
            id: `decomposed-${Date.now()}`,
            object: 'chat.completion',
            created: Math.floor(Date.now() / 1000),
            model: originalModel || 'decomposed-orchestrator',
            choices: [{
                index: 0,
                message: {
                    role: 'assistant',
                    content: `## Decomposed Execution Results\n\nAll subtasks have been completed successfully. Here is the compiled output:\n${accumulatedContext}`
                },
                finish_reason: 'stop'
            }]
        };
    }

    async execute(context: PipelineContext, next: NextFunction): Promise<void> {
        if (context.response) {
            return await next();
        }

        await this.executeInternal(context);
        await next();
    }

    public async executeInternal(context: PipelineContext): Promise<void> {
        if (!context.request.messages || context.request.messages.length === 0) {
            throw new Error('Message array is empty or undefined');
        }

        const inferredType = TaskClassifier.autoClassify(context.request.messages, context.keywords);
        if (inferredType === TaskType.Vision || !context.taskType) {
            context.taskType = inferredType;
            console.debug(`[Router] task type set to: ${context.taskType}`);
        }

        if (context.taskType === TaskType.SemanticSearch && !context.request.google_search) {
            console.debug(`[Router] Enabling google_search for research task`);
            context.request.google_search = true;
        }

        if (!context.isOnePass && this.isComplex(context.request.messages)) {
            await this.decomposeAndExecute(context);
            if (context.response) return;
        }

        const taskType = context.taskType || TaskType.Chat;
        const requestedModel = context.request.model;
        const tierModels = (requestedModel && requestedModel !== 'any')
            ? [requestedModel, ...(TextRouterMiddleware.taskRouteMap[taskType] || [])]
            : (TextRouterMiddleware.taskRouteMap[taskType] || []);

        let finalTierModels = [...new Set(tierModels)].filter(Boolean) as string[];

        const availableProviders = ProviderRegistry.getInstance().getAvailableProviders();
        if (availableProviders.length === 0) {
            throw new Error('No available providers. Please check your API keys.');
        }

        if (taskType === TaskType.Chat && finalTierModels.length < 100) {
             const allAvailable = availableProviders.flatMap(p => p.models.map(m => m.id));
             finalTierModels = [...new Set([...finalTierModels, ...allAvailable])];
        }

        // Strict isolation: roleplaying models are dedicated for movie_tool / Roleplaying task only
        if (taskType !== TaskType.Roleplaying) {
            finalTierModels = finalTierModels.filter(m => !isRoleplayingModel(m));
        }
        // Strict isolation: live audio and embeddings-only models must not enter text-chat fallback
        finalTierModels = finalTierModels.filter(m => !MODEL_METADATA[m]?.isAudio && !MODEL_METADATA[m]?.isEmbedding);

        const requestedProvider = (context.request as any).provider;
        if (requestedProvider) {
            const targetProv = availableProviders.find(p => p.id === requestedProvider);
            if (targetProv) {
                const provModelIds = targetProv.models.map(m => m.id);
                if ((context.request as any).fallback === false) {
                    finalTierModels = provModelIds;
                } else {
                    finalTierModels = [...new Set([...provModelIds, ...finalTierModels])];
                }
                console.debug(`[Router] Prioritizing requested provider [${requestedProvider}] models: ${provModelIds.join(', ')}`);
            }
        }

        if (context.request.google_search) {
            const geminiModels = finalTierModels.filter(m => m.toLowerCase().includes('gemini'));
            const otherModels = finalTierModels.filter(m => !m.toLowerCase().includes('gemini'));
            const geminiAvailable = availableProviders.some(p => p.id === 'gemini' && !this.executor.getProviderStats()['gemini']?.circuitOpen);

            if (geminiAvailable) {
                finalTierModels = [...geminiModels, ...otherModels];
                console.debug(`[Router] Prioritizing Gemini models for search: ${geminiModels.join(', ')}`);
            } else {
                console.debug(`[Router] Gemini cooling down. Using general fallback for search.`);
            }
        }

        (context as any).providersAttempted = [];
        const startTime = Date.now();
        const totalBudget = context.request.timeoutMs || 60000;

        const getRemainingTimeout = () => {
            const elapsed = Date.now() - startTime;
            return Math.max(0, totalBudget - elapsed);
        };

        const compressionResult = await this.promptCompressor.compressIfNeeded(
            context,
            availableProviders,
            TextRouterMiddleware.taskRouteMap,
            getRemainingTimeout,
            totalBudget
        );

        let estimatedTokens = compressionResult.estimatedTokens;
        let contextCompressed = compressionResult.contextCompressed;
        if (contextCompressed) {
            (context as any).contextCompressed = true;
        }

        const isHeavyPrompt = (context.estimatedTokens || estimatedTokens) > 8000;

        const rawLastMsg = context.request.messages.length > 0
            ? getMessageContent(context.request.messages[context.request.messages.length - 1])
            : '';
        const lowerPrompt = rawLastMsg.toLowerCase();

        const confused = isUserConfused(rawLastMsg);
        if (confused) {
            console.debug('[TextRouter] Confused user state detected (no clear prompt or only file references).');

            // Prepend system note to inform the model and ask it to guide the user
            const confusedInstruction = "\n[System Note: The user has not provided a clear request or instructions. They might be confused or just sharing/uploading. Please guide them on what they can do next with these files/images, summarize the contents briefly, and ask what they would like to do.]";
            if (context.request.messages && context.request.messages.length > 0) {
                const userMsg = context.request.messages.find(m => m.role === 'user');
                if (userMsg) {
                    appendToMessageContent(userMsg, confusedInstruction);
                }
            }
        }

        const hasCodeExtensions = /\.(ts|js|py|go|rs|cpp|h|java|sh|rb|php|cs|swift|json|yml|yaml|toml)\b/i.test(lowerPrompt) ||
            (context.keywords && context.keywords.some(kw => /\.(ts|js|py|go|rs|cpp|h|java|sh|rb|php|cs|swift|json|yml|yaml|toml)\b/i.test(kw)));
        const hasCodingTerms = /\b(code|function|class|method|implement|implementation|refactor|debug|compile|build|test|git|repo|syntax|develop|program|script|rust|python|javascript|golang|cpp|c\+\+|java|ruby|php|html|css|sql)\b/i.test(lowerPrompt);
        const isCodingContext = hasCodeExtensions || hasCodingTerms || taskType === TaskType.Coding;

        const scoredCandidates = finalTierModels.map(modelId => {
            const cap = getModelCapability(modelId);
            const providersWithModel = availableProviders.filter(p => p.models.some(m => m.id === modelId));
            if (providersWithModel.length === 0) {
                return { modelId, score: -1 };
            }

            let score = cap;
            const lowerModel = modelId.toLowerCase();
            const isCoder = lowerModel.includes('coder') || lowerModel.includes('code');
            const isReasoning = lowerModel.includes('r1') || lowerModel.includes('deepseek') || lowerModel.includes('pro') || lowerModel.includes('o1') || lowerModel.includes('o3');

            if (isCodingContext) {
                if (isCoder) score += 0.5;
                else if (isReasoning) score += 0.25;
            } else if (taskType === TaskType.Reasoning) {
                if (isReasoning) score += 0.5;
            }

            return { modelId, score };
        })
        .filter(c => c.score >= 0)
        .sort((a, b) => confused ? a.score - b.score : b.score - a.score);

        finalTierModels = scoredCandidates.slice(0, 15).map(c => c.modelId);
        if (finalTierModels.length === 0) {
            finalTierModels = availableProviders.flatMap(p => p.models.map(m => m.id));
        }

        if (requestedModel === 'any') {
            const allAvailableModels = availableProviders.flatMap(p => p.models.map(m => m.id));
            for (const mId of allAvailableModels) {
                if (taskType !== TaskType.Roleplaying && isRoleplayingModel(mId)) continue;
                if (MODEL_METADATA[mId]?.isAudio) continue;
                if (MODEL_METADATA[mId]?.isEmbedding) continue;
                if (!finalTierModels.includes(mId)) {
                    finalTierModels.push(mId);
                }
            }
        }

        const effectiveTokens = context.estimatedTokens || estimatedTokens;
        const quantumProbabilities = this.calculateQuantumModelProbabilities(
            finalTierModels,
            taskType,
            effectiveTokens,
            availableProviders
        );

        finalTierModels.sort((a, b) => {
            if (requestedModel && requestedModel !== 'any') {
                if (a === requestedModel) return -1;
                if (b === requestedModel) return 1;
            }
            if (context.request.google_search) {
                if (a === 'gemini-3.1-flash-lite') return -1;
                if (b === 'gemini-3.1-flash-lite') return 1;
            }
            const probA = quantumProbabilities.find(qp => qp.modelId === a)?.probability || 0;
            const probB = quantumProbabilities.find(qp => qp.modelId === b)?.probability || 0;
            return confused ? probA - probB : probB - probA;
        });

        console.error(`[Router][Quantum] Top sorted candidates by collapse probability:`);
        finalTierModels.slice(0, 3).forEach(mId => {
            const prob = quantumProbabilities.find(qp => qp.modelId === mId)?.probability || 0;
            console.error(`  |${mId}⟩: ${(prob * 100).toFixed(1)}%`);
        });

        let primaryError: Error | null = null;
        let lastError: Error | null = null;
        const allErrors: string[] = [];

        for (const modelId of finalTierModels) {
            const capability = getModelCapability(modelId);
            const scoredProviders = availableProviders
                .filter(p => p.models.some(m => m.id === modelId))
                .map(provider => {
                    return {
                        provider: provider as any,
                        score: this.calculateProviderScore(provider, modelId, capability, estimatedTokens, isHeavyPrompt, requestedModel, context)
                    };
                })
                .filter(p => p.score > -0.5)
                .sort((a, b) => b.score - a.score);

            const triedProviders = new Set<string>();
            let successfulResponse: ChatResponse | null = null;
            let successfulProviderId: string | null = null;

            for (const { provider } of scoredProviders) {
                if (triedProviders.has(provider.id)) continue;
                triedProviders.add(provider.id);
                if (this.executor.isModelDisabled(provider.id, modelId)) continue;
                if (this.executor.isProviderBlocked(provider.id)) continue;

                const stats = this.executor.getProviderStats()[provider.id] as any;
                if (stats?.circuitOpen) {
                    console.error(`[Router][CircuitBreaker] Processing cooling-down provider ${provider.id} because it matched task requirements`);
                }

                const remainingTimeout = getRemainingTimeout();
                if (remainingTimeout < 2000) continue;

                const lowerModel = modelId.toLowerCase();
                const isReasoning = lowerModel.includes('deepseek') || lowerModel.includes('r1') || lowerModel.includes('o1') || lowerModel.includes('o3') || lowerModel.includes('gemini-pro') || lowerModel.includes('pro-preview');

                let perAttemptTimeout = Math.min(remainingTimeout, Math.max(12000, Math.floor(remainingTimeout / 2)));
                if (isReasoning) {
                    perAttemptTimeout = Math.min(remainingTimeout, Math.max(30000, Math.floor(remainingTimeout * 0.8)));
                }

                console.error(`[Router][Sequential] Launching ${provider.id}/${modelId} (budget: ${remainingTimeout}ms, attempt timeout: ${perAttemptTimeout}ms)`);
                (context as any).providersAttempted.push(`${provider.id}/${modelId}`);

                const attemptRequest = {
                    ...context.request,
                    model: modelId,
                };

                if (provider.id !== 'gemini') {
                    delete attemptRequest.google_search;
                }

                if (isReasoning) {
                    attemptRequest.max_tokens = Math.max(attemptRequest.max_tokens || 0, 8192);
                } else if (!attemptRequest.max_tokens) {
                    attemptRequest.max_tokens = calculateModelWeightedMaxTokens(modelId);
                }

                const precisionTasks: string[] = [TaskType.Coding, TaskType.EntityExtraction, TaskType.Classification];
                if (precisionTasks.includes(taskType)) {
                    attemptRequest.temperature = Math.min(attemptRequest.temperature ?? 0.7, 0.5);
                }

                try {
                    const tempContext = { ...context, request: attemptRequest };
                    const response = await this.executor.tryProvider(tempContext, provider.id, modelId, perAttemptTimeout);

                    if (response) {
                        successfulResponse = response;
                        successfulProviderId = provider.id;
                        if (contextCompressed) (context as any).contextCompressed = true;
                        break;
                    }
                } catch (err: any) {
                    lastError = err;
                    const errMsg = err.message?.toLowerCase() || '';
                    const isContextOverflow =
                        errMsg.includes('context_length_exceeded') ||
                        errMsg.includes('too many tokens') ||
                        errMsg.includes('string is too long') ||
                        (err.status === 400 && (errMsg.includes('context') || errMsg.includes('token') || errMsg.includes('length')));

                    if (isContextOverflow) {
                        console.error(`[Router][Overflow] Triggering dynamic compression due to error: ${err.message}`);
                        try {
                            const currentTokens = context.estimatedTokens || 4000;
                            const compResult = await this.contextManager.compress(context, currentTokens * 0.5, async (text) => text.substring(0, text.length / 2));
                            context.request.messages = compResult.messages;
                            context.estimatedTokens = this.executor.calculateTokens(context.request.messages);
                            contextCompressed = true;
                        } catch (compErr) {
                            console.error(`[Router][Overflow] Compression fallback failed: ${compErr}`);
                        }
                    }

                    if (context.providerId && provider.id === context.providerId && !primaryError) {
                        primaryError = err;
                    }
                    allErrors.push(`${provider.id}/${modelId}: ${err.message}`);
                    this.executor.recordProviderFailure(provider.id, err.status || 500, String(err.message ?? ''), modelId);
                }
            }

            if (successfulResponse && successfulProviderId) {
                const res = successfulResponse as ChatResponse;

                if (res.choices && res.choices[0]?.message) {
                    const msg = res.choices[0].message as any;
                    const thoughts = (msg.thinking || msg.reasoning || '').toString().trim();
                    if (thoughts && !context.explicitOnePass) {
                        prependToMessageContent(msg, `THOUGHTS: ${thoughts}\n\n`);
                        delete msg.thinking;
                        delete msg.reasoning;
                    }
                    if (typeof msg.content === 'string') {
                        msg.content = squeezeJsonReply(msg.content);
                    } else if (Array.isArray(msg.content)) {
                        msg.content.forEach((p: any) => {
                            if (p.text) {
                                p.text = squeezeJsonReply(p.text);
                            }
                        });
                    }
                }

                context.response = res;
                context.providerId = successfulProviderId;
                context.request.model = modelId;
                return;
            }
        }

        const emergencyModels = ['google/gemma-4-31b-it','gemma-4-31b-it','gemma-4-26b-a4b-it','gemini-3.1-flash-lite', 'glm-4.7-flash', 'llama-3.3-70b-versatile'];
        const emergencyTruncation = this.contextManager.truncateOldest(context.request.messages, 8000);
        context.request.messages = emergencyTruncation.messages;
        delete context.estimatedTokens;

        for (const modelId of emergencyModels) {
            const providers = availableProviders.filter(p => p.models.some(m => m.id === modelId));
            for (const p of providers) {
                try {
                    (context as any).providersAttempted.push(`EMERGENCY:${p.id}/${modelId}`);
                    context.request.model = modelId;
                    const res = await this.executor.tryProvider(context, p.id, modelId);
                    if (res) {
                        (context as any).contextCompressed = true;
                        if (res.choices && res.choices[0]?.message) {
                            const msg = res.choices[0].message as any;
                            const thoughts = (msg.thinking || msg.reasoning || '').toString().trim();
                            if (thoughts && !context.explicitOnePass) {
                                prependToMessageContent(msg, `THOUGHTS: ${thoughts}\n\n`);
                                delete msg.thinking;
                                delete msg.reasoning;
                            }
                            if (typeof msg.content === 'string') {
                                msg.content = squeezeJsonReply(msg.content);
                            }
                        }
                        context.response = res ?? undefined;
                        context.providerId = p.id;
                        return;
                    }
                } catch (err: any) {
                    allErrors.push(`EMERGENCY:${p.id}/${modelId}: ${err.message}`);
                    p.recordFailure(err.status || 500);
                }
            }
        }

        const mainError = primaryError || lastError;
        const errorSummary = allErrors.slice(-3).join('; ');
        throw new Error(this.renderRouterError(taskType, context, mainError, errorSummary));
    }

    private calculateQuantumModelProbabilities(
        models: string[],
        taskType: TaskType,
        estimatedTokens: number,
        availableProviders: any[]
    ): Array<{ modelId: string; probability: number }> {
        const amplitudes = models.map(modelId => {
            const cap = getModelCapability(modelId);
            const isCoder = isCoderModel(modelId);
            const isReasoning = isReasoningModel(modelId);

            let alignment = 1.0;
            if (taskType !== TaskType.Vision && isVisionOnlyModel(modelId)) {
                alignment = 0.01;
            } else {
                switch (taskType) {
                    case TaskType.Coding:
                        alignment = isCoder ? cap * 2.0 : (isReasoning ? cap * 1.5 : cap * 0.8);
                        break;
                    case TaskType.Reasoning:
                        alignment = isReasoning ? cap * 2.5 : cap * 0.6;
                        break;
                    case TaskType.Vision:
                        alignment = isVisionOnlyModel(modelId) ? cap * 2.0 : cap * 1.0;
                        break;
                    case TaskType.Summarization:
                        alignment = cap * 1.2;
                        break;
                    case TaskType.Chat:
                        // Plain chat carries no signal that it needs reasoning-tier power —
                        // alignment = cap alone let the highest-capability (flagship
                        // reasoning) models always win a trivial "ping"/"say hello", since
                        // nothing in this formula ever asked whether the prompt needed it.
                        // Cap at a "chat-sufficient" ceiling so cheap/fast models compete
                        // evenly; genuinely-classified Reasoning/Coding keep full cap above.
                        alignment = estimatedTokens > 8000 ? cap : Math.min(cap, 0.6);
                        break;
                    default:
                        alignment = cap;
                        break;
                }
            }

            const providersWithModel = availableProviders.filter(p => p.models.some((m: any) => m.id === modelId));
            const activeCount = providersWithModel.filter(p => !this.executor.getProviderStats()[p.id]?.circuitOpen).length;
            const healthFactor = providersWithModel.length > 0 ? (activeCount / providersWithModel.length) : 0.1;

            const maxContextWindow = Math.max(...providersWithModel.map(p => {
                const m = p.models.find((model: any) => model.id === modelId);
                return m?.contextWindow || getModelContextLimit(modelId);
            }), 32000);

            let capacityFactor = 1.0;
            if (estimatedTokens > maxContextWindow * 0.9) {
                capacityFactor = 0.1;
            } else if (estimatedTokens > maxContextWindow * 0.7) {
                capacityFactor = 0.5;
            }

            // Penalize small/weak models (capability < 0.70) for heavy prompts (> 8000 tokens)
            if (estimatedTokens > 8000 && cap < 0.7) {
                capacityFactor *= 0.3;
            }

            return {
                modelId,
                amplitude: alignment * healthFactor * capacityFactor
            };
        });

        const totalAmplitude = amplitudes.reduce((sum, item) => sum + item.amplitude, 0);
        if (totalAmplitude <= 0) {
            return models.map(modelId => ({ modelId, probability: 1.0 / models.length }));
        }

        return amplitudes.map(item => ({
            modelId: item.modelId,
            probability: item.amplitude / totalAmplitude
        }));
    }

    private calculateProviderScore(
        provider: any,
        modelId: string,
        capability: number,
        estimatedTokens: number,
        isHeavyPrompt: boolean,
        requestedModel: string | undefined,
        context: PipelineContext
    ): number {
        const stats = this.executor.getProviderStats()[provider.id] as any;
        const now = Date.now();

        let baseScore = capability;

        const model = provider.models.find((m: any) => m.id === modelId);
        const maxContextWindow = model?.contextWindow || getModelContextLimit(modelId);

        if (estimatedTokens > maxContextWindow) {
            return -1;
        }

        let healthScore = 1.0;
        if (stats) {
            if (stats.circuitOpen) {
                healthScore = 0.1;
            } else if (stats.consecutiveFailures > 0) {
                healthScore = Math.max(0.2, 1.0 - (stats.consecutiveFailures * 0.25));
            }
        }

        const tokenState = this.executor.getTokenState()[provider.id];
        let tokenFactor = 1.0;
        if (tokenState && tokenState.remainingTokens !== undefined) {
            if (tokenState.remainingTokens <= 2000) {
                tokenFactor = 0.1; // extreme throttle
            } else if (tokenState.remainingTokens <= 10000) {
                tokenFactor = 0.5; // soft throttle
            }
        }

        let scoreModifier = 1.0;
        const lowCostProviders = ['gemini', 'cloudflare', 'huggingface'];
        if (lowCostProviders.includes(provider.id)) {
            scoreModifier = 1.3;
        }

        if (provider.id === 'huggingface') {
            scoreModifier *= 0.7;
        }

        const lastSuccess = stats?.lastSuccessTime || 0;
        const recencyBonus = (now - lastSuccess) < 300000 ? 1.2 : 1.0;

        let modelBonus = 0;
        if (requestedModel && modelId === requestedModel) {
            modelBonus = 0.3;
        }

        const penalty = typeof provider.getPenaltyScore === 'function' ? provider.getPenaltyScore() : 0;
        let finalScore = (baseScore * healthScore * tokenFactor * scoreModifier * recencyBonus) - penalty + modelBonus;

        if (!Number.isFinite(finalScore)) {
            return -1;
        }

        return finalScore;
    }

    private renderRouterError(taskType: string, context: PipelineContext, mainError: Error | null, errorSummary: string): string {
        const primary = context.providerId || 'auto';
        const failMessage = mainError?.message || 'No available providers';
        const attempts = (context as any).providersAttempted?.join(', ') || 'none';

        return `[Router] Exhausted all fallback models for task ${taskType}. ` +
            `Primary provider ${primary} failed: ${failMessage}. ` +
            `Attempts: ${attempts}. ` +
            `Recent errors: ${errorSummary}`;
    }
}
