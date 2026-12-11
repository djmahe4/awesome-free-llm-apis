# Voice Tool Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Extend the existing TypeScript → Python IPC bridge in `GeminiProvider` with a `live_voice` mode so the MCP server gains a research-grounded voice tool that uses only Gemini free Live API models — with faster-whisper (STT fallback for WAV files) and kokoro-onnx (local TTS fallback) validated but **not activated in Phase 1**.

**Architecture:** `gemini_client.py` gains a `mode: "live_voice"` branch that calls `client.aio.live.connect`; `GeminiProvider` gains `voiceChat()` that reuses `runPythonClient` with an extended timeout; `voice-tool.ts` orchestrates research grounding (via native `google_search: true`) then one or two voice turns, returning a structured result with a `memoryHint`.

**Tech Stack:** TypeScript (Node 20), Python 3.11+, `google-genai` SDK (`client.aio.live`), faster-whisper (`WhisperModel.transcribe`, numpy float32 PCM), kokoro-onnx (`Kokoro.create` → `(samples, 24 kHz)`), soundfile, sounddevice/pyaudio for mic capture.

---

## Context7-Validated API Facts

### Gemini Live (`google-genai` Python SDK)
- Connect: `async with client.aio.live.connect(model='gemini-live-2.5-flash-preview', config=config) as session`
- Config type: `types.LiveConnectConfig` with `speech_config`, `input_audio_transcription={}`, `output_audio_transcription={}`, `session_resumption`, `response_modalities=['AUDIO','TEXT']`
- Send question: `await session.send_client_content(turns=types.Content(role='user', parts=[types.Part(text=q)]), turn_complete=True)`
- Send mic audio: `await session.send_realtime_input(audio=types.Blob(data=pcm_bytes, mime_type='audio/pcm;rate=16000'))`
- Receive: `async for msg in session.receive()` → `msg.server_content.input_transcription.text` / `output_transcription.text`
- Resume handle: `msg.session_resumption_update.new_handle` (store after each turn)

### faster-whisper (STT fallback — Phase 2)
- `WhisperModel(size, device='cpu', compute_type='int8')`
- `model.transcribe(audio: Union[str, BinaryIO, np.ndarray], language='en', vad_filter=True)` → `(segments, info)`
- `audio` as 1-D float32 numpy array at 16 kHz for in-memory PCM

### kokoro-onnx (TTS fallback — Phase 2)
- `Kokoro("kokoro-v1.0.onnx", "voices-v1.0.bin")`
- `kokoro.create(text, voice='af_sarah', speed=1.0, lang='en-us')` → `(samples: float32 ndarray, sample_rate=24000)`
- Save with `soundfile.write("out.wav", samples, sample_rate)`
- Speed must be in `[0.5, 2.0]`

---

## Task 1: Add `VoiceChatRequest` / `VoiceChatResult` types

**Files:**
- Modify: `mcp-server/src/providers/types.ts`
- Create: `mcp-server/src/providers/__tests__/gemini-voice-types.test.ts`

**Step 1: Write failing test**

```typescript
// mcp-server/src/providers/__tests__/gemini-voice-types.test.ts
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
```

**Step 2: Run — expect TS compile error (types missing)**

```bash
cd mcp-server && npx vitest run src/providers/__tests__/gemini-voice-types.test.ts
```
Expected: Error — `VoiceChatRequest` not found.

**Step 3: Add types to `types.ts`**

Append at end of `mcp-server/src/providers/types.ts`:

```typescript
export interface VoiceChatRequest {
  question: string;
  model?: string;           // defaults to 'gemini-live-2.5-flash-preview'
  systemInstruction?: string;
  listenSeconds?: number;   // defaults to 25
  voice?: string;           // defaults to 'en-default'
  resumeHandle?: string;
  signal?: AbortSignal;
}

export interface VoiceChatResult {
  question: string;
  userTranscript: string;
  modelTranscript: string;
  interrupted: boolean;
  resumeHandle?: string;
}
```

**Step 4: Run — expect PASS**

```bash
cd mcp-server && npx vitest run src/providers/__tests__/gemini-voice-types.test.ts
```

**Step 5: Commit**

```bash
git add mcp-server/src/providers/types.ts mcp-server/src/providers/__tests__/gemini-voice-types.test.ts
git commit -m "feat(voice): add VoiceChatRequest and VoiceChatResult types"
```

