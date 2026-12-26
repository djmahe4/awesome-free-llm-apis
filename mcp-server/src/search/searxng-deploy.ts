import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SEARXNG_CONTAINER_NAME = 'searxng-awesome-free-llm';
export const SEARXNG_IMAGE = 'searxng/searxng';

// Safe zero-dependency .env loader for CLI invocation
try {
  const envPath = path.resolve(__dirname, '../../.env');
  if (existsSync(envPath)) {
    const raw = readFileSync(envPath, 'utf-8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
        if (!process.env[key]) process.env[key] = val;
      }
    }
  }
} catch {}

function isDockerAvailable(): boolean {
  const versionCheck = spawnSync('docker', ['--version'], { stdio: 'pipe' });
  if (versionCheck.error || versionCheck.status !== 0) {
    return false;
  }
  const infoCheck = spawnSync('docker', ['info'], { stdio: 'pipe' });
  if (infoCheck.error || infoCheck.status !== 0) {
    return false;
  }
  return true;
}

/**
 * Checks whether a SearXNG instance responds cleanly on /healthz or /search?format=json.
 */
export async function isSearxngHealthy(
  baseUrl = process.env.SEARXNG_BASE_URL || process.env.SEARXNG_URL || 'http://localhost:8080',
  timeoutMs = 2500
): Promise<boolean> {
  const normalized = baseUrl.replace(/\/$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${normalized}/healthz`, {
      signal: controller.signal,
      headers: { Accept: 'text/plain, application/json' },
    });
    if (res.ok) return true;
    const searchRes = await fetch(`${normalized}/search?q=ping&format=json`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    return searchRes.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks if Docker is available on host, ensures `searxng/searxng` image exists locally
 * (skipping pull unless `SEARXNG_FORCE_PULL === 'true'`), and ensures the persistent
 * SearXNG container is running on the port specified by SEARXNG_BASE_URL/SEARXNG_URL (default: 8080).
 * If Docker is unavailable or daemon is inactive, skips cleanly and returns false.
 */
export function ensureSearxngContainer(): boolean {
  if (!isDockerAvailable()) {
    console.error('[SearXNG Docker] Docker CLI or daemon not available/active; skipping SearXNG Docker deployment.');
    return false;
  }

  try {
    const rawUrl = process.env.SEARXNG_BASE_URL || process.env.SEARXNG_URL || 'http://localhost:8080';
    let port = 8080;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.port) port = parseInt(parsed.port, 10);
    } catch {}

    const containerName = SEARXNG_CONTAINER_NAME;

    // Inspect existing container before recreating
    const inspectFormat =
      '{{.State.Running}}|{{.HostConfig.RestartPolicy.Name}}|{{range (index .NetworkSettings.Ports "8080/tcp")}}{{.HostPort}}{{end}}|{{range .Mounts}}{{if eq .Destination "/etc/searxng/settings.yml"}}{{.Source}}{{end}}{{end}}';
    const inspectResult = spawnSync(
      'docker',
      ['inspect', '-f', inspectFormat, containerName],
      { stdio: 'pipe', encoding: 'utf-8' }
    );
    const searxngDir = path.resolve(process.cwd(), 'scratch/searxng-config');
    const settingsPath = path.resolve(searxngDir, 'settings.yml');
    const normalizedSettingsPath = settingsPath.replace(/\\/g, '/');

    if (!inspectResult.error && inspectResult.status === 0) {
      const rawInspect = String(inspectResult.stdout || '').trim();
      const [runningRaw, restartPolicyRaw = '', hostPortRaw = '', mountSourceRaw = ''] = rawInspect.split('|');
      const state = runningRaw.trim().toLowerCase();
      const restartPolicy = restartPolicyRaw.trim();
      const hostPort = hostPortRaw.trim();
      const mountSource = mountSourceRaw.trim().replace(/\\/g, '/');
      const configMatches =
        restartPolicy === 'unless-stopped' &&
        hostPort === String(port) &&
        (!mountSource || mountSource.toLowerCase() === normalizedSettingsPath.toLowerCase());

      if (state === 'true' && configMatches) {
        console.error(`[SearXNG Docker] Container ${containerName} is already running with matching config.`);
        return true;
      }
      if (state === 'false' && configMatches) {
        const startResult = spawnSync('docker', ['start', containerName], { stdio: 'pipe' });
        if (!startResult.error && startResult.status === 0) {
          console.error(`[SearXNG Docker] Started existing container ${containerName}.`);
          return true;
        }
      }
      if (!configMatches) {
        console.error(
          `[SearXNG Docker] Container ${containerName} config mismatch (restart=${restartPolicy || 'none'}, port=${hostPort || 'none'}); recreating.`
        );
      }
    }

    mkdirSync(searxngDir, { recursive: true });

    const generatedSecretKey = crypto.randomBytes(32).toString('hex');
    const settingsContent = `use_default_settings: true
server:
  bind_address: "0.0.0.0"
  secret_key: "${generatedSecretKey}"
  limiter: false
search:
  safe_search: 0
  autocomplete: ""
  formats:
    - html
    - json
`;

    writeFileSync(settingsPath, settingsContent, 'utf-8');
    console.error(`[SearXNG Docker] Updated settings.yml with json format enabled at ${settingsPath}`);

    // Remove stale container only if we are recreating
    if (!inspectResult.error && inspectResult.status === 0) {
      spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
    }

    // Skip docker pull if image exists locally unless SEARXNG_FORCE_PULL === 'true'
    const forcePull = process.env.SEARXNG_FORCE_PULL === 'true';
    const imageInspect = spawnSync('docker', ['image', 'inspect', SEARXNG_IMAGE], { stdio: 'pipe' });
    const hasLocalImage = !imageInspect.error && imageInspect.status === 0;

    if (forcePull || !hasLocalImage) {
      console.error(`[SearXNG Docker] Pulling ${SEARXNG_IMAGE} image...`);
      const pullResult = spawnSync('docker', ['pull', SEARXNG_IMAGE], { stdio: 'inherit' });
      if (pullResult.error || pullResult.status !== 0) {
        console.warn(`[SearXNG Docker] Docker pull failed (exit code ${pullResult.status}):`, pullResult.error?.message || 'Docker pull error');
        return false;
      }
    } else {
      console.error(`[SearXNG Docker] Using local ${SEARXNG_IMAGE} image (set SEARXNG_FORCE_PULL=true to refresh).`);
    }

    console.error(`[SearXNG Docker] Deploying background SearXNG container on port ${port} with JSON enabled...`);
    const runResult = spawnSync('docker', [
      'run', '-d',
      '--restart', 'unless-stopped',
      '--name', containerName,
      '-v', `${normalizedSettingsPath}:/etc/searxng/settings.yml`,
      '-p', `127.0.0.1:${port}:8080`,
      SEARXNG_IMAGE
    ], { stdio: 'inherit' });

    if (runResult.error || runResult.status !== 0) {
      console.warn(`[SearXNG Docker] Docker run failed (exit code ${runResult.status}):`, runResult.error?.message || 'Docker run error');
      return false;
    }

    console.error(`[SearXNG Docker] Successfully deployed SearXNG on http://localhost:${port}`);
    return true;
  } catch (err: any) {
    console.warn('[SearXNG Docker] Deployment warning:', err?.message || String(err));
    return false;
  }
}

let inFlightEnsure: Promise<boolean> | null = null;

/**
 * Single-flight async helper that checks SearXNG health and lazily starts the container once.
 */
export async function ensureSearxngRunningAsync(
  baseUrl = process.env.SEARXNG_BASE_URL || process.env.SEARXNG_URL || 'http://localhost:8080'
): Promise<boolean> {
  if (inFlightEnsure) {
    return inFlightEnsure;
  }

  inFlightEnsure = (async () => {
    try {
      if (await isSearxngHealthy(baseUrl)) {
        return true;
      }
      const started = ensureSearxngContainer();
      if (!started) {
        return false;
      }
      // Wait briefly for container to come up
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        if (await isSearxngHealthy(baseUrl, 2000)) {
          return true;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      return false;
    } finally {
      inFlightEnsure = null;
    }
  })();

  return inFlightEnsure;
}

// Auto-run if executed directly via node
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('searxng-deploy.ts') || process.argv[1]?.endsWith('searxng-deploy.js')) {
  ensureSearxngContainer();
}
