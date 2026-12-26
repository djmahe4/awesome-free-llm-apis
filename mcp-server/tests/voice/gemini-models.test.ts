import { describe, it, expect } from 'vitest';
import { GeminiProvider } from '../../src/providers/gemini.js';

describe('GeminiProvider Live models', () => {
  const provider = new GeminiProvider();
  const modelIds = provider.models.map((m) => m.id);

  it.each([
    'gemini-live-2.5-flash-preview',
    'gemini-4-live',
    'gemini-3.8-live',
    'gemini-3.8-live-extended-thinking',
    'gemini-3.1-flash-live-preview',
  ])('includes %s in GeminiProvider.models', (modelId) => {
    expect(modelIds).toContain(modelId);
  });
});
