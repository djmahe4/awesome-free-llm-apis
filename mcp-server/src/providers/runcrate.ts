import { BaseProvider } from './base.js';
import type { ProviderModel, RateLimits } from './types.js';

export class RuncrateProvider extends BaseProvider {
  readonly id = 'runcrate';
  readonly name = 'Runcrate';
  readonly baseURL = 'https://api.runcrate.ai/v1/';
  readonly envVar = 'RUNCRATE_API_KEY';
  readonly rateLimits: RateLimits = { rpm: 30 }; // Shared weekly free allowance

  readonly models: ProviderModel[] = [
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash', name: 'DeepSeek V4.1 Flash (Vision & Reasoning)' },
    { id: 'zai-org/GLM-5.3-Flash', name: 'GLM 5.3 Flash (Vision & Reasoning)' },
    { id: 'zai-org/GLM-5.3', name: 'GLM 5.3 (Reasoning)' },
    { id: 'Qwen/Qwen3.8-Flash', name: 'Qwen 3.8 Flash (Reasoning & Coding)' },
    { id: 'openai/gpt-oss-120b', name: 'GPT OSS 120B (Reasoning)' },
  ];
}
