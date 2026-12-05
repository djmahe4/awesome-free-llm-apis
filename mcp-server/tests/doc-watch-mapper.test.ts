import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { extractFileCommentSignals, DocChangeWatcher } from '../src/memory/doc-watch-mapper.js';

const tempDirs: string[] = [];

async function makeTempWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'doc-watch-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  DocChangeWatcher.getInstance().stopWatching();
  for (const d of tempDirs.splice(0)) {
    await fs.rm(d, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

describe('DocChangeWatcher (offline comment-to-doc mapper)', () => {
  it('extracts JSDoc comments, NOTE/@doc annotations, exports, and routes offline', () => {
    const src = `
/**
 * Handles quantum circuit routing and state collapse.
 */
// NOTE: Updated temperature schedule for v1.1.4
export class QuantumRouter {
  register() {
    app.post('/api/quantum_tool', () => {});
    switch (action) {
      case 'collapse_state':
        break;
    }
  }
}
`;
    const signals = extractFileCommentSignals(src, 'src/tools/quantum-router.ts');
    expect(signals.headerComments[0]).toContain('Handles quantum circuit routing');
    expect(signals.inlineAnnotations[0]).toContain('NOTE: Updated temperature schedule');
    expect(signals.exportedSymbols).toContain('QuantumRouter');
    expect(signals.routesAndTools).toContain('/api/quantum_tool');
    expect(signals.routesAndTools).toContain('collapse_state');
  });

  it('maps changed source files to matching docs across guide.md and other markdown docs offline', async () => {
    const ws = await makeTempWorkspace();
    await fs.mkdir(path.join(ws, 'src', 'tools'), { recursive: true });
    await fs.mkdir(path.join(ws, 'docs', 'skill', 'references'), { recursive: true });

    await fs.writeFile(
      path.join(ws, 'src', 'tools', 'custom-router.ts'),
      `/**\n * CustomRouter handles fallback routing.\n */\n// NOTE: Added retry_budget option\nexport class CustomRouter {}\n`,
      'utf-8'
    );
    await fs.writeFile(
      path.join(ws, 'docs', 'guide.md'),
      `# Guide\n\n## Tool Catalog\nUses \`CustomRouter\` for fallback routing.\n`,
      'utf-8'
    );
    await fs.writeFile(
      path.join(ws, 'docs', 'skill', 'references', 'routing.md'),
      `# Routing\n\nSee \`src/tools/custom-router.ts\` for implementation.\n`,
      'utf-8'
    );
    await fs.writeFile(
      path.join(ws, 'docs', 'unrelated.md'),
      `# Unrelated\n\nNothing about routers here.\n`,
      'utf-8'
    );

    const watcher = DocChangeWatcher.getInstance();
    const suggestions = await watcher.mapChangesToDocSuggestions(ws, ['src/tools/custom-router.ts']);

    const docFiles = suggestions.map(s => s.docFile).sort();
    expect(docFiles).toEqual(['docs/guide.md', 'docs/skill/references/routing.md']);
    expect(suggestions[0].extractedComments.some(c => c.includes('CustomRouter') || c.includes('retry_budget'))).toBe(true);

    // Persisted in .free-llm-mcp/doc-watch-suggestions.json
    const pending = await watcher.getPendingSuggestions(ws);
    expect(pending).toHaveLength(2);

    await watcher.clearSuggestions(ws, 'docs/guide.md');
    const afterClear = await watcher.getPendingSuggestions(ws);
    expect(afterClear.map(s => s.docFile)).toEqual(['docs/skill/references/routing.md']);
  });
});
