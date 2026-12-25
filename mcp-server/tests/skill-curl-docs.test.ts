import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const mcpDir = path.resolve(__dirname, '..');

describe('Skill curl debugging docs', () => {
  it('defines dashboard-curl-debugging.md with Bash/PowerShell PORT grep and diagnostic routes', () => {
    const refPath = path.join(mcpDir, 'docs', 'skill', 'references', 'dashboard-curl-debugging.md');
    expect(fs.existsSync(refPath)).toBe(true);
    const content = fs.readFileSync(refPath, 'utf-8');

    expect(content).toContain('grep');
    expect(content).toContain('Select-String');
    expect(content).toContain('{"tool":');
    expect(content).toContain('"params"');

    const routes = [
      '/api/token-stats',
      '/api/provider-stats',
      '/api/search-provider-stats',
      '/api/search-logs',
      '/api/validate-provider',
      '/api/harness/runs',
      '/api/steering_eval',
      '/api/tool-docs/:name',
      '/api/wiki/*',
    ];
    for (const route of routes) {
      expect(content).toContain(route);
    }
    expect(content).toContain('PQC lease');
  });

  it('links dashboard-curl-debugging.md from docs/skill/SKILL.md', () => {
    const skillPath = path.join(mcpDir, 'docs', 'skill', 'SKILL.md');
    const content = fs.readFileSync(skillPath, 'utf-8');
    expect(content).toContain('references/dashboard-curl-debugging.md');
  });

  it('uses GET /api/harness/runs in agent_harness bundle and {"tool","params"} in manage_memory bundle', () => {
    const harnessSkill = fs.readFileSync(
      path.join(mcpDir, 'docs', 'skill', 'bundles', 'agent_harness', 'SKILL.md'),
      'utf-8',
    );
    expect(harnessSkill).toContain('/api/harness/runs');
    expect(harnessSkill).not.toMatch(/"args"\s*:/);

    const memorySkill = fs.readFileSync(
      path.join(mcpDir, 'docs', 'skill', 'bundles', 'manage_memory', 'SKILL.md'),
      'utf-8',
    );
    expect(memorySkill).toContain('"tool":"manage_memory"');
    expect(memorySkill).toContain('"params":');
    expect(memorySkill).not.toMatch(/"args"\s*:/);
  });
});