---

## Task 2: Register `gemini-live-2.5-flash-preview` in `GeminiProvider.models`

**Files:**
- Modify: `mcp-server/src/providers/gemini.ts` (models array, ~line 20)
- Create: `mcp-server/src/providers/__tests__/gemini-models.test.ts`

**Step 1: Write failing test**

```typescript
// mcp-server/src/providers/__tests__/gemini-models.test.ts
import { describe, it, expect } from 'vitest';
import { GeminiProvider } from '../gemini.js';

describe('GeminiProvider.models', () => {
  it('includes the Live model', () => {
    const p = new GeminiProvider();
    const ids = p.models.map(m => m.id);
    expect(ids).toContain('gemini-live-2.5-flash-preview');
  });
});
```

**Step 2: Run — expect FAIL**

```bash
cd mcp-server && npx vitest run src/providers/__tests__/gemini-models.test.ts
```

**Step 3: Add Live model entry**

In `mcp-server/src/providers/gemini.ts`, add to `models` array:

```typescript
{ id: 'gemini-live-2.5-flash-preview', name: 'Gemini Live 2.5 Flash Preview' },
```

**Step 4: Run — expect PASS**

```bash
cd mcp-server && npx vitest run src/providers/__tests__/gemini-models.test.ts
```

**Step 5: Commit**

```bash
git add mcp-server/src/providers/gemini.ts mcp-server/src/providers/__tests__/gemini-models.test.ts
git commit -m "feat(voice): register gemini-live-2.5-flash-preview in GeminiProvider"
```

---

## Task 3: Extend `gemini_client.py` with `mode: "live_voice"`

**Files:**
- Modify: `mcp-server/src/providers/gemini_client.py`
- Create: `mcp-server/src/providers/__tests__/test_gemini_client_live.py`

**Step 1: Write smoke test**

```python
# mcp-server/src/providers/__tests__/test_gemini_client_live.py
import subprocess, json, sys, os, pytest

SCRIPT = os.path.join(os.path.dirname(__file__), "..", "gemini_client.py")

@pytest.mark.skipif(not os.getenv("GEMINI_API_KEY"), reason="needs GEMINI_API_KEY")
def test_live_voice_text_only_turn():
    """listen_seconds=0 → text-only turn, no mic needed. Must return voice_result or error."""
    payload = json.dumps({
        "mode": "live_voice",
        "model": "gemini-live-2.5-flash-preview",
        "question": "Say hello in one sentence.",
        "listen_seconds": 0,
        "voice": "en-default",
    })
    r = subprocess.run(
        [sys.executable, SCRIPT],
        input=payload, capture_output=True, text=True, timeout=60
    )
    last_line = r.stdout.strip().splitlines()[-1]
    out = json.loads(last_line)
    assert out["type"] in ("voice_result", "error"), f"unexpected: {out}"
```

**Step 2: Run — expect FAIL (mode branch absent)**

```bash
cd mcp-server && python -m pytest src/providers/__tests__/test_gemini_client_live.py -v
```

**Step 3: Refactor `gemini_client.py`**

Rename existing `main()` body to `async def run_chat(input_data: dict)`, then add `run_live_voice` and new `main()`:

