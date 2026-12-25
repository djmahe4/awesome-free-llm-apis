import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const mcpDir = path.resolve(__dirname, '..');

describe('verify-precommit skill curl & package.json script checks', () => {
  it('ensures no docs/skill/bundles/*/SKILL.md /api/tool example uses "args" instead of "params"', () => {
    const bundlesDir = path.join(mcpDir, 'docs', 'skill', 'bundles');
    const offenders: string[] = [];
    for (const entry of fs.readdirSync(bundlesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(bundlesDir, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillFile)) continue;
      const content = fs.readFileSync(skillFile, 'utf-8');
      if (content.includes('/api/tool') && /"args"\s*:/.test(content)) {
        offenders.push(entry.name);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('ensures no new non-dist package.json script targets are missing on disk', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(mcpDir, 'package.json'), 'utf-8')) as {
      scripts?: Record<string, string>;
    };
    const knownMissing = new Set([
      'smoke-test:searxng -> scripts/verification/searxng-smoke-test.ts',
      'samples -> benchmarks/generate-live-samples.ts',
      'smoke:media -> scripts/smoke/test_media_modalities_smoke.ts',
    ]);
    const missing: string[] = [];
    for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
      const match = cmd.match(/\b(?:tsx|node)\s+(?:--[^\s]+\s+)*([A-Za-z0-9_./-]+\.(?:ts|js|mjs|cjs))\b/);
      if (!match) continue;
      const target = match[1];
      if (target.startsWith('dist/')) continue;
      if (!fs.existsSync(path.join(mcpDir, target))) {
        const entry = `${name} -> ${target}`;
        if (!knownMissing.has(entry)) missing.push(entry);
      }
    }
    expect(missing).toEqual([]);
  });

  it('contains both new checks in scripts/verification/verify-precommit.ts', () => {
    const script = fs.readFileSync(
      path.join(mcpDir, 'scripts', 'verification', 'verify-precommit.ts'),
      'utf-8',
    );
    expect(script).toContain('bundles');
    expect(script).toContain('/api/tool');
    expect(script).toContain('package.json');
  });
});
