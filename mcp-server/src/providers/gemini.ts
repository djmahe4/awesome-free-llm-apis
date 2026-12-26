import { spawn } from 'child_process';
import { existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { BaseProvider } from './base.js';
import type { ChatRequest, ChatResponse, ProviderModel, RateLimits, VoiceChatRequest, VoiceChatResult } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class GeminiProvider extends BaseProvider {
  name = 'Google Gemini';
  id = 'gemini';
  baseURL = 'https://generativelanguage.googleapis.com/v1beta/openai/';
  envVar = 'GEMINI_API_KEY';
  rateLimits: RateLimits = { rpm: 15, rpd: 1500 };
  models: ProviderModel[] = [
    { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite' },
    { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite Preview' },
    { id: 'gemma-4-31b-it', name: 'Gemma 4 31B' },
    { id: 'gemma-4-26b-a4b-it', name: 'Gemma 4 26B' },
    { id: 'gemini-live-2.5-flash-preview', name: 'Gemini Live 2.5 Flash Preview' },
    { id: 'gemini-4-live', name: 'Gemini 4 Live' },
    { id: 'gemini-3.8-live', name: 'Gemini 3.8 Live' },
    { id: 'gemini-3.8-live-extended-thinking', name: 'Gemini 3.8 Live Extended Thinking' },
    { id: 'gemini-3.1-flash-live-preview', name: 'Gemini 3.1 Flash Live Preview' },
  ];

  private cachedPythonPath?: string;

  /** Attempt to locate the venv Python interpreter relative to the project root */
  private resolvePythonPath(): string {
    if (this.cachedPythonPath) return this.cachedPythonPath;

    if (process.env.PYTHON_EXECUTABLE) {
      this.cachedPythonPath = process.env.PYTHON_EXECUTABLE;
      return this.cachedPythonPath;
    }

    const projectRoot = path.resolve(__dirname, '../../');
    const isWin = process.platform === 'win32';

    // Windows: .venv\Scripts\python.exe, venv\Scripts\python.exe
    // Unix: .venv/bin/python3, venv/bin/python3
    const possibleVenvs = [
      isWin ? path.join(projectRoot, '.venv', 'Scripts', 'python.exe') : path.join(projectRoot, '.venv', 'bin', 'python3'),
      isWin ? path.join(projectRoot, 'venv', 'Scripts', 'python.exe') : path.join(projectRoot, 'venv', 'bin', 'python3')
    ];

    for (const venvPython of possibleVenvs) {
      if (existsSync(venvPython)) {
        this.cachedPythonPath = venvPython;
        return venvPython;
      }
    }

    // Fallback to system python
    this.cachedPythonPath = isWin ? 'python' : 'python3';
    return this.cachedPythonPath;
  }

  private async runPythonClient(request: any, timeoutMs: number = 30000, signal?: AbortSignal): Promise<any> {
    const pythonPath = this.resolvePythonPath();
    const scriptPath = path.join(__dirname, 'gemini_client.py');
    if (process.env.DEBUG) {
      console.error(`[Gemini] Spawning Python: ${pythonPath} with script: ${scriptPath}`);
    }

    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        return reject(new Error('Operation aborted'));
      }

      const py = spawn(pythonPath, [scriptPath], {
        env: { ...process.env }
      });

      const onAbort = () => {
        py.kill();
        reject(new Error('Operation aborted'));
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        py.kill();
        reject(new Error(`Gemini client execution timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const input = JSON.stringify({
        ...request,
      });

      let stdout = '';
      let stderr = '';

      py.stdin.write(input);
      py.stdin.end();

      py.stdout.on('data', (data) => {
        stdout += data.toString();
      });

      py.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      py.on('close', (code) => {
        clearTimeout(timer);
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        if (code !== 0) {
          try {
            const err = JSON.parse(stderr);
            reject(new Error(err.message || stderr));
          } catch {
            reject(new Error(stderr || `Python exit code ${code}`));
          }
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error('Failed to parse Python output'));
        }
      });
    });
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    this.checkRateLimit();

    const googleSearch = request.offlineOnly ? false : request.google_search;

    let actualModel = request.model || 'gemini-3.1-flash-lite';

    // If google_search is enabled, force usage of a Flash model (efficiency & cost)
    if (googleSearch) {
      actualModel = 'gemini-3.1-flash-lite';
    }

    const timeoutMs = request.timeoutMs || this.defaultTimeout;

    // Gemini SDK only supports 'user' and 'model' roles (no 'system').
    // Merge system messages into the content of the first user message as a prefix,
    // then filter out any message with non-string, non-array content (guards against
    // corrupted session history entries like "System.Collections.Hashtable").
    const systemParts: string[] = [];
    const filteredMessages: any[] = [];
    for (const m of request.messages ?? []) {
      if (m.role === 'system') {
        if (typeof m.content === 'string' && m.content.trim()) {
          systemParts.push(m.content.trim());
        }
      } else {
        const c = m.content;
        if (typeof c !== 'string' && !Array.isArray(c)) continue; // skip corrupted
        filteredMessages.push(m);
      }
    }
    // Prepend system context to the first user message
    if (systemParts.length > 0 && filteredMessages.length > 0 && typeof filteredMessages[0].content === 'string') {
      filteredMessages[0] = {
        ...filteredMessages[0],
        content: `${systemParts.join('\n\n')}\n\n${filteredMessages[0].content}`,
      };
    }
    let normalizedMessages: any[];
    if (filteredMessages.length > 0) {
      normalizedMessages = filteredMessages.map(m => ({
        ...m,
        role: m.role === 'assistant' ? 'model' : (m.role === 'system' ? 'user' : m.role)
      }));
    } else if (systemParts.length > 0) {
      normalizedMessages = [{ role: 'user', content: systemParts.join('\n\n') }];
    } else {
      normalizedMessages = [{ role: 'user', content: 'Hello' }];
    }

    let result;
    try {
      result = await this.runPythonClient({
        model: actualModel,
        messages: normalizedMessages,
        stream: false,
        temperature: request.temperature,
        response_format: request.response_format,
        google_search: googleSearch,
      }, timeoutMs, request.signal || request.abortSignal);
    } catch (err: any) {
      const error = new Error(`Gemini Error: ${err.message}`);
      const msg = err.message.toLowerCase();
      if (msg.includes('429') || msg.includes('quota') || msg.includes('exhausted')) {
        (error as any).status = 429;
      } else {
        (error as any).status = 500;
      }
      throw error;
    }

    if (result.type === 'error') {
      const error = new Error(result.message);
      const msg = result.message.toLowerCase();
      if (msg.includes('429') || msg.includes('quota') || msg.includes('exhausted')) {
        (error as any).status = 429;
      } else {
        (error as any).status = 500;
      }
      throw error;
    }

    // Success
    this.recordRequest();
    this.consecutiveFailures = 0;
    this.cooldownUntil = 0;

    return {
      id: `gemini-${Date.now()}`,
      choices: [
        {
          message: {
            role: 'assistant',
            content: result.text,
          },
          finish_reason: 'stop',
          index: 0,
        },
      ],
      usage: result.usage,
      model: actualModel,
      object: 'chat.completion',
      created: Date.now(),
    };
  }

  async voiceChat(request: VoiceChatRequest): Promise<VoiceChatResult> {
    this.checkRateLimit();

    const listenSeconds = request.listenSeconds ?? 25;
    const timeoutMs = listenSeconds * 1000 + 20000;

    const raw = await this.runPythonClient(
      {
        mode: 'live_voice',
        model: request.model || 'gemini-3.8-live',
        system_instruction: request.systemInstruction ?? '',
        question: request.question,
        listen_seconds: listenSeconds,
        voice: request.voice ?? 'Kore',
        resume_handle: request.resumeHandle,
        audio_file: request.audioFile,
      },
      timeoutMs,
      request.signal,
    );

    if (raw.type === 'error') {
      throw new Error(`Gemini Voice Error: ${raw.message}`);
    }

    this.recordRequest();
    this.consecutiveFailures = 0;
    this.cooldownUntil = 0;

    return {
      question: raw.question,
      userTranscript: raw.user_transcript,
      modelTranscript: raw.model_transcript,
      interrupted: raw.interrupted,
      resumeHandle: raw.resume_handle ?? undefined,
    };
  }

  async *chatStream(request: ChatRequest): AsyncIterable<string> {
    this.checkRateLimit();

    const pythonPath = this.resolvePythonPath();
    const scriptPath = path.join(__dirname, 'gemini_client.py');

    let actualModel = request.model || 'gemini-3.1-flash-lite';
    const googleSearch = request.offlineOnly ? false : request.google_search;
    if (googleSearch) {
      actualModel = 'gemini-3.1-flash-lite';
    }

    const sig = request.signal || request.abortSignal;
    if (sig?.aborted) {
      throw new Error('Operation aborted');
    }

    const py = spawn(pythonPath, [scriptPath], {
      env: { ...process.env }
    });

    const onAbort = () => {
      py.kill();
    };
    if (sig) {
      sig.addEventListener('abort', onAbort, { once: true });
    }
    const input = JSON.stringify({
      model: actualModel,
      messages: request.messages,
      stream: true,
      temperature: request.temperature,
      response_format: request.response_format,
      google_search: googleSearch,
    });

    py.stdin.write(input);
    py.stdin.end();

    let buffer = '';
    let stderrStr = '';
    py.stderr.on('data', (d) => { stderrStr += d.toString(); });

    let hasError = false;

    try {
      for await (const data of py.stdout) {
        buffer += data.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const chunk = JSON.parse(line);
            if (chunk.type === 'chunk') {
              yield chunk.text;
            } else if (chunk.type === 'error') {
              const error = new Error(`Gemini Stream Error: ${chunk.message}`);
              const msg = chunk.message.toLowerCase();
              if (msg.includes('429') || msg.includes('quota') || msg.includes('exhausted')) {
                (error as any).status = 429;
              } else {
                (error as any).status = 500;
              }
              throw error;
            }
          } catch (e: any) {
            if (e.status) throw e;
            // Otherwise it's just a malformed chunk, ignore
          }
        }
      }
    } catch (e) {
      hasError = true;
      throw e;
    } finally {
      if (sig) {
        sig.removeEventListener('abort', onAbort);
      }
      if (!hasError && stderrStr.trim()) {
        const msg = stderrStr.toLowerCase();
        if (msg.includes('error') || msg.includes('traceback') || msg.includes('exception')) {
          const isRateLimit = msg.includes('429') || msg.includes('quota') || msg.includes('exhausted');
          const error = new Error(`Gemini Stderr: ${stderrStr}`);
          (error as any).status = isRateLimit ? 429 : 500;
          throw error;
        }
      }

      if (!hasError) {
        this.recordRequest();
        this.consecutiveFailures = 0;
        this.cooldownUntil = 0;
      }
    }
  }
}