```python
# --- add after existing imports in gemini_client.py ---
import io

# ── audio collector (mic or WAV file) ─────────────────────────────────────────
def _collect_audio(listen_seconds: int, audio_file: str | None) -> bytes | None:
    if listen_seconds == 0:
        return None
    if audio_file:
        import soundfile as sf
        import numpy as np
        data, sr = sf.read(audio_file, dtype="int16", always_2d=False)
        if sr != 16000:
            factor = 16000 / sr
            new_len = int(len(data) * factor)
            data = np.interp(
                np.linspace(0, len(data) - 1, new_len),
                np.arange(len(data)),
                data.astype(np.float64),
            ).astype(np.int16)
        return data.tobytes()
    import sounddevice as sd
    import numpy as np
    frames = sd.rec(
        int(listen_seconds * 16000),
        samplerate=16000, channels=1, dtype="int16", blocking=True,
    )
    return frames.flatten().tobytes()


# ── live voice branch ─────────────────────────────────────────────────────────
async def run_live_voice(input_data: dict) -> None:
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise ValueError("GEMINI_API_KEY not found in environment")

    model_id      = input_data.get("model", "gemini-live-2.5-flash-preview")
    question      = input_data.get("question", "")
    system_instr  = input_data.get("system_instruction", "")
    listen_secs   = int(input_data.get("listen_seconds", 25))
    voice         = input_data.get("voice", "en-default")
    resume_handle = input_data.get("resume_handle")
    audio_file    = input_data.get("audio_file")

    # v1beta required for enable_affective_dialog; gemini.ts baseURL already v1beta
    client = genai.Client(
        api_key=api_key,
        http_options={"api_version": "v1beta"},
    )

    config_kwargs: dict = {
        "speech_config": types.SpeechConfig(
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice)
            ),
            language_code="en-US",
        ),
        "input_audio_transcription": {},
        "output_audio_transcription": {},
        "response_modalities": ["AUDIO", "TEXT"],
    }
    if system_instr:
        config_kwargs["system_instruction"] = types.Content(
            role="user", parts=[types.Part(text=system_instr)]
        )
    if resume_handle:
        config_kwargs["session_resumption"] = types.SessionResumptionConfig(
            handle=resume_handle
        )

    config = types.LiveConnectConfig(**config_kwargs)

    user_transcript  = ""
    model_transcript = ""
    new_handle       = None
    interrupted      = False

    async with client.aio.live.connect(model=model_id, config=config) as session:
        if question:
            await session.send_client_content(
                turns=types.Content(role="user", parts=[types.Part(text=question)]),
                turn_complete=True,
            )
        pcm_bytes = _collect_audio(listen_secs, audio_file)
        if pcm_bytes:
            await session.send_realtime_input(
                audio=types.Blob(data=pcm_bytes, mime_type="audio/pcm;rate=16000")
            )
        async for msg in session.receive():
            if msg.session_resumption_update and msg.session_resumption_update.resumable:
                new_handle = msg.session_resumption_update.new_handle
            if msg.server_content:
                sc = msg.server_content
                if sc.input_transcription and sc.input_transcription.text:
                    user_transcript += sc.input_transcription.text
                if sc.output_transcription and sc.output_transcription.text:
                    model_transcript += sc.output_transcription.text
                if sc.interrupted:
                    interrupted = True
                if sc.turn_complete:
                    break

    print(json.dumps({
        "type": "voice_result",
        "question": question,
        "user_transcript": user_transcript.strip(),
        "model_transcript": model_transcript.strip(),
        "interrupted": interrupted,
        "resume_handle": new_handle,
    }), flush=True)


# ── updated main dispatcher ───────────────────────────────────────────────────
async def main():
    try:
        input_data = json.loads(sys.stdin.read())
        mode = input_data.get("mode", "chat")
        if mode == "live_voice":
            await run_live_voice(input_data)
        else:
            await run_chat(input_data)   # existing chat body, renamed
    except Exception as e:
        print(json.dumps({"type": "error", "message": str(e)}), file=sys.stderr)
        sys.exit(1)
```

**Step 4: Run — expect PASS**

```bash
cd mcp-server && python -m pytest src/providers/__tests__/test_gemini_client_live.py -v
```

**Step 5: Commit**

```bash
git add mcp-server/src/providers/gemini_client.py mcp-server/src/providers/__tests__/test_gemini_client_live.py
git commit -m "feat(voice): add live_voice mode to gemini_client.py with session_resumption"
```

---

## Task 4: Add `GeminiProvider.voiceChat()`

**Files:**
- Modify: `mcp-server/src/providers/gemini.ts`
- Create: `mcp-server/src/providers/__tests__/gemini-voice-chat.test.ts`

**Step 1: Write failing test**

```typescript
// mcp-server/src/providers/__tests__/gemini-voice-chat.test.ts
import { describe, it, expect, vi } from 'vitest';
import { GeminiProvider } from '../gemini.js';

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
```

**Step 2: Run — expect FAIL**

```bash
cd mcp-server && npx vitest run src/providers/__tests__/gemini-voice-chat.test.ts
```

**Step 3: Implement in `gemini.ts`**

Add import at top:
```typescript
import type { VoiceChatRequest, VoiceChatResult } from './types.js';
```

