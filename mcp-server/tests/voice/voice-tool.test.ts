import { describe, it, expect, vi, afterEach } from 'vitest';
import { voiceTool } from '../../src/tools/voice-tool.js';
import { GeminiProvider } from '../../src/providers/gemini.js';

const turn = { question: 'q', userTranscript: 'more', modelTranscript: 'a', interrupted: false };
const mockVoice = () => vi.spyOn(GeminiProvider.prototype, 'voiceChat').mockResolvedValue(turn);

afterEach(() => vi.restoreAllMocks());

describe('voiceTool limits', () => {
  it('caps follow-up turns', async () => {
    const spy = mockVoice();
    await voiceTool.execute({ topic: 't', offlineOnly: true, followupTurns: 1000 });
    expect(spy).toHaveBeenCalledTimes(6);
  });
  it('does not replay a supplied audioFile', async () => {
    const spy = mockVoice();
    await voiceTool.execute({ topic: 't', offlineOnly: true, audioFile: 'a.wav', followupTurns: 3 });
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it.each([[-5, 0], [Number.NaN, 25], [500, 60]])('clamps listenSeconds %s to %s', async (given, want) => {
    const spy = mockVoice();
    await voiceTool.execute({ topic: 't', offlineOnly: true, audioFile: 'a.wav', listenSeconds: given });
    expect(spy.mock.calls[0][0].listenSeconds).toBe(want);
  });
});

describe('voiceTool', () => {
  it('has name voice_tool', () => {
    expect(voiceTool.name).toBe('voice_tool');
  });
  it('schema requires topic', () => {
    expect(voiceTool.inputSchema.properties).toHaveProperty('topic');
    expect(voiceTool.inputSchema.required).toContain('topic');
  });
  it('has offlineOnly in schema', () => {
    expect(voiceTool.inputSchema.properties).toHaveProperty('offlineOnly');
  });
  it('has audioFile in schema for WAV fallback', () => {
    expect(voiceTool.inputSchema.properties).toHaveProperty('audioFile');
  });
  it('has resumeHandle in schema for session continuation', () => {
    expect(voiceTool.inputSchema.properties).toHaveProperty('resumeHandle');
  });
  it('has isAudio in schema for JS mic capture', () => {
    expect(voiceTool.inputSchema.properties).toHaveProperty('isAudio');
  });
});
