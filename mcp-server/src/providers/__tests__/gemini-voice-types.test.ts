import { describe, it, expect } from 'vitest';
import type { VoiceChatRequest, VoiceChatResult } from '../types.js';

describe('VoiceChatRequest', () => {
  it('accepts minimal valid request', () => {
    const req: VoiceChatRequest = { question: 'What is RAG?' };
    expect(req.question).toBe('What is RAG?');
  });
  it('defaults are optional', () => {
    const req: VoiceChatRequest = {
      question: 'test',
      listenSeconds: 25,
      voice: 'en-default',
      model: 'gemini-live-2.5-flash-preview',
    };
    expect(req.listenSeconds).toBe(25);
  });
});

describe('VoiceChatResult', () => {
  it('has required fields', () => {
    const r: VoiceChatResult = {
      question: 'x',
      userTranscript: 'y',
      modelTranscript: 'z',
      interrupted: false,
    };
    expect(r.modelTranscript).toBe('z');
  });
});
