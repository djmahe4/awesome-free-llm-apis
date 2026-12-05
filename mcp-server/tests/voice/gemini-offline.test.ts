import { describe, it, expect, vi } from 'vitest';
import { GeminiProvider } from '../../src/providers/gemini.js';

describe('offlineOnly flag', () => {
  it('strips google_search when offlineOnly=true', async () => {
    const p = new GeminiProvider();
    const spy = vi.spyOn(p as any, 'runPythonClient').mockResolvedValue({
      type: 'response', text: 'ok', usage: {}
    });
    await p.chat({
      messages: [{ role: 'user', content: 'hello' }],
      google_search: true,
      offlineOnly: true,
    });
    expect(spy.mock.calls[0][0].google_search).toBe(false);
  });

  it('preserves google_search when offlineOnly=false', async () => {
    const p = new GeminiProvider();
    const spy = vi.spyOn(p as any, 'runPythonClient').mockResolvedValue({
      type: 'response', text: 'ok', usage: {}
    });
    await p.chat({
      messages: [{ role: 'user', content: 'hello' }],
      google_search: true,
      offlineOnly: false,
    });
    expect(spy.mock.calls[0][0].google_search).toBe(true);
  });
});
