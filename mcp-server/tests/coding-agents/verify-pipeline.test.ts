import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateVerifyCommand, runVerifyPipeline } from '../../src/tools/coding-agents/verify-command.js';
import type { CodingAgentsInput } from '../../src/tools/coding-agents/types.js';

describe('validateVerifyCommand with uv', () => {
  it('accepts uv run python -m pytest without shell chars', () => {
    const res = validateVerifyCommand(
      'uv run --project . --extra dev python -m pytest tests/test_a.py -q -p no:cacheprovider -rsx',
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.exe).toBe('uv');
      expect(res.args).toContain('pytest');
    }
  });

  it('rejects uv with python -c inline code', () => {
    const res = validateVerifyCommand('uv run python -c import_os');
    expect(res.ok).toBe(false);
  });

  it('rejects shell pipes and chaining in single verifyCommand', () => {
    const res = validateVerifyCommand('pytest tests/ | grep FAILED');
    expect(res.ok).toBe(false);
  });
});

describe('runVerifyPipeline', () => {
  it('enforces invariant maxMatches=0 (grep -c equivalent) and writes JSONL log', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ca-verify-'));
    const target = path.join(tmp, 'sample.py');
    await fs.writeFile(target, 'assert True\n# _replace if False\n', 'utf8');

    const failRes = await runVerifyPipeline(
      [{ label: 'no-replace-if-false', invariant: { file: 'sample.py', pattern: '_replace if False', maxMatches: 0 } }],
      tmp,
      { logDir: path.join(tmp, 'logs') },
    );
    expect(failRes.ok).toBe(false);
    expect(failRes.steps[0].invariantMatches).toBe(1);
    expect(failRes.logFilePath).toBeTruthy();

    await fs.writeFile(target, 'assert True\n', 'utf8');
    const passRes = await runVerifyPipeline(
      [{ label: 'no-replace-if-false', invariant: { file: 'sample.py', pattern: '_replace if False', maxMatches: 0 } }],
      tmp,
      { logDir: path.join(tmp, 'logs') },
    );
    expect(passRes.ok).toBe(true);
    expect(passRes.steps[0].invariantMatches).toBe(0);
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('rejects cwd escaping workspaceRoot', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ca-verify-cwd-'));
    const res = await runVerifyPipeline(
      [{ label: 'escape', cwd: '../../etc', invariant: { file: 'x.py', pattern: 'a' } }],
      tmp,
    );
    expect(res.ok).toBe(false);
    expect(res.steps[0].reason).toMatch(/outside workspaceRoot/i);
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('CodingAgentsInput accepts verifySteps', () => {
    const input: CodingAgentsInput = {
      goal: 'check verifySteps contract',
      verifySteps: [
        { label: 'no-todo', invariant: { file: 'a.py', pattern: 'TODO', maxMatches: 0 } },
      ],
    };
    expect(input.verifySteps).toHaveLength(1);
    expect(input.verifySteps?.[0].label).toBe('no-todo');
  });

  it('handles invalid outputFilterRegex gracefully as a failed step without throwing', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ca-verify-re-'));
    const res = await runVerifyPipeline(
      [{ label: 'bad-re', command: 'node --version', outputFilterRegex: '[unclosed' }],
      tmp,
    );
    expect(res.ok).toBe(false);
    expect(res.steps[0].reason).toMatch(/invalid outputFilterRegex/i);
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('handles invalid invariant.pattern gracefully as a failed step without throwing', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ca-verify-inv-re-'));
    await fs.writeFile(path.join(tmp, 'a.py'), 'x = 1\n', 'utf8');
    const res = await runVerifyPipeline(
      [{ label: 'bad-inv-re', invariant: { file: 'a.py', pattern: '[unclosed', maxMatches: 0 } }],
      tmp,
    );
    expect(res.ok).toBe(false);
    expect(res.steps[0].reason).toMatch(/invalid invariant\.pattern/i);
    await fs.rm(tmp, { recursive: true, force: true });
  });
});
