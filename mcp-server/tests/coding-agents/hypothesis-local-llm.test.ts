import { describe, it, expect, vi, beforeEach } from 'vitest';

const listLocalModelsMock = vi.fn<() => Promise<string[]>>();
const chatLocalMock = vi.fn();
const codeEditCandidatesMock = vi.fn<(avail: string[], pinned?: string) => string[]>();
const useFreeLLMMock = vi.fn();

vi.mock('../../src/providers/ollama-local.js', () => ({
  listLocalModels: listLocalModelsMock,
  chatLocal: chatLocalMock,
}));

vi.mock('../../src/tools/local-llm-patch.js', () => ({
  codeEditCandidates: codeEditCandidatesMock,
}));

vi.mock('../../src/tools/use-free-llm.js', () => ({
  useFreeLLM: useFreeLLMMock,
}));

import {
  summarizeWorkspaceFiles,
  localFirstLlm,
  modelProposer,
  modelReviser,
} from '../../src/tools/coding-agents/hypothesis-model.js';

describe('summarizeWorkspaceFiles', () => {
  it('returns placeholder for empty list', () => {
    expect(summarizeWorkspaceFiles([])).toBe('(none listed)');
  });

  it('returns all files verbatim when <= maxEntries', () => {
    const files = ['src/a.ts', 'src/b.ts', 'README.md'];
    expect(summarizeWorkspaceFiles(files, 80)).toBe('src/a.ts\nsrc/b.ts\nREADME.md');
  });

  it('buckets by top-2 directory segments when > maxEntries', () => {
    const files = [
      ...Array.from({ length: 50 }, (_, i) => `mcp-server/src/file${i}.ts`),
      ...Array.from({ length: 40 }, (_, i) => `mcp-server/tests/test${i}.ts`),
      'package.json',
    ];
    const summary = summarizeWorkspaceFiles(files, 80);
    expect(summary).toContain('Total files: 91');
    expect(summary).toContain('mcp-server/src (50 files):');
    expect(summary).toContain('mcp-server/tests (40 files):');
    expect(summary).toContain('(root) (1 files): package.json');
  });
});

describe('localFirstLlm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses local chatLocal first and does not call useFreeLLM when local succeeds', async () => {
    listLocalModelsMock.mockResolvedValue(['qwen2.5-coder:7b']);
    codeEditCandidatesMock.mockReturnValue(['qwen2.5-coder:7b']);
    chatLocalMock.mockResolvedValue({ content: '[{"claim":"ok","probe":"file:a.ts"}]' });

    const llm = localFirstLlm({ workspaceRoot: '/repo', sessionId: 's1', model: 'qwen2.5-coder:7b' });
    const res = await llm({ messages: [{ role: 'user', content: 'hi' }] });

    expect(codeEditCandidatesMock).toHaveBeenCalledWith(['qwen2.5-coder:7b'], 'qwen2.5-coder:7b');
    expect(chatLocalMock).toHaveBeenCalledTimes(1);
    expect(useFreeLLMMock).not.toHaveBeenCalled();
    expect(res).toEqual({ content: '[{"claim":"ok","probe":"file:a.ts"}]' });
  });

  it('does not fall back to useFreeLLM when allowCloudFallback is false/omitted', async () => {
    listLocalModelsMock.mockResolvedValue([]);
    codeEditCandidatesMock.mockReturnValue([]);

    const llm = localFirstLlm({ workspaceRoot: '/repo', sessionId: 's1' });
    const res = await llm({ messages: [{ role: 'user', content: 'hi' }] });

    expect(useFreeLLMMock).not.toHaveBeenCalled();
    expect(res).toBeNull();
  });

  it('falls back to useFreeLLM when allowCloudFallback is true and local has no candidates', async () => {
    listLocalModelsMock.mockResolvedValue([]);
    codeEditCandidatesMock.mockReturnValue([]);
    useFreeLLMMock.mockResolvedValue({ content: 'cloud-ok' });

    const llm = localFirstLlm({ allowCloudFallback: true, workspaceRoot: '/repo', sessionId: 's1' });
    const res = await llm({ messages: [{ role: 'user', content: 'hi' }] });

    expect(useFreeLLMMock).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ content: 'cloud-ok' });
  });
});

describe('modelProposer & modelReviser backward compatibility', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('supports custom llm function as 3rd arg', async () => {
    const customLlm = vi.fn().mockResolvedValue({ content: '[{"claim":"exists","probe":"file:src/a.ts"}]' });
    const propose = modelProposer('/repo', 's1', customLlm);
    const out = await propose({ goal: 'edit src/a.ts', files: ['src/a.ts'], derived: [] });
    expect(out).toEqual([{ claim: 'exists', probe: 'file:src/a.ts' }]);
    expect(customLlm).toHaveBeenCalledTimes(1);
  });

  it('supports options object as 3rd arg for modelReviser', async () => {
    listLocalModelsMock.mockResolvedValue(['qwen2.5-coder:7b']);
    codeEditCandidatesMock.mockReturnValue(['qwen2.5-coder:7b']);
    chatLocalMock.mockResolvedValue({ content: 'Edit src/b.ts instead' });

    const revise = modelReviser('/repo', 's1', { allowCloudFallback: false, model: 'qwen2.5-coder:7b' });
    const out = await revise({
      goal: 'Edit src/a.ts',
      refuted: [{ claim: 'a.ts exists', probe: 'file:src/a.ts', verdict: 'refuted', evidence: 'missing' }],
      similar: {},
    });
    expect(out).toBe('Edit src/b.ts instead');
    expect(useFreeLLMMock).not.toHaveBeenCalled();
  });
});
