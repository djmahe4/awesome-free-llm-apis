import { BaseProvider } from './base.js';
import type { ProviderModel, RateLimits } from './types.js';

/**
 * CLōD — Canadian inference provider with permanent free tier (no credit card).
 * 50 requests and 200K tokens per day shared across free text models.
 */
export class ClodProvider extends BaseProvider {
  readonly id = 'clod';
  readonly name = 'CLōD';
  readonly baseURL = 'https://api.clod.io/v1/';
  readonly envVar = 'CLOD_API_KEY';
  readonly rateLimits: RateLimits = { rpd: 50 };

  readonly models: ProviderModel[] = [
    { id: 'clod/gemma-4-31b-it', name: 'Gemma 4 31B IT' },
    { id: 'clod/qwen3p5-9b', name: 'Qwen 3.5 9B' },
    { id: 'clod/trinity-mini', name: 'Trinity Mini' },
  ];
}
