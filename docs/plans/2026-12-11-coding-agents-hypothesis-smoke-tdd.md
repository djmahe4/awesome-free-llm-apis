# Coding Agents: Multi-Step Verify, Local-LLM Hypothesis Gate & Smoke-TDD Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Enable `coding_agents` to run multi-step verification pipelines (`uv run ... pytest`, relative `cwd` scoping, in-process regex output filtering and invariant `grepCount` checks, and structured disk logging) alongside a local-LLM-capable, hypothesis-aware smoke-test-driven development (Smoke-TDD) loop for medium-to-large workspaces.

**Architecture:** Extend `verify-command.ts` with `uv` support and a shell-free `runVerifyPipeline()` that executes ordered `VerifyStep`s (with safe `cwd` resolution inside `workspaceRoot`, in-process regex filtering/counting instead of shell pipes, and JSONL + `caTrace` logging). Update `hypothesis-model.ts` to route through local Ollama (`chatLocal`) by default (respecting `allowCloudFallback`), scale workspace file summaries beyond 60 files via `SymbolGraphCache` / directory grouping, and add `absent:` / `smoke:` probes in `hypotheses.ts` + a Smoke-TDD pre/post-edit baseline gate in `repair-loop.ts`.

**Tech Stack:** TypeScript (Node 20, ESM), Vitest, `node:child_process` (`spawn`, `shell: false`), `ollama-local.ts` (`chatLocal`, `listLocalModels`), `coding-agents/` (`verify-command.ts`, `hypotheses.ts`, `hypothesis-model.ts`, `repair-loop.ts`, `trace.ts`).

---

## Task 1: Add `uv` runner and `VerifyStep` / `VerifyPipelineResult` types to `verify-command.ts`

**Files:**
- Modify: `mcp-server/src/tools/coding-agents/verify-command.ts:14-66`
- Create: `mcp-server/tests/coding-agents/verify-pipeline.test.ts`

**Step 1: Write failing test**

```typescript
// mcp-server/tests/coding-agents/verify-pipeline.test.ts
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
```

**Step 2: Run test to verify it fails**

Run: `cd mcp-server; npx vitest run tests/coding-agents/verify-pipeline.test.ts`
Expected: FAIL — `uv` is not in `ALLOWED_EXECUTABLES`.

**Step 3: Add `uv` to `ALLOWED_EXECUTABLES` and interpreter check in `verify-command.ts`**

In `mcp-server/src/tools/coding-agents/verify-command.ts`:

```typescript
const ALLOWED_EXECUTABLES = new Set([
  'npx', 'npm', 'pnpm', 'yarn', 'node', 'pytest', 'python', 'python3', 'uv', 'go', 'cargo', 'dotnet', 'mvn', 'gradle', 'make',
]);
```

Update the interpreter detection block (lines 34-47):

```typescript
  let interpreter = exe;
  if (exe === 'npx' || exe === 'npm' || exe === 'pnpm' || exe === 'yarn' || exe === 'uv') {
    const i = args.findIndex(a => !a.startsWith('-') && a !== 'exec' && a !== 'run' && INTERPRETERS.has(a));
    if (i !== -1) interpreter = args[i];
    const flag = args.find(a => RUNNER_SHELL_FLAGS.has(a));
    if (flag) return { ok: false, reason: `shell flag ${flag} is not allowed in verifyCommand; point it at a script or test file` };
  }
```

Also export `VerifyStep` and `VerifyPipelineResult` interfaces at the bottom of `verify-command.ts`:

```typescript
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
```

**Step 4: Run test to verify it passes**

Run: `cd mcp-server; npx vitest run tests/coding-agents/verify-pipeline.test.ts`
Expected: PASS (3/3).

**Step 5: Commit**

```bash
git add mcp-server/src/tools/coding-agents/verify-command.ts mcp-server/tests/coding-agents/verify-pipeline.test.ts
git commit -m "feat(coding-agents): allow uv runner and define VerifyStep pipeline types"
```

---

