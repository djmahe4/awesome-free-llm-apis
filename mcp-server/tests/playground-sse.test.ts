import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CHAT_JS_PATH = resolve(__dirname, '../dashboard/js/05-playground-chat.js');

describe('Playground SSE streaming', () => {
  const source = readFileSync(CHAT_JS_PATH, 'utf8');

  it('passes stream: true only when tool is use_free_llm', () => {
    expect(source).toContain("const isStreamingTool = activeTool.id === 'use_free_llm'");
    expect(source).toContain('if (isStreamingTool) reqBody.stream = true');
  });

  it('reads SSE chunks via response.body.getReader() when content-type is text/event-stream', () => {
    expect(source).toContain("contentType.includes('text/event-stream')");
    expect(source).toContain('r.body.getReader()');
    expect(source).toContain("trimmed.startsWith('data:')");
    expect(source).toContain("payload === '[DONE]'");
    expect(source).toContain('bubbleEl.textContent = fullText');
  });

  it('flushes trailing TextDecoder state and unterminated data: lines after stream ends', () => {
    expect(source).toContain('buffer += decoder.decode();');
    expect(source).toContain('if (buffer.trim())');
    expect(source).toContain('processSseLine(line)');
  });

  it('falls back to r.json() for non-streaming tools or non-SSE responses', () => {
    expect(source).toContain('const data = await r.json()');
    expect(source).toContain('replaceSpinnerWithResponse(');
  });
});