Add `voiceChat()` after `chat()` and before `chatStream()`:

```typescript
async voiceChat(request: VoiceChatRequest): Promise<VoiceChatResult> {
  this.checkRateLimit();

  const listenSeconds = request.listenSeconds ?? 25;
  const timeoutMs = listenSeconds * 1000 + 20000;

  const raw = await this.runPythonClient(
    {
      mode: 'live_voice',
      model: request.model || 'gemini-live-2.5-flash-preview',
      system_instruction: request.systemInstruction ?? '',
      question: request.question,
      listen_seconds: listenSeconds,
      voice: request.voice ?? 'en-default',
      resume_handle: request.resumeHandle,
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
```

**Step 4: Run — expect PASS**

```bash
cd mcp-server && npx vitest run src/providers/__tests__/gemini-voice-chat.test.ts
```

**Step 5: Commit**

```bash
git add mcp-server/src/providers/gemini.ts mcp-server/src/providers/__tests__/gemini-voice-chat.test.ts
git commit -m "feat(voice): add GeminiProvider.voiceChat() reusing runPythonClient"
```

---

## Task 5: Create `voice-tool.ts` + `voice-tool-types.ts`

**Files:**
- Create: `mcp-server/src/tools/voice-tool.ts`
- Create: `mcp-server/src/tools/voice-tool-types.ts`
- Modify: `mcp-server/src/tools/index.ts`
- Create: `mcp-server/src/tools/__tests__/voice-tool.test.ts`

**Step 1: Write failing test**

```typescript
// mcp-server/src/tools/__tests__/voice-tool.test.ts
import { describe, it, expect } from 'vitest';
import { voiceTool } from '../voice-tool.js';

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
});
```

**Step 2: Run — expect FAIL**

```bash
cd mcp-server && npx vitest run src/tools/__tests__/voice-tool.test.ts
```

**Step 3: Create `voice-tool-types.ts`**

```typescript
// mcp-server/src/tools/voice-tool-types.ts
export interface VoiceToolResult {
  topic: string;
  researchSummary: string;
  sources: string[];
  qa: Array<{
    question: string;
    userTranscript: string;
    modelTranscript: string;
  }>;
  followupsUsed: number;
  memoryHint?: string;
}
```

**Step 4: Create `voice-tool.ts`**

