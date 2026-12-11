import { createWriteStream, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { GeminiProvider } from '../providers/gemini.js';
import type { VoiceToolResult } from './voice-tool-types.js';

const provider = new GeminiProvider();

const MAX_LISTEN_SECONDS = 60;
const MAX_FOLLOWUP_TURNS = 5;

/** Clamp a caller-supplied number to [0, max]; non-finite values take the fallback. */
function clamp(value: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(value, max)) : fallback;
}

/** Delete a recording made by captureMicWav, along with its private directory. */
function removeRecording(wavPath: string): void {
  try { rmSync(path.dirname(wavPath), { recursive: true, force: true }); } catch { /* ignore cleanup error */ }
}

/** Capture microphone audio via node-record-lpcm16 into a temporary 16 kHz WAV file. */
async function captureMicWav(seconds: number): Promise<string> {
  const { default: record } = await import('node-record-lpcm16');
  const wavPath = path.join(mkdtempSync(path.join(tmpdir(), 'voice-tool-')), 'mic.wav');
  return new Promise<string>((resolve, reject) => {
    const fileStream = createWriteStream(wavPath, { flags: 'wx', mode: 0o600 });
    const rec = record.record({
      sampleRate: 16000,
      channels: 1,
      audioType: 'wav',
    });
    const stream = rec.stream();
    stream.on('error', reject);
    fileStream.on('error', reject);
    stream.pipe(fileStream);
    setTimeout(() => {
      rec.stop();
      fileStream.end(() => resolve(wavPath));
    }, seconds * 1000);
  }).catch((err) => {
    removeRecording(wavPath);
    throw err;
  });
}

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
        default: 'Kore',
        description: 'Gemini prebuilt voice (e.g. Kore, Puck, Aoede, Charon).',
      },
      listenSeconds: {
        type: 'number',
        default: 25,
        minimum: 0,
        maximum: MAX_LISTEN_SECONDS,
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
        minimum: 0,
        maximum: MAX_FOLLOWUP_TURNS,
        description: 'Maximum follow-up voice turns after the first (0 = single turn only, max 5). Ignored with audioFile.',
      },
      audioFile: {
        type: 'string',
        description: 'Optional WAV file path to stream instead of live microphone (headless fallback).',
      },
      isAudio: {
        type: 'boolean',
        default: false,
        description: 'When true, capture microphone audio in Node.js (via node-record-lpcm16) and pass it to Gemini Live.',
      },
      resumeHandle: {
        type: 'string',
        description: 'Optional session resumption handle from a previous voice_tool call to continue the same Live session.',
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
    isAudio?: boolean;
    resumeHandle?: string;
  }): Promise<VoiceToolResult> {
    const {
      topic,
      voice = 'Kore',
      listenSeconds = 25,
      offlineOnly = false,
      followupTurns = 1,
      audioFile,
      isAudio = false,
      resumeHandle,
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
    const cappedListen = clamp(listenSeconds, MAX_LISTEN_SECONDS, 25);
    // A supplied file holds one utterance, so replaying it as a follow-up is meaningless
    const maxFollowups = audioFile ? 0 : Math.floor(clamp(followupTurns, MAX_FOLLOWUP_TURNS, 1));
    const effectiveListen = isAudio || audioFile ? cappedListen : 0;

    let tempWav: string | undefined;
    let resolvedAudioFile = audioFile;
    if (isAudio && !resolvedAudioFile && effectiveListen > 0) {
      tempWav = await captureMicWav(effectiveListen);
      resolvedAudioFile = tempWav;
    }

    let turn;
    try {
      turn = await provider.voiceChat({
        question: topic,
        systemInstruction,
        voice,
        listenSeconds: effectiveListen,
        audioFile: resolvedAudioFile,
        resumeHandle,
      });
    } finally {
      if (tempWav) {
        removeRecording(tempWav);
      }
    }
    qa.push({ question: turn.question, userTranscript: turn.userTranscript, modelTranscript: turn.modelTranscript });

    let followupsUsed = 0;
    for (let i = 0; i < maxFollowups; i++) {
      if (!turn.userTranscript.trim()) break;
      let followupWav: string | undefined;
      if (isAudio && effectiveListen > 0) {
        followupWav = await captureMicWav(effectiveListen);
      }
      try {
        turn = await provider.voiceChat({
          question: turn.userTranscript.trim(),
          systemInstruction,
          voice,
          listenSeconds: effectiveListen,
          audioFile: followupWav,
          resumeHandle: turn.resumeHandle,
        });
      } finally {
        if (followupWav) {
          removeRecording(followupWav);
        }
      }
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
      resumeHandle: turn.resumeHandle,
      memoryHint: researchSummary
        ? `Research on "${topic}" produced durable knowledge. Consider calling wiki_write or adr_write to persist the summary.`
        : undefined,
    };
  },
};
