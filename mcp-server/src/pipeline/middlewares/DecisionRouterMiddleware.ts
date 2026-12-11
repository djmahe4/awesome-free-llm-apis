import { Middleware, PipelineContext, NextFunction } from '../middleware.js';
import { ProviderRegistry } from '../../providers/registry.js';
import { NvidiaProvider } from '../../providers/nvidia.js';
import { InpherioProvider } from '../../providers/inpherio.js';

export interface DecisionRequest {
  state: string;
  questions: Record<string, unknown>;
  model?: string;
  preferRemote?: boolean;
  timeoutMs?: number;
}

export interface DecisionResult {
  provider: 'ollama' | 'nvidia' | 'inpherio';
  model: string;
  answers: Record<string, unknown>;
  usage?: Record<string, unknown>;
}

/**
 * Routes typed-decision requests (`choice` / `noul` / `score`) across:
 *   1. Local Ollama (`laya:421m-typed-decisions-bf16`, `/v1/systemone`)
 *   2. NVIDIA NIM (`perplexity-ai/pplx-decider-v1.3`, `/v1/decisions`)
 *   3. Inpherio (`d3:2b`, `/v1/systemone`)
 */
export async function decideTyped(req: DecisionRequest): Promise<DecisionResult> {
  const errors: string[] = [];

  if (!req.preferRemote) {
    const baseUrl = (process.env.OLLAMA_LOCAL_BASE_URL ?? 'http://localhost:11434').replace(/\/+$/, '');
    try {
      const res = await fetch(`${baseUrl}/v1/systemone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: req.model || 'laya:421m-typed-decisions-bf16', state: req.state, questions: req.questions }),
        signal: AbortSignal.timeout(req.timeoutMs ?? 15_000),
      });
      if (res.ok) {
        const json: any = await res.json();
        return { provider: 'ollama', model: json.model || 'laya:421m-typed-decisions-bf16', answers: json.answers ?? json, usage: json.usage };
      }
      errors.push(`ollama: HTTP ${res.status}`);
    } catch (e: any) {
      errors.push(`ollama: ${e?.message || e}`);
    }
  }

  const registry = ProviderRegistry.getInstance();
  const nvidia = registry.getProvider('nvidia') as NvidiaProvider | undefined;
  if (nvidia && process.env.NVIDIA_API_KEY) {
    try {
      const json = await nvidia.decide({ state: req.state, questions: req.questions, model: req.model, timeoutMs: req.timeoutMs });
      return { provider: 'nvidia', model: json.model || 'perplexity-ai/pplx-decider-v1.3', answers: json.answers ?? json, usage: json.usage };
    } catch (e: any) {
      errors.push(`nvidia: ${e?.message || e}`);
    }
  }

  const inpherio = registry.getProvider('inpherio') as InpherioProvider | undefined;
  if (inpherio && process.env.INPHERIO_API_KEY) {
    try {
      const json = await inpherio.decide({ state: req.state, questions: req.questions, model: req.model, timeoutMs: req.timeoutMs });
      return { provider: 'inpherio', model: json.model || 'd3:2b', answers: json.answers ?? json, usage: json.usage };
    } catch (e: any) {
      errors.push(`inpherio: ${e?.message || e}`);
    }
  }

  throw new Error(`All typed-decision providers failed (${errors.join('; ')})`);
}

export class DecisionRouterMiddleware implements Middleware {
  name = 'DecisionRouterMiddleware';

  async execute(context: PipelineContext, next: NextFunction): Promise<void> {
    const decisionReq = (context.request as any)?.decision as DecisionRequest | undefined;
    if (!decisionReq) {
      await next();
      return;
    }
    const result = await decideTyped(decisionReq);
    context.response = {
      id: `decision-${Date.now()}`,
      object: 'decision',
      created: Math.floor(Date.now() / 1000),
      model: result.model,
      choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(result) }, finish_reason: 'stop' }],
      _providerId: result.provider,
    };
  }
}
