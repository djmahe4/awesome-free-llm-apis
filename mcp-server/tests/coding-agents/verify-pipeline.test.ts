import { describe, it, expect } from 'vitest';
import { validateVerifyCommand } from '../../src/tools/coding-agents/verify-command.js';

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
