import type { IncomingMessage, Server as HttpServer } from 'http';
import type { Socket } from 'net';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import path from 'path';
import readline from 'readline';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket, type RawData } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type VoiceControlMessage =
  | { type: 'start'; model?: string; voice?: string; system_instruction?: string; resume_handle?: string }
  | { type: 'audio'; data: string; mimeType?: string }
  | { type: 'text'; text: string }
  | { type: 'stop' }
  | { type: 'ping' };

export type VoiceServerEvent =
  | { type: 'ready'; mode: 'gemini_live' | 'fallback' }
  | { type: 'transcript_partial'; role: 'user' | 'model'; text: string }
  | { type: 'transcript_final'; role: 'user' | 'model'; text: string; resume_handle?: string | null }
  | { type: 'audio_chunk'; data: string; mimeType: string }
  | { type: 'interrupted' }
  | { type: 'error'; message: string; fallback?: boolean }
  | { type: 'pong' };

export function parseVoiceControlMessage(raw: string | Buffer): VoiceControlMessage | null {
  try {
    const text = typeof raw === 'string' ? raw : raw.toString('utf8');
    const obj = JSON.parse(text);
    if (!obj || typeof obj !== 'object' || typeof obj.type !== 'string') return null;

    switch (obj.type) {
      case 'start':
        return {
          type: 'start',
          model: typeof obj.model === 'string' ? obj.model : undefined,
          voice: typeof obj.voice === 'string' ? obj.voice : undefined,
          system_instruction: typeof obj.system_instruction === 'string' ? obj.system_instruction : undefined,
          resume_handle: typeof obj.resume_handle === 'string' ? obj.resume_handle : undefined,
        };
      case 'audio':
        if (typeof obj.data !== 'string' || !obj.data.length) return null;
        return {
          type: 'audio',
          data: obj.data,
          mimeType: typeof obj.mimeType === 'string' ? obj.mimeType : 'audio/pcm;rate=16000',
        };
      case 'text':
        if (typeof obj.text !== 'string') return null;
        return { type: 'text', text: obj.text };
      case 'stop':
        return { type: 'stop' };
      case 'ping':
        return { type: 'ping' };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export interface LiveVoiceBridgeOptions {
  path?: string;
  pythonCmd?: string;
  clientScriptPath?: string;
  apiKey?: string;
}

function sendJson(ws: WebSocket, payload: VoiceServerEvent): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function safeKill(proc: ChildProcessWithoutNullStreams | null): void {
  if (proc && !proc.killed) {
    try {
      proc.stdin.end();
    } catch {
      // ignore
    }
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
}

export function attachLiveVoiceBridge(
  server: HttpServer,
  options: LiveVoiceBridgeOptions = {},
): WebSocketServer {
  const wsPath = options.path ?? '/ws/voice';
  const pythonCmd = options.pythonCmd ?? process.env.PYTHON_CMD ?? (process.platform === 'win32' ? 'python' : 'python3');
  const defaultScript = path.resolve(__dirname, '../providers/gemini_client.py');
  const clientScriptPath = options.clientScriptPath ?? defaultScript;

  const wss = new WebSocketServer({ noServer: true });

  const isAllowedOrigin = (req: IncomingMessage): boolean => {
    const origin = req.headers.origin;
    if (!origin) {
      const addr = req.socket?.remoteAddress || '';
      return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
    }
    try {
      const originUrl = new URL(origin);
      const reqHost = (req.headers.host || '').split(':')[0].toLowerCase();
      const originHost = originUrl.hostname.toLowerCase();
      if (originHost === reqHost) return true;
      return originHost === 'localhost' || originHost === '127.0.0.1' || originHost === '::1';
    } catch {
      return false;
    }
  };

  const handleUpgrade = (req: IncomingMessage, socket: Socket, head: Buffer) => {
    try {
      const host = req.headers.host || 'localhost';
      const url = new URL(req.url || '/', `http://${host}`);
      if (url.pathname !== wsPath) return;

      if (!isAllowedOrigin(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } catch {
      socket.destroy();
    }
  };

  server.on('upgrade', handleUpgrade);

  wss.on('connection', (ws: WebSocket) => {
    const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
    let proc: ChildProcessWithoutNullStreams | null = null;
    let rl: readline.Interface | null = null;

    const cleanup = () => {
      if (rl) {
        rl.close();
        rl = null;
      }
      safeKill(proc);
      proc = null;
    };

    const startPythonBridge = (startMsg: Extract<VoiceControlMessage, { type: 'start' }>) => {
      if (!apiKey) {
        sendJson(ws, {
          type: 'error',
          message: 'GEMINI_API_KEY is not configured; live voice unavailable (fallback mode).',
          fallback: true,
        });
        sendJson(ws, { type: 'ready', mode: 'fallback' });
        return;
      }

      if (proc) return;

      proc = spawn(pythonCmd, [clientScriptPath], {
        env: { ...process.env, GEMINI_API_KEY: apiKey },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const initPayload = {
        mode: 'live_voice',
        duplex: true,
        model: startMsg.model ?? 'gemini-3.8-live',
        voice: startMsg.voice ?? 'Kore',
        system_instruction: startMsg.system_instruction ?? '',
        resume_handle: startMsg.resume_handle,
      };
      proc.stdin.write(`${JSON.stringify(initPayload)}\n`);
      sendJson(ws, { type: 'ready', mode: 'gemini_live' });

      rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const msg = JSON.parse(trimmed);
          if (
            msg.type === 'transcript_partial' ||
            msg.type === 'transcript_final' ||
            msg.type === 'audio_chunk' ||
            msg.type === 'interrupted' ||
            msg.type === 'error'
          ) {
            sendJson(ws, msg);
          } else if (msg.type === 'voice_result') {
            if (msg.user_transcript) {
              sendJson(ws, {
                type: 'transcript_final',
                role: 'user',
                text: msg.user_transcript,
                resume_handle: msg.resume_handle ?? null,
              });
            }
            if (msg.model_transcript) {
              sendJson(ws, {
                type: 'transcript_final',
                role: 'model',
                text: msg.model_transcript,
                resume_handle: msg.resume_handle ?? null,
              });
            }
            if (msg.interrupted) {
              sendJson(ws, { type: 'interrupted' });
            }
          }
        } catch {
          // ignore non-JSON stdout lines
        }
      });

      proc.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8').trim();
        if (!text) return;
        try {
          const parsed = JSON.parse(text);
          if (parsed?.type === 'error' && typeof parsed.message === 'string') {
            sendJson(ws, { type: 'error', message: parsed.message });
          }
        } catch {
          sendJson(ws, { type: 'error', message: text });
        }
      });

      proc.on('close', (code) => {
        proc = null;
        if (rl) {
          rl.close();
          rl = null;
        }
        if (ws.readyState === WebSocket.OPEN) {
          sendJson(ws, {
            type: 'error',
            message: `Live voice session closed (exit code ${code ?? 'unknown'}).`,
            fallback: true,
          });
        }
      });
    };

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        if (proc && !proc.killed) {
          proc.stdin.write(
            `${JSON.stringify({ type: 'audio', data: buf.toString('base64'), mimeType: 'audio/pcm;rate=16000' })}\n`,
          );
        }
        return;
      }

      const msg = parseVoiceControlMessage(data.toString('utf8'));
      if (!msg) {
        sendJson(ws, { type: 'error', message: 'Invalid voice control message' });
        return;
      }

      switch (msg.type) {
        case 'ping':
          sendJson(ws, { type: 'pong' });
          break;
        case 'start':
          startPythonBridge(msg);
          break;
        case 'audio':
          if (!apiKey) {
            sendJson(ws, {
              type: 'error',
              message: 'GEMINI_API_KEY is not configured; cannot forward audio.',
              fallback: true,
            });
            return;
          }
          if (proc && !proc.killed) {
            proc.stdin.write(`${JSON.stringify(msg)}\n`);
          }
          break;
        case 'text':
          if (proc && !proc.killed) {
            proc.stdin.write(`${JSON.stringify(msg)}\n`);
          }
          break;
        case 'stop':
          if (proc && !proc.killed) {
            proc.stdin.write(`${JSON.stringify({ type: 'stop' })}\n`);
          }
          cleanup();
          break;
      }
    });

    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  wss.on('close', () => {
    server.off('upgrade', handleUpgrade);
  });

  return wss;
}
