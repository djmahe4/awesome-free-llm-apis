import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyLineEdits } from '../../src/tools/coding-agents/rewrite.js';
import { CodingAgentsHandler } from '../../src/tools/coding-agents/pipeline.js';

describe('applyLineEdits (deterministic sed / line-slice)', () => {
  it('replaces a line slice when assertStartsWith matches', () => {
    const src = ['def test_a():', '    assert r.status == R.OK', '    # old', '    pass'].join('\n');
    const res = applyLineEdits(src, [
      { startLine: 2, endLine: 3, assertStartsWith: 'assert r.status', replace: '    assert r.status == R.REFUSED' },
    ]);
    expect(res.errors).toEqual([]);
    expect(res.appliedCount).toBe(1);
    expect(res.content).toBe(['def test_a():', '    assert r.status == R.REFUSED', '    pass'].join('\n'));
  });

  it('fails fast when assertStartsWith mismatches', () => {
    const src = ['line 1', 'line 2'].join('\n');
    const res = applyLineEdits(src, [{ startLine: 2, assertStartsWith: 'assert r.status', replace: 'x' }]);
    expect(res.appliedCount).toBe(0);
    expect(res.errors[0]).toMatch(/assertion failed at L2/);
  });

  it('supports sed-style regex replaceAll', () => {
    const src = 'x = _replace if False else 1\ny = _replace if False else 2\n';
    const res = applyLineEdits(src, [
      { pattern: '_replace if False else ', replace: '', isRegex: false, replaceAll: true },
    ]);
    expect(res.errors).toEqual([]);
    expect(res.content).toBe('x = 1\ny = 2\n');
  });
});

describe('multi-lang CodingAgentsHandler + lineEdits + verifySteps smoke', () => {
  it('applies deterministic lineEdits to Python + JS files and runs verifySteps', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ca-multilang-'));
    const pyFile = path.join(tmp, 'app.py');
    const jsFile = path.join(tmp, 'app.js');
    await fs.writeFile(pyFile, 'def greet():\n    return "old" # _replace if False\n', 'utf8');
    await fs.writeFile(jsFile, 'export function greet() {\n  return "old";\n}\n', 'utf8');

    const res = await CodingAgentsHandler({
      goal: 'Update greet in app.py and app.js',
      workspaceRoot: tmp,
      targetFiles: ['app.py', 'app.js'],
      dryRun: false,
      resolve: { action: 'apply' },
      review: false,
      lineEdits: [
        { file: 'app.py', startLine: 2, endLine: 2, assertStartsWith: 'return "old"', replace: '    return "new"' },
        { file: 'app.js', pattern: 'return "old";', replace: 'return "new";' },
      ],
      verifySteps: [
        { label: 'py-absent', invariant: { file: 'app.py', pattern: '_replace if False', maxMatches: 0 } },
        { label: 'py-syntax', command: 'python -m py_compile app.py' },
        { label: 'js-syntax', command: 'node --check app.js' },
      ],
    });

    expect(res.applied).toBe(true);
    expect(res.verification?.ok).toBe(true);
    expect(await fs.readFile(pyFile, 'utf8')).toContain('return "new"');
    expect(await fs.readFile(jsFile, 'utf8')).toContain('return "new"');
    await fs.rm(tmp, { recursive: true, force: true });
  }, 30000);
});
