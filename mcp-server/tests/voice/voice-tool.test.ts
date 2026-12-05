import { describe, it, expect } from 'vitest';
import { voiceTool } from '../../src/tools/voice-tool.js';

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