## Task 2: Implement `runVerifyPipeline()` with in-process grep filter, invariant check, safe `cwd`, and JSONL logging

**Files:**
- Modify: `mcp-server/src/tools/coding-agents/verify-command.ts`
- Modify: `mcp-server/tests/coding-agents/verify-pipeline.test.ts`

**Step 1: Write failing tests for `runVerifyPipeline()`**

Append to `mcp-server/tests/coding-agents/verify-pipeline.test.ts`:

```typescript
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runVerifyPipeline } from '../../src/tools/coding-agents/verify-command.js';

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
});
```

**Step 2: Run test to verify it fails**

Run: `cd mcp-server; npx vitest run tests/coding-agents/verify-pipeline.test.ts`
Expected: FAIL — `runVerifyPipeline` is not exported.

**Step 3: Implement `runVerifyPipeline()` in `verify-command.ts`**

Add imports `fs` (`node:fs/promises`), `path` (`node:path`), and `caTrace` (`./trace.js`) to `verify-command.ts`, then implement:

```typescript
function resolveSafeCwd(workspaceRoot: string, relCwd?: string): { ok: true; cwd: string } | { ok: false; reason: string } {
  const root = path.resolve(workspaceRoot);
  if (!relCwd || relCwd === '.') return { ok: true, cwd: root };
  const target = path.resolve(root, relCwd);
  const rel = path.relative(root, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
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
      const rel = path.relative(path.resolve(workspaceRoot), targetPath);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        allOk = false;
        logs.push({ label, cwd: stepCwd, ok: false, exitCode: null, durationMs: 0, failedCases: [], outputTail: '', reason: 'invariant file outside workspaceRoot' });
        break;
      }
      let matches = 0;
      let sampleLines: string[] = [];
      try {
        const content = await fs.readFile(targetPath, 'utf8');
        const re = new RegExp(step.invariant.pattern);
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
      const res = await runVerifyCommand(step.command, stepCwd, { timeoutMs: step.timeoutMs });
      let filteredMatches: string[] | undefined;
      if (step.outputFilterRegex) {
        const re = new RegExp(step.outputFilterRegex);
        filteredMatches = res.outputTail.split(/\r?\n/).filter(l => re.test(l));
      }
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
```

**Step 4: Run tests to verify they pass**

Run: `cd mcp-server; npx vitest run tests/coding-agents/verify-pipeline.test.ts`
Expected: PASS (5/5).

**Step 5: Commit**

```bash
git add mcp-server/src/tools/coding-agents/verify-command.ts mcp-server/tests/coding-agents/verify-pipeline.test.ts
git commit -m "feat(coding-agents): add runVerifyPipeline with in-process grep, invariant check, and JSONL logs"
```

---

## Task 3: Wire `verifySteps` into `CodingAgentsInput` & `pipeline.ts`

**Files:**
- Modify: `mcp-server/src/tools/coding-agents/types.ts:106-115`
- Modify: `mcp-server/src/tools/coding-agents/pipeline.ts` (where `verifyCommand` is evaluated)
- Modify: `mcp-server/tests/coding-agents/verify-pipeline.test.ts`

**Step 1: Write failing test**

Add a type/contract check in `mcp-server/tests/coding-agents/verify-pipeline.test.ts` confirming `CodingAgentsInput` accepts `verifySteps`.

**Step 2: Add `verifySteps?: VerifyStep[]` and `verifyLogPath?: string` to `types.ts`**

In `mcp-server/src/tools/coding-agents/types.ts`:

```typescript
import type { VerifyStep } from './verify-command.js';
// Inside CodingAgentsInput:
  /** Ordered verification steps (subproject cwd, invariant grep checks, and uv/pytest commands) with JSONL logging. */
  verifySteps?: VerifyStep[];
```

And in `CodingAgentsResult.verification` (or top-level `CodingAgentsResult`), add `logFilePath?: string`.

**Step 3: Wire `runVerifyPipeline` in `pipeline.ts`**

