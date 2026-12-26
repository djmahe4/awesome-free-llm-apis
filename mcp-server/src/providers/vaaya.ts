import { BaseProvider } from './base.js';
import type { ProviderModel, RateLimits } from './types.js';

/**
 * Vaaya — US inference provider with permanent free tier (no credit card; GitHub >= 90d old).
 * 30 RPM and 200,000 tokens/day on chat models, plus 1,000,000 embedding tokens/day.
 */
export class VaayaProvider extends BaseProvider {
  readonly id = 'vaaya';
  readonly name = 'Vaaya';
  readonly baseURL = 'https://vaaya.ai/api/llm/v1/';
  readonly envVar = 'VAAYA_API_KEY';
  readonly rateLimits: RateLimits = { rpm: 30 };

  readonly models: ProviderModel[] = [
    { id: 'openai/gpt-oss-120b:free', name: 'GPT-OSS 120B (Free)' },
    { id: 'deepseek/deepseek-v4-flash:free', name: 'DeepSeek V4 Flash (Free)' },
    { id: 'google/gemma-4-26b-a4b-it:free', name: 'Gemma 4 26B A4B IT (Free)' },
    { id: 'openai/gpt-oss-20b:free', name: 'GPT-OSS 20B (Free)' },
    // Note: qwen/qwen3-embedding-8b:free is embeddings-only (/embeddings), not supported by BaseProvider.chat()
  ];
}
