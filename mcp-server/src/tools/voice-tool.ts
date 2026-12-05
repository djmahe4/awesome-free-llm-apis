import { createWriteStream, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { GeminiProvider } from '../providers/gemini.js';
import type { VoiceToolResult } from './voice-tool-types.js';

const provider = new GeminiProvider();

/** Capture microphone audio via node-record-lpcm16 into a temporary 16 kHz WAV file. */
async function captureMicWav(seconds: number): Promise<string> {
  const { default: record } = await import('node-record-lpcm16');
  const wavPath = path.join(tmpdir(), `voice-tool-${Date.now()}.wav`);
  return new Promise((resolve, reject) => {
    const fileStream = createWriteStream(wavPath, { encoding: 'binary' });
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
    const cappedListen = Math.min(listenSeconds, 60);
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
        try { unlinkSync(tempWav); } catch { /* ignore cleanup error */ }
      }
    }
    qa.push({ question: turn.question, userTranscript: turn.userTranscript, modelTranscript: turn.modelTranscript });

    let followupsUsed = 0;
    for (let i = 0; i < followupTurns; i++) {
      if (!turn.userTranscript.trim()) break;
      let followupWav: string | undefined;
      let followupAudio = audioFile;
      if (isAudio && !followupAudio && effectiveListen > 0) {
        followupWav = await captureMicWav(effectiveListen);
        followupAudio = followupWav;
      }
      try {
        turn = await provider.voiceChat({
          question: turn.userTranscript.trim(),
          systemInstruction,
          voice,
          listenSeconds: effectiveListen,
          audioFile: followupAudio,
          resumeHandle: turn.resumeHandle,
        });
      } finally {
        if (followupWav) {
          try { unlinkSync(followupWav); } catch { /* ignore cleanup error */ }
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