Locate where `verifyCommand` is run in `pipeline.ts` (before and after apply) and dispatch to `runVerifyPipeline(input.verifySteps, resolvedRoot, { sessionId })` when `input.verifySteps?.length` is provided, falling back to `runVerifyCommand` otherwise.

**Step 4: Run Vitest + `tsc`**

Run: `cd mcp-server; npx vitest run tests/coding-agents/verify-pipeline.test.ts && npx tsc -p tsconfig.build.json --noEmit`
Expected: PASS, 0 TS errors.

**Step 5: Commit**

```bash
git add mcp-server/src/tools/coding-agents/types.ts mcp-server/src/tools/coding-agents/pipeline.ts mcp-server/tests/coding-agents/verify-pipeline.test.ts
git commit -m "feat(coding-agents): wire verifySteps pipeline into CodingAgentsInput and pipeline"
```

---

## Task 4: Make `hypothesis-model.ts` local-LLM-first + medium/large-scale file summarization

**Files:**
- Modify: `mcp-server/src/tools/coding-agents/hypothesis-model.ts:1-91`
- Modify: `mcp-server/src/tools/coding-agents/pipeline.ts` (pass `allowCloudFallback`, `model`, `workspaceRoot`)
- Create: `mcp-server/tests/coding-agents/hypothesis-local-llm.test.ts`

**Step 1: Write failing test**

```typescript
// mcp-server/tests/coding-agents/hypothesis-local-llm.test.ts
import { describe, it, expect, vi } from 'vitest';
import { summarizeWorkspaceFiles, modelProposer } from '../../src/tools/coding-agents/hypothesis-model.js';

describe('hypothesis-model scale & local-first routing', () => {
  it('summarizes >60 files by directory buckets instead of truncating blindly', () => {
    const files = Array.from({ length: 180 }, (_, i) => `src/mod${i % 6}/file${i}.ts`);
    const summary = summarizeWorkspaceFiles(files, 80);
    expect(summary).toContain('src/mod0/');
    expect(summary).toContain('src/mod5/');
    expect(summary).toContain('180 total');
  });

  it('uses injected local/custom llm without calling cloud when allowCloudFallback=false', async () => {
    const fakeLlm = vi.fn().mockResolvedValue({
      choices: [{ message: { content: '[{"claim":"a.ts exists","probe":"file:a.ts"}]' } }],
    });
    const propose = modelProposer('/tmp/ws', 'sess-1', fakeLlm);
    const out = await propose({ goal: 'fix bug', files: ['a.ts'], derived: [] });
    expect(out).toHaveLength(1);
    expect(out[0].probe).toBe('file:a.ts');
  });
});
```

**Step 2: Run test to verify it fails**

Run: `cd mcp-server; npx vitest run tests/coding-agents/hypothesis-local-llm.test.ts`
Expected: FAIL — `summarizeWorkspaceFiles` not exported.

**Step 3: Implement `defaultLocalOrCloudLlm` and `summarizeWorkspaceFiles` in `hypothesis-model.ts`**

1. Add `summarizeWorkspaceFiles(files: string[], maxEntries = 80): string`:
   - If `files.length <= maxEntries`, list all.
   - Otherwise group by top-2 directory segments (`src/mod0/`), show count + sample files per bucket so every module in a 200+ file repo is represented in the prompt.
2. Add `localFirstLlm(opts: { allowCloudFallback?: boolean; model?: string; workspaceRoot: string; sessionId: string }): Promise<Llm>`:
   - Calls `listLocalModels()` + `codeEditCandidates(models, opts.model)` + `chatLocal(...)` first.
   - Only falls back to `useFreeLLM` if no local model is available **and** `opts.allowCloudFallback === true`.
   - If no local model and `allowCloudFallback` is false, throws/returns empty gracefully so `hypothesisModel` never silently leaks code off-machine.
3. Update `modelProposer` and `modelReviser` signatures to accept `{ allowCloudFallback?: boolean; model?: string }` options while keeping backward compatibility with `(workspaceRoot, sessionId, llm?)`.

**Step 4: Run test to verify it passes**

