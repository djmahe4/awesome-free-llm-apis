import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

describe('voice_tool registration and audio endpoints', () => {
  it('registers voice_tool in src/mcp/index.ts ListTools and CallTool', () => {
    const src = readFileSync(path.join(root, 'src/mcp/index.ts'), 'utf8');
    expect(src).toContain("import { voiceTool } from '../tools/voice-tool.js'");
    expect(src).toContain('name: voiceTool.name');
    expect(src).toContain("} else if (name === 'voice_tool') {");
    expect(src).toContain('voiceTool.execute(args as any)');
  });

  it('registers voice_tool in src/server.ts /api/tool switch', () => {
    const src = readFileSync(path.join(root, 'src/server.ts'), 'utf8');
    expect(src).toContain("case 'voice_tool':");
    expect(src).toContain("await import('./tools/voice-tool.js')");
    expect(src).toContain('voiceTool.execute(params)');
  });

  it('allows audio/wav, audio/webm, audio/mpeg, audio/ogg in multer fileFilter', () => {
    const src = readFileSync(path.join(root, 'src/server.ts'), 'utf8');
    for (const mime of ['audio/wav', 'audio/webm', 'audio/mpeg', 'audio/ogg']) {
      expect(src).toContain(`'${mime}'`);
    }
    expect(src).toContain('ALLOWED_AUDIO_MIMES.has(file.mimetype)');
  });

  it('exposes POST /api/tts calling synthesizeSpeechLocal', () => {
    const src = readFileSync(path.join(root, 'src/server.ts'), 'utf8');
    expect(src).toContain("app.post('/api/tts'");
    expect(src).toContain("await import('./tools/media/audio-router.js')");
    expect(src).toContain('synthesizeSpeechLocal({ text, voice, speed, outputPath })');
  });

  it('registers voice_tool in dashboard/js/04-playground-form.js TOOLS', () => {
    const src = readFileSync(path.join(root, 'dashboard/js/04-playground-form.js'), 'utf8');
    expect(src).toContain("id: 'voice_tool'");
    expect(src).toContain("label: 'voice_tool'");
    expect(src).toContain("id: 'topic'");
  });
});
