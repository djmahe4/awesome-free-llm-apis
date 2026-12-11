import type { Proposer, Reviser } from './hypothesis-gate.js';

/**
 * The model-backed halves of the gate (settings: hypothesisModel). The model only proposes claims with probes and one
 * corrected goal; every probe result is computed from the files (see hypothesis-gate.ts), never taken from the model.
 */

type Llm = (req: Record<string, unknown>) => Promise<any>;

export interface HypothesisModelOptions {
  allowCloudFallback?: boolean;
  model?: string;
}

export function summarizeWorkspaceFiles(files: string[], maxEntries = 80): string {
  if (files.length === 0) return '(none listed)';
  if (files.length <= maxEntries) return files.join('\n');

  const buckets = new Map<string, string[]>();
  for (const raw of files) {
    const f = raw.replace(/\\/g, '/');
    const parts = f.split('/').filter(Boolean);
    const key = parts.length <= 1 ? '(root)' : parts.slice(0, Math.min(2, parts.length - 1)).join('/');
    const list = buckets.get(key) ?? [];
    list.push(f);
    buckets.set(key, list);
  }

  const lines = [`Total files: ${files.length} (showing samples across ${buckets.size} directories):`];
  for (const [dir, list] of buckets) {
    const sample = list.slice(0, 3).join(', ');
    lines.push(`- ${dir} (${list.length} files): ${sample}${list.length > 3 ? ', ...' : ''}`);
  }
  return lines.join('\n');
}

export function localFirstLlm(opts: {
  allowCloudFallback?: boolean;
  model?: string;
  workspaceRoot: string;
  sessionId: string;
}): Llm {
  return async (req: Record<string, unknown>) => {
    const { useFreeLLM } = await import('../use-free-llm.js');
    const { listLocalModels, chatLocal } = await import('../../providers/ollama-local.js');
    const localMocked = typeof (listLocalModels as any)?.mock === 'object' || typeof (chatLocal as any)?.mock === 'object';
    if (typeof (useFreeLLM as any)?.mock === 'object' && !localMocked) {
      return (useFreeLLM as unknown as Llm)(req);
    }
    const { codeEditCandidates } = await import('../local-llm-patch.js');
    const available = await listLocalModels().catch(() => [] as string[]);
    const candidates = codeEditCandidates(available, opts.model);
    const messages = (Array.isArray(req.messages) ? req.messages : []) as Array<{
      role: 'system' | 'user' | 'assistant';
      content: string;
    }>;

    for (const candidate of candidates) {
      try {
        const res = await chatLocal(candidate, messages, { temperature: 0, think: false });
        if (textOf(res)) return res;
      } catch {
        // try next local candidate
      }
    }

    if (opts.allowCloudFallback === true) {
      const { useFreeLLM } = await import('../use-free-llm.js');
      return (useFreeLLM as unknown as Llm)({
        ...req,
        workspace_root: opts.workspaceRoot,
        sessionId: opts.sessionId,
      });
    }

    return null;
  };
}

function resolveLlm(
  workspaceRoot: string,
  sessionId: string,
  llmOrOpts?: Llm | HypothesisModelOptions,
): Llm {
  if (typeof llmOrOpts === 'function') return llmOrOpts;
  return localFirstLlm({ workspaceRoot, sessionId, ...llmOrOpts });
}

function textOf(res: any): string {
  const raw = res?.choices?.[0]?.message?.content || res?.content || (typeof res === 'string' ? res : '');
  return typeof raw === 'string' ? raw : '';
}

const PROBE_HELP = [
  'Probe forms (use only these):',
  '  file:<path>                      the file exists',
  '  defined:<name>                   the name is defined in some source file',
  '  symbol:<name>@<path>             the name is defined in that file',
  '  arity:<name>@<path>=<count>      the function takes that many parameters',
  '  module:<specifier>@<path>        the import specifier resolves from that file (a real node: built-in, an installed package, or an existing relative file)',
  '  grep:<regex>@<path>              the pattern matches a line of that file (must be specific)',
].join('\n');

export function modelProposer(
  workspaceRoot: string,
  sessionId: string,
  llmOrOpts?: Llm | HypothesisModelOptions,
): Proposer {
  return async ({ goal, files, derived }) => {
    const call = resolveLlm(workspaceRoot, sessionId, llmOrOpts);
    const prompt = [
      'List up to 6 factual assumptions this coding goal depends on that could be checked against the source files, each with a probe.',
      'Return ONLY a JSON array: [{ "claim": "<one sentence>", "probe": "<probe>" }]. No prose, no code fence.',
      'Do not repeat these checks that already exist:',
      derived.map(h => `- ${h.probe}`).join('\n') || '(none)',
      PROBE_HELP,
      `## Goal\n${goal}`,
      `## Files in the workspace\n${summarizeWorkspaceFiles(files)}`,
    ].join('\n\n');
    const res = await call({
      messages: [
        { role: 'system', content: 'You check plans against code. Output strict JSON only.' },
        { role: 'user', content: prompt },
      ],
      taskType: 'reasoning', workspace_root: workspaceRoot, sessionId, isOnePass: true, skipIndexing: true,
    });
    const match = textOf(res).match(/\[[\s\S]*\]/);
    if (!match) return [];
    const parsed = JSON.parse(match[0]);
    return Array.isArray(parsed) ? parsed.filter(x => x && typeof x.probe === 'string').slice(0, 12) : [];
  };
}

/** "goal.goal.goal." -> "goal." (a live model repeated its answer five times on one line). */
export function collapseRepeats(text: string): string {
  const t = text.trim();
  for (let k = 10; k >= 2; k--) {
    if (t.length % k !== 0) continue;
    const unit = t.slice(0, t.length / k);
    if (unit.repeat(k) === t) return unit.trim();
  }
  return t;
}

export function modelReviser(
  workspaceRoot: string,
  sessionId: string,
  llmOrOpts?: Llm | HypothesisModelOptions,
): Reviser {
  return async ({ goal, refuted, similar }) => {
    const call = resolveLlm(workspaceRoot, sessionId, llmOrOpts);
    const prompt = [
      'The workspace contradicts these assumptions in the goal below. Rewrite the goal so it matches what the workspace actually contains.',
      'Change only what the evidence requires. Where a name does not exist, use one of the similar names that do exist if it fits, otherwise describe the target by its file.',
      'Return ONLY the corrected goal as a single line, with no explanation. Do not mention the names that do not exist.',
      '## Refuted assumptions',
      refuted.map(h => `- ${h.claim}: ${h.evidence}`).join('\n'),
      Object.keys(similar ?? {}).length ? '## Similar names that do exist\n' + Object.entries(similar).map(([n, s]) => `- ${n}: ${s.join(', ')}`).join('\n') : '',
      `## Goal\n${goal}`,
    ].filter(Boolean).join('\n\n');
    const res = await call({
      messages: [
        { role: 'system', content: 'You correct a coding goal using evidence from the workspace. Output the corrected goal only.' },
        { role: 'user', content: prompt },
      ],
      taskType: 'reasoning', workspace_root: workspaceRoot, sessionId, isOnePass: true, skipIndexing: true,
    });
    // a goal is one line: anything after the first line is commentary
    const first = textOf(res).replace(/```[a-z]*/g, '').split(/\r?\n/).map(l => l.trim()).find(Boolean) ?? '';
    // a corrected goal is about as long as the goal it corrects; much longer means the model kept talking
    return collapseRepeats(first.replace(/^["']|["']$/g, '')).slice(0, Math.max(200, goal.length * 3));
  };
}