Run: `cd mcp-server; npx vitest run tests/coding-agents/hypothesis-local-llm.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add mcp-server/src/tools/coding-agents/hypothesis-model.ts mcp-server/src/tools/coding-agents/pipeline.ts mcp-server/tests/coding-agents/hypothesis-local-llm.test.ts
git commit -m "feat(coding-agents): local-first LLM routing and bucketed file summary in hypothesis-model"
```

---

## Task 5: Add `absent:` invariant probe to `hypotheses.ts` + Smoke-TDD baseline & post-edit check in `repair-loop.ts`

**Files:**
- Modify: `mcp-server/src/tools/coding-agents/hypotheses.ts` (`Probe` union, `parseProbe`, `runProbe`)
- Modify: `mcp-server/src/tools/coding-agents/repair-loop.ts` (record smoke baseline status + trace)
- Create: `mcp-server/tests/coding-agents/hypothesis-smoke-tdd.test.ts`

**Step 1: Write failing test**

```typescript
// mcp-server/tests/coding-agents/hypothesis-smoke-tdd.test.ts
import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseProbe, runProbe } from '../../src/tools/coding-agents/hypotheses.js';

describe('absent: invariant probe', () => {
  it('parses absent:<pattern>@<path>', () => {
    const p = parseProbe('absent:_replace if False@tests/test_a.py');
    expect(p).toEqual({ kind: 'absent', pattern: '_replace if False', path: 'tests/test_a.py' });
  });

  it('confirms when pattern is absent and refutes when present', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ca-hyp-absent-'));
    const f = path.join(tmp, 't.py');
    await fs.writeFile(f, 'x = 1\n', 'utf8');
    const ok = await runProbe({ kind: 'absent', pattern: '_replace if False', path: 't.py' }, tmp);
    expect(ok.status).toBe('confirmed');

    await fs.writeFile(f, 'x = 1\n# _replace if False\n', 'utf8');
    const bad = await runProbe({ kind: 'absent', pattern: '_replace if False', path: 't.py' }, tmp);
    expect(bad.status).toBe('refuted');
    await fs.rm(tmp, { recursive: true, force: true });
  });
});
```

**Step 2: Run test to verify it fails**

Run: `cd mcp-server; npx vitest run tests/coding-agents/hypothesis-smoke-tdd.test.ts`
Expected: FAIL — `parseProbe('absent:...')` returns `null`.

**Step 3: Implement `absent:` probe in `hypotheses.ts` and Smoke-TDD trace in `repair-loop.ts`**

In `hypotheses.ts`:
- Add `| { kind: 'absent'; pattern: string; path: string }` to `Probe`.
- In `parseProbe`, handle `kind === 'absent'` (same `@` split as `grep`).
- In `runProbe`, invert `grep` match: `status: matches === 0 ? 'confirmed' : 'refuted'`, with line-number evidence on refutation.

In `repair-loop.ts`:
- Emit `caTrace('smoke_tdd_baseline', ...)` and `caTrace('smoke_tdd_post', ...)` around baseline/post-edit verification so callers and `.free-llm-mcp/ca-traces` see the full Smoke-TDD lifecycle (baseline failing/passing signature -> hypothesis gate -> candidate repair -> post-edit verification).

**Step 4: Run test to verify it passes**

Run: `cd mcp-server; npx vitest run tests/coding-agents/hypothesis-smoke-tdd.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add mcp-server/src/tools/coding-agents/hypotheses.ts mcp-server/src/tools/coding-agents/repair-loop.ts mcp-server/tests/coding-agents/hypothesis-smoke-tdd.test.ts
git commit -m "feat(coding-agents): add absent: invariant probe and Smoke-TDD trace markers"
```

---

## Task 6: Full verification & precommit

**Step 1: Run all coding-agents tests**

Run: `cd mcp-server; npx vitest run tests/coding-agents/`
Expected: All PASS.

**Step 2: Run pre-commit verification**

Run: `cd mcp-server; npm run verify:precommit`
Expected: `tsc -p tsconfig.build.json --noEmit` PASS, 0 audit vulnerabilities, all checks PASS.
