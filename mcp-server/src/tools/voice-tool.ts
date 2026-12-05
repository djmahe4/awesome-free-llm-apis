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
    resumeHandle?: string;
  }): Promise<VoiceToolResult> {
    const {
      topic,
      voice = 'Kore',
      listenSeconds = 25,
      offlineOnly = false,
      followupTurns = 1,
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

    let turn = await provider.voiceChat({
      question: topic,
      systemInstruction,
      voice,
      listenSeconds: cappedListen,
      resumeHandle,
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
      resumeHandle: turn.resumeHandle,
      memoryHint: researchSummary
        ? `Research on "${topic}" produced durable knowledge. Consider calling wiki_write or adr_write to persist the summary.`
        : undefined,
    };
  },
};