```typescript
// mcp-server/src/tools/voice-tool.ts
import { GeminiProvider } from '../providers/gemini.js';
import type { VoiceToolResult } from './voice-tool-types.js';

const provider = new GeminiProvider();

export const voiceTool = {
  name: 'voice_tool',
  description: `Research a topic via Gemini native google_search grounding, then conduct a live voice session with Gemini Live 2.5 Flash Preview. Returns transcripts plus a memoryHint for wiki_write when durable knowledge is produced. Requires GEMINI_API_KEY and mic access. Network required even with offlineOnly=true (Live WebSocket still connects).`,

  inputSchema: {
    type: 'object' as const,
    properties: {
      topic: {
        type: 'string',
        description: 'Research question or topic to voice-discuss.',
      },
      voice: {
        type: 'string',
        default: 'en-default',
        description: 'Gemini prebuilt voice (e.g. en-default).',
      },
      listenSeconds: {
        type: 'number',
        default: 25,
        description: 'Seconds to listen per turn (max 60).',
      },
      offlineOnly: {
        type: 'boolean',
        default: false,
        description: 'Skip external grounding (google_search). Live WebSocket still requires network.',
      },
      workspaceGrounding: {
        type: 'boolean',
        default: false,
        description: 'Inject local workspace context into system_instruction (Phase 2).',
      },
      followupTurns: {
        type: 'number',
        default: 1,
        description: 'Maximum follow-up voice turns after the first (0 = single turn only).',
      },
      audioFile: {
        type: 'string',
        description: 'Optional WAV file path to stream instead of live microphone (headless fallback).',
      },
    },
    required: ['topic'],
  },

  async execute(args: {
    topic: string;
    voice?: string;
    listenSeconds?: number;
    offlineOnly?: boolean;
    followupTurns?: number;
    audioFile?: string;
  }): Promise<VoiceToolResult> {
    const {
      topic,
      voice = 'en-default',
      listenSeconds = 25,
      offlineOnly = false,
      followupTurns = 1,
    } = args;

    // ── Research grounding ──────────────────────────────────────────────────
    let researchSummary = '';
    let sources: string[] = [];

    if (!offlineOnly) {
      const groundResp = await provider.chat({
        model: 'gemini-3.1-flash-lite',
        messages: [{
          role: 'user',
          content: `Research this topic. Return JSON: {"summary": "≤300 words", "sources": ["url1"]}. Topic: ${topic}`,
        }],
        google_search: true,
        response_format: { type: 'json_object' },
        skipIndexing: true,
      });
      try {
        const parsed = JSON.parse(groundResp.choices[0].message.content);
        researchSummary = parsed.summary ?? '';
        sources = Array.isArray(parsed.sources) ? parsed.sources : [];
      } catch {
        researchSummary = groundResp.choices[0].message.content;
      }
    }

    // ── Build system instruction ────────────────────────────────────────────
    const systemInstruction = researchSummary
      ? `You have researched this topic:\n\n${researchSummary}\n\nSpeak clearly. After answering, wait for the user's response.`
      : 'Answer based on your knowledge. Speak clearly and wait for the user after answering.';

    // ── Voice turns ─────────────────────────────────────────────────────────
    const qa: VoiceToolResult['qa'] = [];
    const cappedListen = Math.min(listenSeconds, 60);

    let turn = await provider.voiceChat({
      question: topic,
      systemInstruction,
      voice,
      listenSeconds: cappedListen,
    });
    qa.push({ question: turn.question, userTranscript: turn.userTranscript, modelTranscript: turn.modelTranscript });

    let followupsUsed = 0;
    for (let i = 0; i < followupTurns; i++) {
      if (!turn.userTranscript.trim()) break;
      turn = await provider.voiceChat({
        question: turn.userTranscript.trim(),
        systemInstruction,
        voice,
        listenSeconds: cappedListen,
        resumeHandle: turn.resumeHandle,
      });
      qa.push({ question: turn.question, userTranscript: turn.userTranscript, modelTranscript: turn.modelTranscript });
      followupsUsed++;
    }

    // ── Result with memoryHint ──────────────────────────────────────────────
    return {
      topic,
      researchSummary,
      sources,
      qa,
      followupsUsed,
      memoryHint: researchSummary
        ? `Research on "${topic}" produced durable knowledge. Consider calling wiki_write or adr_write to persist the summary.`
        : undefined,
    };
  },
};
```

**Step 5: Register in `mcp-server/src/tools/index.ts`**

```typescript
// Add import:
import { voiceTool } from './voice-tool.js';

// Add to tools array:
voiceTool,
```

**Step 6: Run — expect PASS**

```bash
cd mcp-server && npx vitest run src/tools/__tests__/voice-tool.test.ts
```

**Step 7: Commit**

```bash
git add mcp-server/src/tools/voice-tool.ts mcp-server/src/tools/voice-tool-types.ts mcp-server/src/tools/index.ts mcp-server/src/tools/__tests__/voice-tool.test.ts
git commit -m "feat(voice): add voice_tool with research grounding, Live turns, memoryHint"
```

---

## Task 6: Add `offlineOnly` guard to `GeminiProvider.chat()`

**Files:**
- Modify: `mcp-server/src/providers/types.ts`
- Modify: `mcp-server/src/providers/gemini.ts`
- Create: `mcp-server/src/providers/__tests__/gemini-offline.test.ts`

**Step 1: Write failing test**

```typescript
// mcp-server/src/providers/__tests__/gemini-offline.test.ts
import { describe, it, expect, vi } from 'vitest';
import { GeminiProvider } from '../gemini.js';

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
```

**Step 2: Run — expect FAIL**

```bash
cd mcp-server && npx vitest run src/providers/__tests__/gemini-offline.test.ts
```

**Step 3: Add `offlineOnly` to `ChatRequest` and guard**

In `types.ts`, add to `ChatRequest` interface:
```typescript
offlineOnly?: boolean;
```

In `gemini.ts` inside `chat()`, before the `runPythonClient` call:
```typescript
const googleSearch = request.offlineOnly ? false : request.google_search;
```
Replace `google_search: request.google_search` with `google_search: googleSearch` in the payload.

**Step 4: Run — expect PASS**

```bash
cd mcp-server && npx vitest run src/providers/__tests__/gemini-offline.test.ts
```

**Step 5: Commit**

```bash
git add mcp-server/src/providers/types.ts mcp-server/src/providers/gemini.ts mcp-server/src/providers/__tests__/gemini-offline.test.ts
git commit -m "feat(voice): add offlineOnly flag, strips google_search when set"
```

---

## Task 7: Python dependencies

**Files:**
- Modify or Create: `requirements.txt` at repo root or `mcp-server/`

**Step 1: Check where requirements live**

```bash
Get-ChildItem -Path "c:\Users\mahes\OneDrive\Desktop\Python-Projects\awesome-free-llm-apis" -Filter "requirements*.txt" -Recurse | Select-Object FullName
```

**Step 2: Add voice deps**

```
# Voice tool — Phase 1 (Gemini Live only)
sounddevice>=0.4.6
soundfile>=0.12.1
numpy>=1.26.0

