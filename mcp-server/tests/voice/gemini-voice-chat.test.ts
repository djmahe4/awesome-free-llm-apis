import { describe, it, expect, vi } from 'vitest';
import { GeminiProvider } from '../../src/providers/gemini.js';

describe('GeminiProvider.voiceChat', () => {
  it('method exists', () => {
    const p = new GeminiProvider();
    expect(typeof p.voiceChat).toBe('function');
  });

  it('passes extended timeout: listenSeconds*1000 + 20000', async () => {
    const p = new GeminiProvider();
    const spy = vi.spyOn(p as any, 'runPythonClient').mockResolvedValue({
      type: 'voice_result',
      question: 'test',
      user_transcript: 'hello',
      model_transcript: 'hi there',
      interrupted: false,
      resume_handle: null,
    });
    await p.voiceChat({ question: 'test', listenSeconds: 10 });
    const passedTimeout = spy.mock.calls[0][1] as number;
    expect(passedTimeout).toBe(10 * 1000 + 20000); // 30000
  });

  it('maps snake_case Python fields to camelCase result', async () => {
    const p = new GeminiProvider();
    vi.spyOn(p as any, 'runPythonClient').mockResolvedValue({
      type: 'voice_result',
      question: 'q',
      user_transcript: 'u',
      model_transcript: 'm',
      interrupted: false,
      resume_handle: 'handle-abc',
    });
    const result = await p.voiceChat({ question: 'q' });
    expect(result.userTranscript).toBe('u');
    expect(result.modelTranscript).toBe('m');
    expect(result.resumeHandle).toBe('handle-abc');
  });
});
