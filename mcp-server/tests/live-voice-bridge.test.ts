import http from 'http';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  attachLiveVoiceBridge,
  parseVoiceControlMessage,
} from '../src/voice/live-voice-bridge.js';

describe('live-voice-bridge', () => {
  let server: http.Server | null = null;
  let wss: ReturnType<typeof attachLiveVoiceBridge> | null = null;

  afterEach(async () => {
    if (wss) {
      await new Promise<void>((resolve) => wss!.close(() => resolve()));
      wss = null;
    }
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  describe('parseVoiceControlMessage', () => {
    it('parses valid start/audio/text/stop/ping messages', () => {
      expect(parseVoiceControlMessage(JSON.stringify({ type: 'ping' }))).toEqual({ type: 'ping' });
      expect(parseVoiceControlMessage(JSON.stringify({ type: 'stop' }))).toEqual({ type: 'stop' });
      expect(
        parseVoiceControlMessage(JSON.stringify({ type: 'start', voice: 'Kore', model: 'm1' })),
      ).toEqual({
        type: 'start',
        voice: 'Kore',
        model: 'm1',
        system_instruction: undefined,
        resume_handle: undefined,
      });
      expect(
        parseVoiceControlMessage(JSON.stringify({ type: 'audio', data: 'AAAA' })),
      ).toEqual({
        type: 'audio',
        data: 'AAAA',
        mimeType: 'audio/pcm;rate=16000',
      });
      expect(
        parseVoiceControlMessage(JSON.stringify({ type: 'text', text: 'hello' })),
      ).toEqual({
        type: 'text',
        text: 'hello',
      });
    });

    it('rejects malformed or unknown messages', () => {
      expect(parseVoiceControlMessage('not-json')).toBeNull();
      expect(parseVoiceControlMessage('{}')).toBeNull();
      expect(parseVoiceControlMessage(JSON.stringify({ type: 'unknown' }))).toBeNull();
      expect(parseVoiceControlMessage(JSON.stringify({ type: 'audio', data: '' }))).toBeNull();
      expect(parseVoiceControlMessage(JSON.stringify({ type: 'text' }))).toBeNull();
    });
  });

  it('responds to ping and gracefully falls back when GEMINI_API_KEY is missing', async () => {
    server = http.createServer();
    wss = attachLiveVoiceBridge(server, { apiKey: '' });

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected TCP address');

    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/voice`);
    const messages: any[] = [];

    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'ping' }));
        ws.send(JSON.stringify({ type: 'start' }));
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString('utf8'));
        messages.push(msg);
        if (messages.length >= 3) resolve();
      });
      ws.on('error', reject);
    });

    ws.close();

    expect(messages[0]).toEqual({ type: 'pong' });
    expect(messages[1]).toMatchObject({ type: 'error', fallback: true });
    expect(messages[2]).toEqual({ type: 'ready', mode: 'fallback' });
  });
});
