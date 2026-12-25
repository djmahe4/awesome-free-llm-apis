import { describe, it, expect, vi } from 'vitest';
import {
  classifyWorkspaceRouting,
  DecisionRouterMiddleware,
} from '../src/pipeline/middlewares/DecisionRouterMiddleware.js';
import { WorkspaceContextMiddleware } from '../src/pipeline/middlewares/WorkspaceContextMiddleware.js';
import type { PipelineContext } from '../src/pipeline/middleware.js';

describe('classifyWorkspaceRouting', () => {
  it('returns agentic when explicitAgentic is true', () => {
    expect(classifyWorkspaceRouting('What is 2 + 2?', true)).toBe('agentic');
  });

  it('returns agentic for multi-step orchestration prompts', () => {
    expect(classifyWorkspaceRouting('Please decompose and orchestrate this migration end-to-end')).toBe('agentic');
  });

  it('returns workspace_context for repo/file/code prompts', () => {
    expect(classifyWorkspaceRouting('Fix the bug in src/pipeline/middleware.ts')).toBe('workspace_context');
    expect(classifyWorkspaceRouting('Explain how the test suite handles config files')).toBe('workspace_context');
  });

  it('returns direct for general one-off prompts', () => {
    expect(classifyWorkspaceRouting('What is the capital of France?')).toBe('direct');
    expect(classifyWorkspaceRouting('')).toBe('direct');
  });
});

describe('DecisionRouterMiddleware', () => {
  it('sets context.routingMode and invokes next when no decision payload is provided', async () => {
    const mw = new DecisionRouterMiddleware();
    const next = vi.fn(async () => {});
    const context = {
      request: {
        messages: [{ role: 'user', content: 'Hello, explain photosynthesis briefly.' }],
        agentic: false,
      },
    } as unknown as PipelineContext;

    await mw.execute(context, next);

    expect((context as any).routingMode).toBe('direct');
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('WorkspaceContextMiddleware', () => {
  it('skips workspace enrichment when routingMode is direct', async () => {
    const mw = new WorkspaceContextMiddleware();
    const next = vi.fn(async () => {});
    const context = {
      sessionId: 'test-direct-session',
      workspaceRoot: process.cwd(),
      routingMode: 'direct',
      request: {
        messages: [{ role: 'user', content: 'What is 2 + 2?' }],
        agentic: false,
      },
    } as unknown as PipelineContext;

    await mw.execute(context, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect((context as any).grepContext).toBeUndefined();
    expect((context as any).memoryContext).toBeUndefined();
  });
});
