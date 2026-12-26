import { loadCodingAgentsSettings, isSkippedTest } from './settings.js';
import { spawn, spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { withApiTrap } from './api-trap.js';
import { caTrace } from './trace.js';

/**
 * Behavioural gate for coding_agents: a caller-supplied check (normally a test run) that must still
 * pass after an edit. A compiler can say the code is well-formed; only a check can say it is right
 * (a model-written isPrivateIPv4 compiled cleanly, was applied, and was wrong in four places).
 *
 * The command comes from a tool call, so it is validated hard and never goes through a shell
 * interpreter: only known runners, no shell metacharacters or quotes, no inline-code flags.
 */

const ALLOWED_EXECUTABLES = new Set([
  'npx', 'npm', 'pnpm', 'yarn', 'node', 'pytest', 'python', 'python3', 'uv', 'go', 'cargo', 'rustc', 'dotnet', 'mvn', 'gradle', 'make',
]);
const INTERPRETERS = new Set(['node', 'python', 'python3']);
const RUNNER_SHELL_FLAGS = new Set(['-c', '--call']);
const NODE_INLINE_FLAGS = new Set(['-e', '--eval', '-p', '--print', '-c', '--command', '--exec']);
const PYTHON_INLINE_FLAGS = new Set(['-c', '--command']);
const SHELL_CHARS = /[;&|<>`$(){}\\\n\r"'*?~!#]/;

export type VerifyValidation = { ok: true; exe: string; args: string[] } | { ok: false; reason: string };

export function validateVerifyCommand(command: string): VerifyValidation {
  const text = String(command ?? '').trim();
  if (!text) return { ok: false, reason: 'verifyCommand is empty' };
  if (text.length > 300) return { ok: false, reason: 'verifyCommand is longer than 300 characters' };
  if (SHELL_CHARS.test(text)) return { ok: false, reason: 'verifyCommand may not contain shell metacharacters or quotes' };
  const [exe, ...args] = text.split(/\s+/);
  if (!ALLOWED_EXECUTABLES.has(exe)) {
    return { ok: false, reason: `verifyCommand must start with one of: ${[...ALLOWED_EXECUTABLES].join(', ')}` };
  }
  let interpreter = exe;
  if (exe === 'npx' || exe === 'npm' || exe === 'pnpm' || exe === 'yarn' || exe === 'uv') {
    const i = args.findIndex(a => !a.startsWith('-') && a !== 'exec' && a !== 'run' && INTERPRETERS.has(a));
    if (i !== -1) interpreter = args[i];
    const flag = args.find(a => RUNNER_SHELL_FLAGS.has(a));
    if (flag) return { ok: false, reason: `shell flag ${flag} is not allowed in verifyCommand; point it at a script or test file` };
  }
  if (interpreter === 'node') {
    const flag = args.find(a => NODE_INLINE_FLAGS.has(a));
    if (flag) return { ok: false, reason: `inline-code flag ${flag} is not allowed in verifyCommand; point it at a script or test file` };
  } else if (interpreter === 'python' || interpreter === 'python3') {
    const flag = args.find(a => PYTHON_INLINE_FLAGS.has(a));
    if (flag) return { ok: false, reason: `inline-code flag ${flag} is not allowed in verifyCommand; point it at a script or test file` };
  }
  return { ok: true, exe, args };
}

export interface VerifyRunResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  /** Last ~4 KB of combined stdout+stderr, enough to see the failing assertion. */
  outputTail: string;
  /** Names of failing cases collected across the WHOLE output (the tail only holds the last few). */
  failedCases: string[];
  durationMs: number;
  /** The command failed validation and nothing was run. */
  rejected?: boolean;
  reason?: string;
  /** Failing cases ignored because .free-llm-mcp/coding-agents.json lists them in skipFailingTests. */
  skippedFailures?: string[];
}

const TAIL_BYTES = 4096;
const MAX_FAILED_CASES = 200;

/** Failing-case name from one output line (node:test, vitest/jest, pytest, TAP), or null. */
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

export function failedCaseName(line: string): string | null {
  // Colour codes survive even with FORCE_COLOR=0 (pytest reads any FORCE_COLOR as "force colour").
  const t = line.replace(ANSI, '').trim();
  let m = t.match(/^[\u2716\u00d7\u2717x]\s+(.+?)(?:\s+\(\d+(?:\.\d+)?ms\))?$/);
  if (m && !/^failing tests:?$/i.test(m[1]) && !/^\d+ failed/i.test(m[1])) return m[1];
  // pytest summary: "FAILED tests/test_x.py::test_name - AssertionError: ..." -> the test id only
  m = t.match(/^FAILED\s+(\S+::\S+)(?:\s+-\s.*)?$/);
  if (m) return m[1];
  m = t.match(/^FAILED\s+(.+)$/);
  if (m) return m[1];
  m = t.match(/^FAIL\s+(.+)$/);
  if (m) return m[1];
  m = t.match(/^not ok\s+\d+\s*-?\s*(.+)$/);
  if (m) return m[1];
  return null;
}
const DEFAULT_TIMEOUT_MS = 120_000;

function withoutKey(env: NodeJS.ProcessEnv, key: string): NodeJS.ProcessEnv {
  const copy = { ...env };
  delete copy[key];
  return copy;
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') { try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} try { process.kill(pid, 'SIGKILL'); } catch {} }
  else { try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } }
}

/** A failed-case entry that names a whole test file (node:test, pytest) rather than one test. */
export const FILE_LEVEL_ENTRY = /[\\/]?[\w.-]+\.(test|spec)\.[cm]?[jt]sx?$|(^|[\\/])test_[\w-]+\.py$|[\w-]+_test\.(py|go)$/i;

/**
 * Known pre-failing tests from .free-llm-mcp/coding-agents.json: they do not count. A check whose only
 * failures are skipped is green. Needs at least one skipped case: a run with no parsed case names is
 * never turned green.
 */
export function applySkipList(r: VerifyRunResult, patterns: string[]): VerifyRunResult {
  if (patterns.length === 0 || r.failedCases.length === 0) return r;
  const skipped = r.failedCases.filter(c => isSkippedTest(c, patterns));
  if (skipped.length === 0) return r;
  const remaining = r.failedCases.filter(c => !skipped.includes(c));
  const real = remaining.filter(c => !FILE_LEVEL_ENTRY.test(c));
  return real.length === 0
    ? { ...r, ok: true, failedCases: [], skippedFailures: skipped }
    : { ...r, failedCases: remaining, skippedFailures: skipped };
}

export async function runVerifyCommand(
  command: string,
  cwd: string,
  opts: { timeoutMs?: number } = {},
): Promise<VerifyRunResult> {
  const v = validateVerifyCommand(command);
  if (!v.ok) return { ok: false, exitCode: null, timedOut: false, outputTail: '', failedCases: [], durationMs: 0, rejected: true, reason: v.reason };

  const timeoutMs = opts.timeoutMs ?? (parseInt(process.env.CODING_AGENTS_VERIFY_TIMEOUT_MS || '', 10) || DEFAULT_TIMEOUT_MS);
  const started = Date.now();
  // npm/npx/pnpm/yarn are .cmd shims on Windows, which spawn cannot run without a shell. The command
  // was validated above (no metacharacters, quotes or substitutions), so cmd.exe only ever sees
  // plain words.
  const useCmd = process.platform === 'win32' && /^(npx|npm|pnpm|yarn)$/.test(v.exe);
  const [file, args] = useCmd ? ['cmd.exe', ['/d', '/s', '/c', v.exe, ...v.args]] : [v.exe, v.args];

  return new Promise<VerifyRunResult>(resolve => {
    let tail = '';
    let pending = '';
    const failed: string[] = [];
    const seen = new Set<string>();
    let timedOut = false;
    const child = spawn(file, args, {
      cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      // No colour: NO_COLOR is the cross-tool convention, PY_COLORS covers pytest. FORCE_COLOR is removed
      // rather than set to 0, because pytest treats it being set at all as "force colour".
      // withApiTrap: a call to a member a built-in does not have fails with the members it does have (see api-trap.ts).
      env: withApiTrap({ ...withoutKey(process.env, 'FORCE_COLOR'), CI: '1', NO_COLOR: '1', PY_COLORS: '0' }),
    });
    const append = (d: Buffer) => {
      const text = d.toString();
      tail = (tail + text).slice(-TAIL_BYTES);
      // Scan every complete line as it streams: the tail alone only holds the last few failures.
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      if (pending.length > 2000) pending = '';
      for (const l of lines) {
        const name = failedCaseName(l);
        if (name && !seen.has(name) && failed.length < MAX_FAILED_CASES) { seen.add(name); failed.push(name); }
      }
    };
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs);
    const finish = (exitCode: number | null, extra = '') => {
      clearTimeout(timer);
      const base: VerifyRunResult = {
        ok: !timedOut && exitCode === 0,
        exitCode,
        timedOut,
        outputTail: (tail + extra).slice(-TAIL_BYTES),
        failedCases: failed,
        durationMs: Date.now() - started,
      };
      resolve(base.ok || timedOut ? base : applySkipList(base, loadCodingAgentsSettings(cwd).skipFailingTests));
    };
    child.on('error', err => finish(null, `\n[spawn error] ${err.message}`));
    child.on('close', code => finish(code));
  });
}

export interface VerifyStep {
  /** Human-readable label for logs and traces. */
  label?: string;
  /** Relative subdirectory inside workspaceRoot (replaces `cd <dir> && ...`). */
  cwd?: string;
  /** Command to run (validated by validateVerifyCommand), OR omit for an invariant-only step. */
  command?: string;
  /** In-process regex filter applied to combined output (replaces `| grep -E ...`). */
  outputFilterRegex?: string;
  /** File-level invariant check (replaces `grep -c <pattern> <file>`). */
  invariant?: {
    file: string;
    pattern: string;
    maxMatches?: number; // default 0 (must be absent)
  };
  timeoutMs?: number;
}

export interface VerifyStepLog {
  label: string;
  cwd: string;
  command?: string;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  filteredMatches?: string[];
  invariantMatches?: number;
  failedCases: string[];
  outputTail: string;
  reason?: string;
}

export interface VerifyPipelineResult {
  ok: boolean;
  steps: VerifyStepLog[];
  failedCases: string[];
  outputTail: string;
  durationMs: number;
  logFilePath?: string;
}

function isInsideRealRoot(root: string, target: string): boolean {
  const realRoot = path.resolve(root);
  let resolvedTarget = path.resolve(target);
  try {
    resolvedTarget = realpathSync(resolvedTarget);
  } catch {
    // target may not exist yet; fall back to lexical check
  }
  let resolvedRoot = realRoot;
  try {
    resolvedRoot = realpathSync(realRoot);
  } catch {
    // keep lexical root if inaccessible
  }
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveSafeCwd(workspaceRoot: string, relCwd?: string): { ok: true; cwd: string } | { ok: false; reason: string } {
  const root = path.resolve(workspaceRoot);
  if (!relCwd || relCwd === '.') return { ok: true, cwd: root };
  const target = path.resolve(root, relCwd);
  if (!isInsideRealRoot(root, target)) {
    return { ok: false, reason: `cwd "${relCwd}" resolves outside workspaceRoot` };
  }
  return { ok: true, cwd: target };
}

export async function runVerifyPipeline(
  steps: VerifyStep[],
  workspaceRoot: string,
  opts: { logDir?: string; sessionId?: string } = {},
): Promise<VerifyPipelineResult> {
  const started = Date.now();
  const logs: VerifyStepLog[] = [];
  const allFailed: string[] = [];
  let allOk = true;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const label = step.label || `step-${i + 1}`;
    const cwdCheck = resolveSafeCwd(workspaceRoot, step.cwd);
    if (!cwdCheck.ok) {
      allOk = false;
      logs.push({ label, cwd: step.cwd || '.', ok: false, exitCode: null, durationMs: 0, failedCases: [], outputTail: '', reason: cwdCheck.reason });
      caTrace('verify_step_rejected', `${label}: ${cwdCheck.reason}`);
      break;
    }

    const stepCwd = cwdCheck.cwd;
    if (step.invariant) {
      const invStart = Date.now();
      const targetPath = path.resolve(stepCwd, step.invariant.file);
      if (!isInsideRealRoot(workspaceRoot, targetPath)) {
        allOk = false;
        logs.push({ label, cwd: stepCwd, ok: false, exitCode: null, durationMs: 0, failedCases: [], outputTail: '', reason: 'invariant file outside workspaceRoot' });
        break;
      }
      let re: RegExp;
      try {
        re = new RegExp(step.invariant.pattern);
      } catch (err: any) {
        allOk = false;
        const reason = `invalid invariant.pattern: ${err.message}`;
        logs.push({ label, cwd: stepCwd, ok: false, exitCode: null, durationMs: Date.now() - invStart, failedCases: [], outputTail: err.message, reason });
        caTrace('verify_step_rejected', `${label}: ${reason}`);
        break;
      }
      let matches = 0;
      const sampleLines: string[] = [];
      try {
        const content = await fs.readFile(targetPath, 'utf8');
        const lines = content.split(/\r?\n/);
        for (let ln = 0; ln < lines.length; ln++) {
          if (re.test(lines[ln])) {
            matches++;
            if (sampleLines.length < 10) sampleLines.push(`L${ln + 1}: ${lines[ln].trim()}`);
          }
        }
      } catch (err: any) {
        allOk = false;
        logs.push({ label, cwd: stepCwd, ok: false, exitCode: null, durationMs: Date.now() - invStart, failedCases: [], outputTail: err.message, reason: `failed to read ${step.invariant.file}` });
        break;
      }
      const maxMatches = step.invariant.maxMatches ?? 0;
      const ok = matches <= maxMatches;
      if (!ok) allOk = false;
      logs.push({
        label,
        cwd: stepCwd,
        ok,
        exitCode: ok ? 0 : 1,
        durationMs: Date.now() - invStart,
        invariantMatches: matches,
        failedCases: ok ? [] : [`invariant:${label} (${matches} > ${maxMatches})`],
        outputTail: sampleLines.join('\n'),
      });
      caTrace('verify_invariant', `${label} matches=${matches} max=${maxMatches} ok=${ok}`);
      if (!ok) break;
    }

    if (step.command) {
      let filterRe: RegExp | undefined;
      if (step.outputFilterRegex) {
        try {
          filterRe = new RegExp(step.outputFilterRegex);
        } catch (err: any) {
          allOk = false;
          const reason = `invalid outputFilterRegex: ${err.message}`;
          logs.push({ label, cwd: stepCwd, command: step.command, ok: false, exitCode: null, durationMs: 0, failedCases: [], outputTail: '', reason });
          caTrace('verify_step_rejected', `${label}: ${reason}`);
          break;
        }
      }
      const res = await runVerifyCommand(step.command, stepCwd, { timeoutMs: step.timeoutMs });
      const filteredMatches = filterRe ? res.outputTail.split(/\r?\n/).filter(l => filterRe!.test(l)) : undefined;
      if (!res.ok) allOk = false;
      for (const f of res.failedCases) {
        if (!allFailed.includes(f) && allFailed.length < MAX_FAILED_CASES) allFailed.push(f);
      }
      logs.push({
        label,
        cwd: stepCwd,
        command: step.command,
        ok: res.ok,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        filteredMatches,
        failedCases: res.failedCases,
        outputTail: res.outputTail,
        reason: res.reason,
      });
      caTrace('verify_step', `${label} ok=${res.ok} exit=${res.exitCode} ms=${res.durationMs}`);
      if (!res.ok) break;
    }
  }

  let logFilePath: string | undefined;
  const logDir = opts.logDir ?? path.join(workspaceRoot, '.free-llm-mcp', 'verify-logs');
  try {
    await fs.mkdir(logDir, { recursive: true });
    logFilePath = path.join(logDir, `${opts.sessionId || 'verify'}-${Date.now()}.jsonl`);
    const lines = logs.map(l => JSON.stringify({ ts: new Date().toISOString(), ...l })).join('\n') + '\n';
    await fs.writeFile(logFilePath, lines, 'utf8');
  } catch { /* logging must not fail verification */ }

  return {
    ok: allOk,
    steps: logs,
    failedCases: allFailed,
    outputTail: logs[logs.length - 1]?.outputTail ?? '',
    durationMs: Date.now() - started,
    logFilePath,
  };
}
