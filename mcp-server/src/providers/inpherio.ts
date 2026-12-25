import { BaseProvider } from './base.js';
import type { ProviderModel, RateLimits } from './types.js';

/**
 * Inpherio — UK inference marketplace with permanent free tier (no credit card).
 * 25 free calls/day (20,000 tokens/day) shared across models; 8–15 calls/hour per model.
 * Response header `X-Inpherio-Free-Tier` indicates whether a call used the free tier.
 */
export class InpherioProvider extends BaseProvider {
  readonly id = 'inpherio';
  readonly name = 'Inpherio';
  readonly baseURL = 'https://inpherio.co.uk/v1/';
  readonly envVar = 'INPHERIO_API_KEY';
  readonly rateLimits: RateLimits = { rpd: 25 };

  readonly models: ProviderModel[] = [
    { id: 'qwen3.5:2b', name: 'Qwen 3.5 2B' },
    { id: 'functiongemma:latest', name: 'FunctionGemma' },
    { id: 'qwen3.5:0.8b', name: 'Qwen 3.5 0.8B' },
    { id: 'granite3.3:2b', name: 'Granite 3.3 2B' },
    { id: 'smollm2:360m', name: 'SmolLM2 360M' },
    { id: 'qwen2.5:0.5b', name: 'Qwen 2.5 0.5B' },
    { id: 'qwen3:0.6b', name: 'Qwen 3 0.6B' },
    { id: 'llama3.2:1b', name: 'Llama 3.2 1B' },
    { id: 'falcon3:1b', name: 'Falcon 3 1B' },
    { id: 'sileader/qwen3guard:0.6b', name: 'Qwen3Guard 0.6B (Safety)' },
    { id: 'granite3-guardian:2b', name: 'Granite 3 Guardian 2B (Safety)' },
    { id: 'llama-guard3:1b', name: 'Llama Guard 3 1B (Safety)' },
    { id: 'shieldgemma:2b', name: 'ShieldGemma 2B (Safety)' },
    // Note: d3:2b is a decision/routing model on POST /v1/systemone (not /v1/chat/completions)
  ];

  async decide(payload: { state: string; questions: Record<string, unknown>; model?: string; timeoutMs?: number }): Promise<any> {
    this.checkRateLimit();
    const apiKey = this.getApiKey();
    if (!apiKey) throw new Error('INPHERIO_API_KEY not configured');
    const res = await fetch('https://inpherio.co.uk/v1/systemone', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: payload.model || 'd3:2b', state: payload.state, questions: payload.questions }),
      signal: AbortSignal.timeout(payload.timeoutMs ?? 30_000),
    });
    if (!res.ok) throw new Error(`Inpherio Decision HTTP ${res.status}: ${await res.text()}`);
    this.recordRequest();
    return res.json();
  }
}
