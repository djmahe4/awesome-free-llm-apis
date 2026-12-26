import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const spawnSyncMock = vi.fn();

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawnSync: (...args: unknown[]) => spawnSyncMock(...args),
  };
});

import {
  ensureSearxngContainer,
  isSearxngHealthy,
  ensureSearxngRunningAsync,
  SEARXNG_CONTAINER_NAME,
  SEARXNG_IMAGE,
} from '../src/search/searxng-deploy.js';

describe('searxng-deploy', () => {
  const originalFetch = globalThis.fetch;
  const originalForcePull = process.env.SEARXNG_FORCE_PULL;
  const originalBaseUrl = process.env.SEARXNG_BASE_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.SEARXNG_FORCE_PULL;
    delete process.env.SEARXNG_BASE_URL;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalForcePull === undefined) {
      delete process.env.SEARXNG_FORCE_PULL;
    } else {
      process.env.SEARXNG_FORCE_PULL = originalForcePull;
    }
    if (originalBaseUrl === undefined) {
      delete process.env.SEARXNG_BASE_URL;
    } else {
      process.env.SEARXNG_BASE_URL = originalBaseUrl;
    }
  });

  it('returns false when docker info exits non-zero', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === 'docker' && args[0] === '--version') return { status: 0, error: undefined };
      if (cmd === 'docker' && args[0] === 'info') return { status: 1, error: undefined };
      return { status: 0, error: undefined };
    });

    expect(ensureSearxngContainer()).toBe(false);
    expect(spawnSyncMock).not.toHaveBeenCalledWith('docker', expect.arrayContaining(['run']), expect.anything());
  });

  it('reuses already running container when port and restart policy match', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === 'docker' && args[0] === '--version') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'info') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'inspect') {
        return { status: 0, stdout: 'true|unless-stopped|8080|\n' };
      }
      return { status: 0 };
    });

    expect(ensureSearxngContainer()).toBe(true);
    expect(spawnSyncMock).not.toHaveBeenCalledWith('docker', ['rm', '-f', SEARXNG_CONTAINER_NAME], expect.anything());
    expect(spawnSyncMock).not.toHaveBeenCalledWith('docker', ['pull', SEARXNG_IMAGE], expect.anything());
  });

  it('starts stopped existing container when config matches', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === 'docker' && args[0] === '--version') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'info') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'inspect') {
        return { status: 0, stdout: 'false|unless-stopped|8080|\n' };
      }
      if (cmd === 'docker' && args[0] === 'start') return { status: 0 };
      return { status: 0 };
    });

    expect(ensureSearxngContainer()).toBe(true);
    expect(spawnSyncMock).toHaveBeenCalledWith('docker', ['start', SEARXNG_CONTAINER_NAME], expect.anything());
    expect(spawnSyncMock).not.toHaveBeenCalledWith('docker', ['rm', '-f', SEARXNG_CONTAINER_NAME], expect.anything());
  });

  it('recreates container when restart policy or port mismatches', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === 'docker' && args[0] === '--version') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'info') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'inspect') {
        return { status: 0, stdout: 'true|no|9999|\n' };
      }
      if (cmd === 'docker' && args[0] === 'image' && args[1] === 'inspect') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'rm') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'run') return { status: 0 };
      return { status: 0 };
    });

    expect(ensureSearxngContainer()).toBe(true);
    expect(spawnSyncMock).toHaveBeenCalledWith('docker', ['rm', '-f', SEARXNG_CONTAINER_NAME], expect.anything());
    expect(spawnSyncMock).toHaveBeenCalledWith(
      'docker',
      expect.arrayContaining(['run', '-d', '--restart', 'unless-stopped', '--name', SEARXNG_CONTAINER_NAME]),
      expect.anything()
    );
  });

  it('skips docker pull if local image exists, writes settings.yml, and uses --restart unless-stopped', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === 'docker' && args[0] === '--version') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'info') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'inspect') return { status: 1, stdout: '' };
      if (cmd === 'docker' && args[0] === 'image' && args[1] === 'inspect') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'run') return { status: 0 };
      return { status: 0 };
    });

    expect(ensureSearxngContainer()).toBe(true);
    expect(spawnSyncMock).not.toHaveBeenCalledWith('docker', ['pull', SEARXNG_IMAGE], expect.anything());
    const settingsPath = path.resolve(process.cwd(), 'scratch/searxng-config/settings.yml');
    expect(existsSync(settingsPath)).toBe(true);
    expect(readFileSync(settingsPath, 'utf-8')).toContain('- json');
    const runCall = spawnSyncMock.mock.calls.find(
      (c) => c[0] === 'docker' && Array.isArray(c[1]) && c[1][0] === 'run'
    );
    expect(runCall).toBeTruthy();
    expect(runCall![1]).toContain('--restart');
    expect(runCall![1]).toContain('unless-stopped');
  });

  it('pulls image when missing locally', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === 'docker' && args[0] === '--version') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'info') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'inspect') return { status: 1, stdout: '' };
      if (cmd === 'docker' && args[0] === 'image' && args[1] === 'inspect') return { status: 1 };
      if (cmd === 'docker' && args[0] === 'pull') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'run') return { status: 0 };
      return { status: 0 };
    });

    expect(ensureSearxngContainer()).toBe(true);
    expect(spawnSyncMock).toHaveBeenCalledWith('docker', ['pull', SEARXNG_IMAGE], expect.anything());
  });

  it('returns false when docker pull fails', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (cmd === 'docker' && args[0] === '--version') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'info') return { status: 0 };
      if (cmd === 'docker' && args[0] === 'inspect') return { status: 1, stdout: '' };
      if (cmd === 'docker' && args[0] === 'image' && args[1] === 'inspect') return { status: 1 };
      if (cmd === 'docker' && args[0] === 'pull') return { status: 1, error: new Error('network down') };
      return { status: 0 };
    });

    expect(ensureSearxngContainer()).toBe(false);
    expect(spawnSyncMock).not.toHaveBeenCalledWith('docker', expect.arrayContaining(['run']), expect.anything());
  });

  it('isSearxngHealthy returns true on 200 and false on network error', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce({ ok: true }) as any;
    expect(await isSearxngHealthy('http://localhost:8080', 500)).toBe(true);

    globalThis.fetch = vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) as any;
    expect(await isSearxngHealthy('http://localhost:8080', 500)).toBe(false);
  });

  it('ensureSearxngRunningAsync is single-flight and skips docker when healthy', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true }) as any;
    const [a, b] = await Promise.all([
      ensureSearxngRunningAsync('http://localhost:8080'),
      ensureSearxngRunningAsync('http://localhost:8080'),
    ]);
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });
});
