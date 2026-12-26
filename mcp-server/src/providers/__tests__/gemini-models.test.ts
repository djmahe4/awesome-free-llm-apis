import { describe, it, expect } from 'vitest';
import { GeminiProvider } from '../gemini.js';

describe('GeminiProvider.models', () => {
  it('includes the Live model', () => {
    const p = new GeminiProvider();
    const ids = p.models.map(m => m.id);
    expect(ids).toContain('gemini-live-2.5-flash-preview');
  });
});
