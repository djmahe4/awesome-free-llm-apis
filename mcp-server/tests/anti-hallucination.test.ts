import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getTokenStats } from '../src/tools/get-token-stats.js';
import { validateProvider } from '../src/tools/validate-provider.js';
import { calculateQuantumMetrics } from '../src/tools/quantum-tool.js';
import { ConceptAnimator } from '../src/reverse/concept-animator.js';
import { generateStoryScript } from '../src/tools/media/story-router.js';
import { manageMemory } from '../src/tools/manage-memory.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import { persistence } from '../src/utils/PersistenceManager.js';
import { getSharedRouter } from '../src/pipeline/instances.js';

describe('anti-hallucination contracts', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('getTokenStats returns null instead of "?" or global daily fallback', async () => {
    vi.spyOn(getSharedRouter(), 'getTokenState').mockReturnValue({});
    vi.spyOn(persistence, 'load').mockResolvedValue({
      dailyTotalRequests: 999,
      dailyTotalTokens: 88888,
      providers: {},
    } as any);
    vi.spyOn(ProviderRegistry.getInstance(), 'getAllProviders').mockReturnValue([
      {
        id: 'mock-prov',
        name: 'Mock Provider',
        isAvailable: () => true,
        rateLimits: { rpm: 10 },
      } as any,
    ]);

    const res = await getTokenStats();
    expect(res.success).toBe(true);
    expect(res.stats[0].usage.requests).toBeNull();
    expect(res.stats[0].usage.tokens).toBeNull();
    expect(res.stats[0].usage.dailyTotalRequests).toBeNull();
    expect(res.stats[0].usage.dailyTotalTokens).toBeNull();
  });

  it('validateProvider omits err.stack on live health check failure', async () => {
    vi.spyOn(ProviderRegistry.getInstance(), 'getProvider').mockReturnValue({
      id: 'fail-prov',
      name: 'Fail Provider',
      isAvailable: () => true,
      models: [{ id: 'fail-model' }],
      chat: async () => {
        throw new Error('boom');
      },
    } as any);

    const res = await validateProvider('fail-prov');
    expect(res.success).toBe(false);
    expect(res.message).toContain('boom');
    expect((res as any).error).toBeUndefined();
  });

  it('calculateQuantumMetrics does not fabricate 100 or 0.5 when stats are missing', () => {
    const telemetry = calculateQuantumMetrics(
      {
        sessionId: 's1',
        step: 1,
        maxStep: 4,
        branches: [{ id: 'q0', persona: 'A', stance: 'neutral', confidence: 0.5, evidence: [] }],
        gates: [],
        isPaused: false,
        isComplete: false,
        llmResponses: [],
        circuitModifications: [],
        mermaid: '',
      },
      10,
      {
        rawTokensEstimate: 0,
        compressedTokensEstimate: 0,
        symbolDensity: 0,
        compressedText: '',
        compressionRatio: 1,
      } as any
    );
    expect(telemetry.tokenEfficiencyMatrix?.rawPromptTokens).toBe(0);
    expect(telemetry.tokenEfficiencyMatrix?.symbolDensity).toBe(0);
  });

  it('ConceptAnimator labels search snippets as Unverified Search Snippets and marks fallback: true', async () => {
    const animator = ConceptAnimator.getInstance();
    const html = animator.buildStandaloneHtml({
      concept: 'Test',
      style: 'cyber',
      facts: [{ title: 'Example', url: 'https://example.com', snippet: 's', provider: 'mock' }],
      reactThreeCode: '',
    });
    expect(html).toContain('Unverified Search Snippets');
    expect(html).not.toContain('Verified Sources');

    const artifact = await animator.generateAnimation('Test', { offlineOnly: true });
    expect(artifact.fallback).toBe(true);
  });

  it('generateStoryScript throws instead of returning a canned stub when providers are unavailable', async () => {
    vi.spyOn(ProviderRegistry.getInstance(), 'getProvider').mockReturnValue(undefined);
    await expect(
      generateStoryScript({ premise: 'A quiet night' })
    ).rejects.toThrow(/No story generation provider available/i);
  });

  it('manageMemory returns success: false for missing taskId/sessionRefId/nodeId', async () => {
    const taskRes = await manageMemory({ action: 'eisenhower_complete', taskId: 'missing-task-id-xyz' });
    expect(taskRes.success).toBe(false);

    const pomoRes = await manageMemory({ action: 'pomodoro_stop', sessionRefId: 'missing-pomo-id-xyz' });
    expect(pomoRes.success).toBe(false);

    const nodeRes = await manageMemory({ action: 'node_review', nodeId: 'missing-node-id-xyz' });
    expect(nodeRes.success).toBe(false);
  });
});