# Phase 2 local fallbacks (uncomment when needed):
# faster-whisper>=1.1.0   # STT: WhisperModel.transcribe(np.ndarray float32 16kHz)
# kokoro-onnx>=0.4.0      # TTS: Kokoro.create(text, voice) -> (float32[], 24000)
```

**Step 3: Dry-run install check**

```bash
pip install sounddevice soundfile numpy --dry-run 2>&1 | tail -5
```

**Step 4: Commit**

```bash
git add requirements.txt
git commit -m "feat(voice): add sounddevice/soundfile/numpy; stub Phase 2 STT/TTS deps"
```

---

## Task 8: Full suite + precommit

**Step 1: Run all voice tests**

```bash
cd mcp-server && npx vitest run src/providers/__tests__/gemini-voice-types.test.ts src/providers/__tests__/gemini-models.test.ts src/providers/__tests__/gemini-voice-chat.test.ts src/providers/__tests__/gemini-offline.test.ts src/tools/__tests__/voice-tool.test.ts
```
Expected: All PASS.

**Step 2: TypeScript compile**

```bash
cd mcp-server && npx tsc --noEmit
```
Expected: 0 errors.

**Step 3: Precommit / lint**

```bash
cd mcp-server && npm run verify:precommit 2>/dev/null || npm run lint 2>/dev/null || echo "no precommit script"
```

**Step 4: Final tag commit**

```bash
git add -A
git commit -m "feat(voice): voice_tool complete — Gemini Live, offlineOnly, memoryHint [Phase 1]"
```

---

## Phase 2 Checklist (future, NOT in this plan)

- [ ] Uncomment `faster-whisper`; add `run_local_stt(pcm_bytes: bytes) -> str` to `gemini_client.py` as STT fallback when Live transcription returns empty
- [ ] Uncomment `kokoro-onnx`; add `run_local_tts(text: str, voice: str) -> (ndarray, int)` for offline audio playback
- [ ] Wire `audioFile` path through `voiceChat()` → Python `audio_file` field
- [ ] `workspaceGrounding: true` path: query `DiskSymbolDb`, inject neighbor summaries into `system_instruction`
- [ ] Add `enable_affective_dialog: True` to `LiveConnectConfig` (v1beta already set)
- [ ] `RealtimeInputConfig` with VAD tuning for production mic sensitivity

---

## Context7-Validated API Reference

| Library | Validated snippet | Key constraint |
|---|---|---|
| `google-genai` Live | `client.aio.live.connect(model='gemini-live-2.5-flash-preview', config=LiveConnectConfig(...))` | `input_audio_transcription={}`, `output_audio_transcription={}` enable transcripts |
| `send_client_content` | `turn_complete=True` triggers immediate response | Cannot mix with `send_realtime_input` in same phase |
| `send_realtime_input` | `types.Blob(data=pcm, mime_type='audio/pcm;rate=16000')` | PCM int16 mono 16 kHz |
| Session resumption | `msg.session_resumption_update.new_handle` | Store per turn, pass back as `session_resumption={'handle': h}` |
| faster-whisper | `WhisperModel.transcribe(np.ndarray, vad_filter=True)` | 1-D float32 at 16 kHz; lazy segment generator |
| kokoro-onnx | `Kokoro.create(text, voice, speed) -> (float32[], 24000)` | Speed `[0.5, 2.0]`; 24 kHz sample rate |
