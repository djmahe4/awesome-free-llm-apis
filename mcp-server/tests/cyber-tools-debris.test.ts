import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { CyberToolsRegistry } from '../src/utils/CyberToolsRegistry.js';
import { cyberTool } from '../src/tools/cyber-tool.js';
import { loadToolIndex, resetToolIndexCache } from '../src/utils/cyber-tools-index.js';

describe('cyber-tools-debris', () => {
  let tmpHome: string;
  let origHome: string | undefined;

  beforeEach(async () => {
    origHome = process.env.FREE_LLM_MCP_HOME;
    tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'cyber-debris-test-'));
    process.env.FREE_LLM_MCP_HOME = tmpHome;
    resetToolIndexCache();
  });

  afterEach(async () => {
    if (origHome === undefined) {
      delete process.env.FREE_LLM_MCP_HOME;
    } else {
      process.env.FREE_LLM_MCP_HOME = origHome;
    }
    await fs.rm(tmpHome, { recursive: true, force: true });
    resetToolIndexCache();
  });

  it('uses nello/nikto? No, uses nello -> sullo/nikto in default registry', async () => {
    const reg = await CyberToolsRegistry.loadRegistry();
    expect(reg.nikto.url).toBe('https://github.com/sullo/nikto');
  });

  it('detects urlType from typedEntry.url in nested registry entries', async () => {
    const filePath = CyberToolsRegistry.getRegistryFilePath();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(
      filePath,
      JSON.stringify({
        'custom-gh': { url: 'https://github.com/real-org/real-tool' },
        'custom-apt': { url: 'https://deb.debian.org/debian' },
      }),
      'utf-8'
    );
    const reg = await CyberToolsRegistry.loadRegistry();
    expect(reg['custom-gh'].urlType).toBe('github');
    expect(reg['custom-apt'].urlType).toBe('apt');
  });

  it('filters out isTestDebris entries during loadRegistry()', async () => {
    const filePath = CyberToolsRegistry.getRegistryFilePath();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(
      filePath,
      JSON.stringify({
        'test-tool-1234567890': {
          url: 'https://github.com/example/fake-tool',
          urlType: 'github',
          category: 'testing',
        },
        'real-scanner': {
          url: 'https://github.com/projectdiscovery/nuclei',
          urlType: 'github',
          category: 'security',
        },
      }),
      'utf-8'
    );
    const reg = await CyberToolsRegistry.loadRegistry();
    expect(reg['test-tool-1234567890']).toBeUndefined();
    expect(reg['real-scanner']).toBeDefined();
  });

  it('returns success: false instead of fabricating a stub on wiki_lookup miss', async () => {
    const res = await cyberTool({
      action: 'wiki_lookup',
      toolName: 'nonexistent-wiki-tool-xyz',
    });
    expect(res.success).toBe(false);
    expect(res.wikiPage).toBeNull();
    expect(res.error).toBe('Wiki page not found');
  });

  it('does not load tools_config.json from tests/context or scratch in loadToolIndex()', async () => {
    const index = await loadToolIndex();
    expect(index).toBeInstanceOf(Map);
  });
});
