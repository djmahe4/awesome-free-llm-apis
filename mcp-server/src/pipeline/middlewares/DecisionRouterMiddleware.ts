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

export type WorkspaceRoutingMode = 'direct' | 'workspace_context' | 'agentic';

const WORKSPACE_CONTEXT_REGEX = /\b(repo|repository|codebase|workspace|project|file|files|module|modules|function|class|test|tests|bug|error|stack|refactor|implement|edit|update|patch|commit|branch|diff|pr|pipeline|middleware|config|package\.json|tsconfig|readme|wiki|memory|src\/|tests\/)\b|\.(ts|js|tsx|jsx|py|go|rs|json|md|yaml|yml)\b/i;
const AGENTIC_INTENT_REGEX = /\b(multi[- ]step|decompose|orchestrate|plan and execute|end[- ]to[- ]end|audit the whole|across the repo|architect|migrate)\b/i;

/**
 * Classifies how much workspace context / orchestration a prompt needs.
 *   - `agentic`: explicit `agentic: true` or clearly multi-step orchestration prompt
 *   - `workspace_context`: references files, code, repo state, or project tasks
 *   - `direct`: general Q&A / one-off prompt that should skip dirTree/grep/wiki bloat
 */
export function classifyWorkspaceRouting(prompt: string, explicitAgentic = false): WorkspaceRoutingMode {
  if (explicitAgentic) return 'agentic';
  const text = (prompt || '').trim();
  if (!text) return 'direct';
  if (AGENTIC_INTENT_REGEX.test(text)) return 'agentic';
  if (WORKSPACE_CONTEXT_REGEX.test(text)) return 'workspace_context';
  return 'direct';
}

export class DecisionRouterMiddleware implements Middleware {
  name = 'DecisionRouterMiddleware';

  async execute(context: PipelineContext, next: NextFunction): Promise<void> {
    const decisionReq = (context.request as any)?.decision as DecisionRequest | undefined;
    if (!decisionReq) {
      const userMsg = context.request.messages?.find(m => m.role === 'user');
      const userText = typeof userMsg?.content === 'string'
        ? userMsg.content
        : (userMsg?.content ? JSON.stringify(userMsg.content) : '');
      (context as any).routingMode = classifyWorkspaceRouting(userText, context.request.agentic === true);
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
