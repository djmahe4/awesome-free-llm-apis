/**
 * Environment readiness checks for optional local accelerators (`laya` Ollama model
 * and `grep-ast` CLI). Never throws or blocks build/dashboard startup; prints
 * actionable warnings describing degraded behavior when missing.
 */
import { spawnSync } from 'node:child_process';

const LAYA_MODEL = 'laya:421m-typed-decisions-bf16';

export interface EnvCheckResult {
  ollamaAvailable: boolean;
  layaInstalled: boolean;
  grepAstAvailable: boolean;
  warnings: string[];
}

export function checkOptionalLocalTools(log: (msg: string) => void = console.warn): EnvCheckResult {
  const warnings: string[] = [];
  let ollamaAvailable = false;
  let layaInstalled = false;
  let grepAstAvailable = false;

  // 1. Check Ollama + Laya typed-decision model
  try {
    const res = spawnSync('ollama', ['list'], { encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
    if (!res.error && res.status === 0) {
      ollamaAvailable = true;
      const out = String(res.stdout || '').toLowerCase();
      layaInstalled = out.includes('laya');
      if (!layaInstalled) {
        const msg = `[env-check] Warning: Ollama model "${LAYA_MODEL}" not installed. DecisionRouterMiddleware will fall back to heuristic routing (no local typed decisions). Run: ollama pull ${LAYA_MODEL}`;
        warnings.push(msg);
        log(msg);
      }
    } else {
      const msg = `[env-check] Warning: Ollama CLI not available or daemon stopped. "${LAYA_MODEL}" cannot be used for local DecisionRouterMiddleware routing; falling back to heuristic routing.`;
      warnings.push(msg);
      log(msg);
    }
  } catch {
    const msg = `[env-check] Warning: Ollama check failed. "${LAYA_MODEL}" unavailable for local DecisionRouterMiddleware routing.`;
    warnings.push(msg);
    log(msg);
  }

  // 2. Check grep-ast availability
  try {
    const res = spawnSync('grep-ast', ['--version'], { encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
    if (!res.error && res.status === 0) {
      grepAstAvailable = true;
    } else {
      const pyRes = spawnSync('python', ['-m', 'grep_ast', '--version'], { encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
      if (!pyRes.error && pyRes.status === 0) {
        grepAstAvailable = true;
      }
    }
  } catch {
    grepAstAvailable = false;
  }

  if (!grepAstAvailable) {
    const msg = '[env-check] Warning: grep-ast not found in PATH or Python environment. AST-aware context search will degrade to plain text/regex fallback. Run: pip install grep-ast';
    warnings.push(msg);
    log(msg);
  }

  return { ollamaAvailable, layaInstalled, grepAstAvailable, warnings };
}
