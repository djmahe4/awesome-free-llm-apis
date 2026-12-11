import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseProbe, runProbe } from '../../src/tools/coding-agents/hypotheses.js';

describe('absent: invariant probe', () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'absent-probe-'));
    await fs.writeFile(
      path.join(tmpDir, 'sample.ts'),
      ['const ok = 1;', '// TODO: fix this', 'const bad = eval("1+1");', 'const fine = 2;'].join('\n'),
      'utf8',
    );
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('parses absent:<pattern>@<path>', () => {
    expect(parseProbe('absent:TODO@sample.ts')).toEqual({ kind: 'absent', pattern: 'TODO', path: 'sample.ts' });
    expect(parseProbe('absent:@sample.ts')).toBeNull();
    expect(parseProbe('absent:TODO@')).toBeNull();
  });

  it('confirms when pattern has 0 matches', async () => {
    const res = await runProbe('absent:FIXME@sample.ts', tmpDir);
    expect(res.status).toBe('confirmed');
    expect(res.evidence).toContain('0 matches');
  });

  it('refutes with line numbers when pattern has >0 matches', async () => {
    const res = await runProbe('absent:TODO|eval@sample.ts', tmpDir);
    expect(res.status).toBe('refuted');
    expect(res.evidence).toContain('2 match(es)');
    expect(res.evidence).toContain('L2:');
    expect(res.evidence).toContain('L3:');
  });
});
