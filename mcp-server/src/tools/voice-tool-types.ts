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
  resumeHandle?: string;
  memoryHint?: string;
}
