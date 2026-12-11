import { generateFilePatch } from './generate-file-patch.js';
import { caTrace, caGetTraceEvents } from './trace.js';
import { validateVerifyCommand, runVerifyCommand, runVerifyPipeline } from './verify-command.js';
import { assessPatchesForVerify, buildRepairBrief, buildSyntaxBrief, withFeedback, isTestFile, deletedLines, type PatchFact, informativeBaseline } from './verify-guard.js';
import { cachedVerify } from './verify-cache.js';
import { exportGaps } from './required-exports.js';
import { reviewPatch } from './reviewer.js';
import { runWithRepairLoop } from './repair-loop.js';
import { lostSymbols } from './symbol-loss.js';
import path from 'node:path';
import fs from 'fs-extra';
import { withFileLock } from '../../utils/file-lock.js';
import { VectorStore, DocumentNode } from '../../memory/VectorStore.js';
import { logToolCall } from '../../utils/ChatLogger.js';
import { RunRegistry, RunInfo } from '../../pipeline/middlewares/RunRegistry.js';
import { globalCasStore } from '../../memory/ContentAddressableCheckpoint.js';
import { assertPatchPathAllowed } from '../../harness/write-guard.js';
import { appendAgentAssumptions, buildResumeFeedback, drainMessages, readAgentQuestions, removeConsumedQuestions } from '../../harness/laya-injector.js';
import {
  type SnapshotAnchor,
  type LineAnchoredPatch,
  type DiagnosticResult,
  type TaskItem,
  type CodingAgentsInput,
  type CodingAgentsResult,
  formatCodingAgentsMarkdown,
} from './types.js';
import { computeTag, applyStructuralRewrite, applyLineEdits } from './rewrite.js';
import { generateUnifiedDiff, assertSafe } from './diff.js';
import { runTsMorphCheck, extractTsMorphSymbols } from './diagnostics.js';
import { dispatchLspDiagnostics } from './lsp-actions.js';
import {
  decomposeGoalIntelligently,
  serializeTasksMarkdown,
  parseTasksMarkdown,
  extractGoalFromTasksMarkdown,
  hasAgentThoughtContextApproval,
  withAgentThoughtContextApproval,
  withHypothesisSummary,
  validationTasksBlackboard,
  codingTaskSucceeded,
} from './tasks.js';
import { isNoopPatch } from './patch-gen.js';
import { resolveGateMode, runHypothesisGate, writeHypothesesFile, HYPOTHESES_FILE } from './hypothesis-gate.js';
import { modelProposer, modelReviser } from './hypothesis-model.js';
import { buildSymbolGraph, SymbolGraphCache } from './symbol-graph-cache.js';
import { makeSubagentValidator } from './subagent-validator.js';
import { globalEpisodicCache } from './episodic-probe-cache.js';
const _symbolGraphCache = new SymbolGraphCache();
import { loadCodingAgentsSettings } from './settings.js';
import { FileStructureDag } from '../../harness/file-outline.js';
import { buildCodingAgentWorkspaceContext } from '../../harness/coding-agent-context.js';
import { readAgentThoughtDags, expandAgentThoughtContext } from '../../harness/agent-thought-context.js';
import {
  discoverWiringTargets,
  scanCodeFiles,
  scanCodingAgentContextFiles,
  withMarkdown,
  stableWorkspaceSessionId,
  aliasServesCall,
  sessionAliases,
  codingAgentsResultsCache,
} from './session-wiring.js';

export async function CodingAgentsHandler(input: CodingAgentsInput): Promise<CodingAgentsResult> {
  const rawRoot = input.workspaceRoot ?? (input as any).workspace_root;
  if (rawRoot && !input.workspaceRoot) input.workspaceRoot = rawRoot;
  const resolvedRoot = path.resolve(rawRoot || process.cwd());
  const derived = stableWorkspaceSessionId(rawRoot);
  sessionAliases.set(derived, { root: resolvedRoot, canonical: derived });
  let sessionId = derived;
  if (input.sessionId && input.sessionId !== derived) {
    const alias = sessionAliases.get(input.sessionId);
    if (aliasServesCall(alias, input, resolvedRoot)) sessionId = alias.canonical;
    else if (!alias) sessionAliases.set(input.sessionId, { root: resolvedRoot, canonical: derived });
  }
  const runKey = `coding_agents:${sessionId}`;

  const cachedProposal = codingAgentsResultsCache.get(runKey);

  if (input.action === 'status') {
    const run = RunRegistry.get(runKey);
    if (!run) {
      return withMarkdown({
        sessionId, goal: input.goal || cachedProposal?.goal || '', pipelineStage: 'completed', relevantFiles: [], anchors: [],
        patchPlan: [], patchSummary: '', diagnostics: [], applied: false,
        error: `No run found for sessionId '${sessionId}'. Call with action:"execute" (dryRun:false) first.`,
      });
    }
    if (!run.done) {
      const activeGoal = input.goal || (run as any).goal || cachedProposal?.goal || '';
      return withMarkdown({
        sessionId, goal: activeGoal, pipelineStage: 'edit', relevantFiles: [], anchors: [],
        patchPlan: [], patchSummary: '', diagnostics: [], applied: false,
        status: 'running',
        message: `Running: ${run.completedCount}/${run.totalCount} file(s) (last: ${run.lastSubtask || 'n/a'})`,
      });
    }
    return codingAgentsResultsCache.get(runKey) || withMarkdown({
      sessionId, goal: input.goal, pipelineStage: 'completed', relevantFiles: [], anchors: [],
      patchPlan: [], patchSummary: '', diagnostics: [], applied: false,
      error: 'Run finished but no cached result was found.',
    });
  }

  if (input.action === 'abort') {
    const aborted = RunRegistry.abort(runKey);
    return withMarkdown({
      sessionId, goal: input.goal, pipelineStage: 'completed', relevantFiles: [], anchors: [],
      patchPlan: [], patchSummary: '', diagnostics: [], applied: false,
      status: 'running',
      message: aborted ? 'Abort requested; in-flight file patching will stop after its current file.' : `No active run found for sessionId '${sessionId}' to abort.`,
    });
  }

  const isRollback = input.resolve?.action === 'rollback';
  let isApply = input.resolve?.action === 'apply' || (input.action as string) === 'apply';

  // If there's an unapplied cached proposal for this session, recognize apply-like goals:
  // e.g. "apply", "apply plan", "apply the changes", "apply proposal"
  const isApplyGoal = !!cachedProposal && cachedProposal.status === 'proposed' && !cachedProposal.applied && !!input.goal && /^apply(\s+(the\s+)?(plan|proposal|changes?|edits?|patch))?$/i.test(input.goal.trim());
  if (isApplyGoal) {
    isApply = true;
    input.resolve = { action: 'apply' };
  }

  const isCachedProposalApply = isApply && cachedProposal?.status === 'proposed' && !cachedProposal.applied && !!cachedProposal.patchPlan?.length;

  // resolve apply defaults dryRun to false when omitted; otherwise respects dryRun if explicitly provided
  const dryRun = input.dryRun !== undefined ? input.dryRun : !isApply;
  // Per-file undo / history reads are deterministic disk operations — like
  // rollback they must run synchronously, never be backgrounded behind RunRegistry.
  const isFileHistoryOp = input.resolve?.action === 'undo_file' || input.resolve?.action === 'file_history';
  const isPlanOnly = input.action === 'plan' || input.pauseOnTaskPlan;
  // astEditOps-only edits are deterministic structural rewrites — the pipeline itself
  // skips LLM generation entirely for them (see the `!input.astEditOps` guard in Step 4),
  // so there's nothing slow here to background.
  const isAstOnly = (!!input.astEditOps && input.astEditOps.length > 0) || (!!input.lineEdits && input.lineEdits.length > 0);

  // Fast, synchronous paths: preview, plan creation, rollback, applying an existing proposal, per-file undo/history, deterministic AST edits.
  if (dryRun || isRollback || isFileHistoryOp || isPlanOnly || isAstOnly || isCachedProposalApply) {
    return runCodingAgentsPipeline(input, sessionId);
  }

  // Real execution: background it so a slow local-model generation over a large
  // prompt can't be mistaken for a hang by the caller's own tool-call timeout.
  const existingRun = RunRegistry.get(runKey);
  if (existingRun && !existingRun.done) {
    return withMarkdown({
      sessionId, goal: input.goal, pipelineStage: 'edit', relevantFiles: [], anchors: [],
      patchPlan: [], patchSummary: '', diagnostics: [], applied: false,
      status: 'running',
      message: `Already running: ${existingRun.completedCount}/${existingRun.totalCount} file(s). Poll with action:"status" and the same sessionId.`,
    });
  }

  const run = RunRegistry.start(runKey);
  (run as any).goal = input.goal;
  (async () => {
    try {
      // Real execution: a failed check or a blocking review is retried with a debugger brief (bounded).
      // With a check, draw 3 independent candidates first (the tests pick among them) unless told otherwise.
      const result = await runWithRepairLoop({ ...input, samples: input.samples ?? 3 }, sessionId, run, runCodingAgentsPipeline, async (checkpointId, newFiles) => {
        const { files } = await globalCasStore.restoreCheckpointToDisk(checkpointId, path.resolve(input.workspaceRoot || process.cwd()));
        const root = path.resolve(input.workspaceRoot || process.cwd());
        for (const f of newFiles) {
          const abs = path.resolve(root, f);
          assertSafe(abs, root); // never delete outside the workspace, whatever ended up in the list
          await fs.remove(abs).catch(() => {});
        }
        return [...files, ...newFiles];
      }, async (files) => {
        const root = path.resolve(input.workspaceRoot || process.cwd());
        for (const f of files) {
          assertPatchPathAllowed(root, f.filePath);
          await fs.outputFile(path.resolve(root, f.filePath), f.content, 'utf-8');
        }
      });
      codingAgentsResultsCache.set(runKey, result);
      RunRegistry.finish(runKey, result.error);
    } catch (err: any) {
      codingAgentsResultsCache.set(runKey, withMarkdown({
        sessionId, goal: input.goal, pipelineStage: 'completed', relevantFiles: [], anchors: [],
        patchPlan: [], patchSummary: '', diagnostics: [], applied: false,
        error: err?.message || String(err),
      }));
      RunRegistry.finish(runKey, err?.message || String(err));
    }
  })();

  return withMarkdown({
    sessionId, goal: input.goal, pipelineStage: 'edit', relevantFiles: [], anchors: [],
    patchPlan: [], patchSummary: '', diagnostics: [], applied: false,
    status: 'running',
    message: `Started coding_agents execution in the background. Poll with action:"status" and the same sessionId.`,
  });
}

async function runCodingAgentsPipeline(input: CodingAgentsInput, sessionId: string, run?: RunInfo): Promise<CodingAgentsResult> {
  const start = Date.now();
  const workspaceRoot = path.resolve(input.workspaceRoot || process.cwd());
  const runKey = `coding_agents:${sessionId}`;
  const cachedProposal = codingAgentsResultsCache.get(runKey);
  let isApply = input.resolve?.action === 'apply' || (input.action as string) === 'apply';
  const isApplyGoal = !!cachedProposal && cachedProposal.status === 'proposed' && !cachedProposal.applied && !!input.goal && /^apply(\s+(the\s+)?(plan|proposal|changes?|edits?|patch))?$/i.test(input.goal.trim());
  if (isApplyGoal) {
    isApply = true;
    input = { ...input, resolve: { action: 'apply' } };
  }
  const isCachedProposalApply = isApply && cachedProposal?.status === 'proposed' && !cachedProposal.applied && !!cachedProposal.patchPlan?.length;
  if (isCachedProposalApply) {
    input = {
      ...input,
      goal: (input.goal && !isApplyGoal) ? input.goal : cachedProposal.goal,
      targetFiles: (input.targetFiles && input.targetFiles.length > 0) ? input.targetFiles : cachedProposal.relevantFiles,
      verifyCommand: input.verifyCommand || (cachedProposal as any).verifyCommand,
      dryRun: input.dryRun !== undefined ? input.dryRun : false,
    };
  }

  const dryRun = input.dryRun !== undefined ? input.dryRun : !isApply;
  const topK = input.topKFiles || 5;

  let result: CodingAgentsResult = {
    sessionId,
    goal: input.goal || '',
    pipelineStage: 'enumerate',
    relevantFiles: [],
    anchors: [],
    patchPlan: [],
    patchSummary: '',
    diagnostics: [],
    applied: false,
  };

  const finalizeResult = async (): Promise<CodingAgentsResult> => {
    result.durationMs = Date.now() - start;
    result.traces = caGetTraceEvents();
    if (result.status !== 'paused' && result.status !== 'undo_file' && result.status !== 'file_history') {
      result.status = (result.restoredFiles && result.restoredFiles.length > 0)
        ? 'rollback'
        : (result.applied ? 'applied' : (input.dryRun === false ? 'proposed' : 'dry_run'));
      if (result.status === 'proposed' && !result.message) {
        result.message = `The edit is proposed but not applied: dryRun is false and no resolve was given. To apply, call again with resolve: { action: 'apply' } (or goal: 'apply') and sessionId: '${sessionId}'.`;
      }
    }
    result.content = formatCodingAgentsMarkdown(result);
    result.markdown = result.content;
    if (result.applied) { await globalEpisodicCache.flush().catch(() => {}); }
    await logToolCall(sessionId, 'coding_agents', input, result, Date.now() - start, !!result.error).catch(() => {});
    return result;
  };

  try {
    if (!input.goal && !input.action && !input.resolve && !input.verifyReport) {
      result.error = 'Goal is required when starting an edit';
      return await finalizeResult();
    }
    if (input.verifyCommand !== undefined) {
      const v = validateVerifyCommand(input.verifyCommand);
      if (!v.ok) {
        // Rejected before anything runs or is written.
        result.error = `verifyCommand rejected: ${v.reason}`;
        return await finalizeResult();
      }
    }
    // The user ran the check themselves (an edit was withheld, or they simply want recovery help):
    // turn their output into a debugger brief for the next attempt. Nothing is executed or written.
    if (input.verifyReport) {
      const rep = input.verifyReport;
      const passed = rep.exitCode === 0;
      const command = rep.command ?? input.verifyCommand ?? '(run by user)';
      result.pipelineStage = 'completed';
      result.verification = {
        command, status: passed ? 'user_passed' : 'user_failed', ok: passed, baselineOk: true,
        exitCode: rep.exitCode, timedOut: false, outputTail: String(rep.output ?? '').slice(-4096), durationMs: 0,
        ...(passed ? {} : { repairBrief: buildRepairBrief({ command, exitCode: rep.exitCode, outputTail: String(rep.output ?? ''), patchedFiles: input.targetFiles ?? [] }) }),
      };
      result.message = passed
        ? 'Recorded: the check you ran passed.'
        : 'Recorded: the check you ran failed. Pass result.verification.repairBrief back as `feedback` on the next attempt.';
      return await finalizeResult();
    }
    // ── Handle Rollback Action ───────────────────────────────────────────────
    if (input.resolve?.action === 'rollback') {
      const targetCheckpoint = input.resolve.checkpointId ||
        globalCasStore.listSessionCheckpoints(sessionId).pop()?.checkpointId;

      if (!targetCheckpoint) {
        throw new Error(`No CAS checkpoint found for session '${sessionId}' to rollback to.`);
      }

      const { restoredCount, files } = await globalCasStore.restoreCheckpointToDisk(
        targetCheckpoint,
        workspaceRoot
      );

      result.pipelineStage = 'completed';
      result.applied = true;
      result.status = 'rollback';
      result.checkpointId = targetCheckpoint;
      result.restoredFiles = files;
      result.patchSummary = `Rolled back ${restoredCount} file(s) from CAS checkpoint ${targetCheckpoint}`;
      return result;
    }

    // ── Handle Per-File Undo / History Actions (R1) ─────────────────────────
    if (input.resolve?.action === 'undo_file' || input.resolve?.action === 'file_history') {
      const filePath = input.resolve.filePath;
      if (!filePath) throw new Error(`${input.resolve.action} requires resolve.filePath.`);

      if (input.resolve.action === 'file_history') {
        const versions = globalCasStore.fileHistoryVersions(workspaceRoot, filePath);
        result.pipelineStage = 'completed';
        result.applied = false;
        result.status = 'file_history';
        result.fileHistory = versions;
        result.patchSummary = `File history for ${filePath}: ${versions.length} version(s), newest first (null = file did not exist before that apply)`;
        return finalizeResult();
      }

      const { restored, remainingDepth } = await globalCasStore.undoFileVersionToDisk(workspaceRoot, filePath);
      // R2: the pop changed fileHistory — persist it so the undo doesn't
      // silently reappear after a restart. Best-effort, same as apply flush.
      await globalCasStore.flushCasToDisk().catch(() => { /* in-memory still authoritative */ });
      result.pipelineStage = 'completed';
      result.applied = true;
      result.status = 'undo_file';
      result.restored = restored;
      result.remainingDepth = remainingDepth;
      result.patchSummary = `Restored previous version of ${filePath}; ${remainingDepth} version(s) left in its undo history`;
      return finalizeResult();
    }

    if (!input.goal) throw new Error('Goal is required for coding_agents planning');

    const tasksFilePath = path.join(workspaceRoot, 'tasks.md');

    // ── Handle Action: 'plan' or pauseOnTaskPlan ─────────────────────────────
    if (input.action === 'plan' || input.pauseOnTaskPlan) {
      const codeFiles: string[] = await scanCodeFiles(workspaceRoot, 100);
      const contextFiles = await scanCodingAgentContextFiles(
        workspaceRoot,
        input.targetFiles ?? [],
        `${input.goal}\n${input.feedback ?? ''}\n${input.verifyCommand ?? ''}`,
      );
      const planCandidateFiles = Array.from(new Set([...contextFiles, ...codeFiles]));
      const tasks = await decomposeGoalIntelligently(input.goal, workspaceRoot, planCandidateFiles, sessionId);
      let tasksMarkdown = withAgentThoughtContextApproval(serializeTasksMarkdown(input.goal, tasks));
      if (result.hypotheses) tasksMarkdown = withHypothesisSummary(tasksMarkdown, result.hypotheses);
      await withFileLock(tasksFilePath, async () => {
        await fs.writeFile(tasksFilePath, tasksMarkdown, 'utf-8');
      });
      result.pipelineStage = 'completed';
      result.tasksPlan = tasks;
      result.tasksFile = 'tasks.md';
      result.isPaused = true;
      result.status = 'paused';
      result.patchSummary = `Created tasks.md with ${tasks.length} task(s) and paused. Call with action="resume" to proceed.`;

      // What the plan assumes, checked against the workspace now, while the plan can still be changed.
      const planGate = await runHypothesisGate({ mode: resolveGateMode(workspaceRoot), goal: input.goal, files: planCandidateFiles, targetFiles: input.targetFiles, tasks, workspaceRoot });
      if (planGate.hypotheses.length > 0) {
        await writeHypothesesFile(workspaceRoot, input.goal, planGate.hypotheses).catch(() => {});
        await withFileLock(tasksFilePath, async () => {
          const currentTasksMarkdown = await fs.readFile(tasksFilePath, 'utf-8');
          await fs.writeFile(tasksFilePath, withHypothesisSummary(currentTasksMarkdown, planGate.hypotheses), 'utf-8');
        });
        result.hypotheses = planGate.hypotheses;
        result.hypothesesFile = 'hypotheses.md';
        if (planGate.refuted.length > 0) {
          result.patchSummary += ` ${planGate.summary.split('\n')[0]} See hypotheses.md; fix the plan before resuming.`;
          for (const h of planGate.refuted) result.diagnostics.push({ filePath: '', message: `Assumption refuted: ${h.claim} (${h.evidence})`, severity: planGate.blocked ? 'error' : 'warning', source: 'hypothesis' });
        }
      }
      result.content = formatCodingAgentsMarkdown(result);
      result.markdown = result.content;
      return result;
    }

    let activeGoal = withFeedback(input.goal, input.feedback);
    let thoughtContextApproved = false;
    let loadedTasks: TaskItem[] | undefined;
    let nextPendingTask: TaskItem | undefined;
    let planGoal = input.goal;
    let taskResumeCount = 0;

    // ── Handle Action: 'resume' ──────────────────────────────────────────────
    if (input.action === 'resume') {
      if (await fs.pathExists(tasksFilePath)) {
        const tasksContent = await fs.readFile(tasksFilePath, 'utf-8');
        thoughtContextApproved = hasAgentThoughtContextApproval(tasksContent);
        loadedTasks = parseTasksMarkdown(tasksContent);
        planGoal = extractGoalFromTasksMarkdown(tasksContent) || input.goal;
        nextPendingTask = loadedTasks.find(t => t.status === 'pending');
        if (nextPendingTask) {
          taskResumeCount = (nextPendingTask.log?.length || 0) + 1;
          nextPendingTask.status = 'in_progress';
          // Blackboard: fold the planner's own context (why this file, what
          // not to break, cross-task dependencies) into what local_llm_patch
          // actually sees, not just the bare task string.
          activeGoal = nextPendingTask.context
            ? `${nextPendingTask.task}\n\n[Planner context]\n${nextPendingTask.context}`
            : nextPendingTask.task;
        }

        const questions = readAgentQuestions(tasksContent);
        if (questions.answered.length > 0) {
          const answeredText = questions.answered.map(qa => `Q: ${qa.question} — A: ${qa.answer}`).join('\n');
          activeGoal = withFeedback(activeGoal, `[Answered agent questions]\n${answeredText}`);
          removeConsumedQuestions(tasksFilePath);
          const cleaned = await fs.readFile(tasksFilePath, 'utf-8');
          loadedTasks = parseTasksMarkdown(cleaned);
        }
        if (questions.pending.length > 0) {
          result.pipelineStage = 'paused';
          result.isPaused = true;
          result.status = 'paused';
          result.tasksFile = 'tasks.md';
          result.patchSummary = `The agent asked question(s) in tasks.md under "${'## Agent\'s questions'}". Fill in your answers (A1:, A2: ...) and save the file, then call with action="resume" again.`;
          return finalizeResult();
        }
        const drained = drainMessages(workspaceRoot);
        if (drained.length > 0) {
          appendAgentAssumptions(tasksFilePath, drained.map(m => m.text));
          activeGoal = withFeedback(activeGoal, buildResumeFeedback(workspaceRoot, drained));
          const updated = await fs.readFile(tasksFilePath, 'utf-8');
          loadedTasks = parseTasksMarkdown(updated);
        }
      }
    }

    // A planner-assigned targetFile scopes this resume to that one file, same
    // as an explicit input.targetFiles — but input.targetFiles (if the caller
    // passed one) always wins.
    const effectiveTargetFiles = (input.targetFiles && input.targetFiles.length > 0)
      ? input.targetFiles
      : (nextPendingTask?.targetFile ? [nextPendingTask.targetFile] : undefined);

    // ── Step 1: Enumerate ────────────────────────────────────────────────────
    const codeFiles: string[] = await scanCodeFiles(workspaceRoot, 100);
    const contextFiles = await scanCodingAgentContextFiles(
      workspaceRoot,
      effectiveTargetFiles ?? [],
      `${activeGoal}\n${input.verifyCommand ?? ''}`,
    );
    const validationFiles = Array.from(new Set([...contextFiles, ...codeFiles]));

    // Feedback-based scope selection: prioritize target files, files mentioned in goal/feedback,
    // and 1-hop neighborhood rather than an arbitrary slice of codeFiles.
    const feedbackTerms = (input.feedback || '').toLowerCase().match(/\b[\w.-]+\.(?:ts|js|py|go|rs)\b/g) || [];
    const goalTerms = (activeGoal || '').toLowerCase().match(/\b[\w.-]+\.(?:ts|js|py|go|rs)\b/g) || [];
    const prioritizedFiles = Array.from(new Set([
      ...(effectiveTargetFiles || []),
      ...contextFiles,
      ...codeFiles.filter(f => goalTerms.some(t => f.toLowerCase().includes(t)) || feedbackTerms.some(t => f.toLowerCase().includes(t))),
      ...codeFiles
    ])).slice(0, 30);

    // 1. Build symbol graph first so blast radius & neighborhood are known
    const symbolGraph = await buildSymbolGraph(
      prioritizedFiles,
      workspaceRoot,
      _symbolGraphCache
    );
    (result as any)._symbolGraph = symbolGraph;
    (input as any)._symbolGraph = symbolGraph;

    // 2. Compute direct callers / dependents to judge true blast radius
    const directCallers = new Set<string>();
    if (effectiveTargetFiles) {
      for (const tf of effectiveTargetFiles) {
        for (const caller of symbolGraph.getCallers(tf)) {
          directCallers.add(caller);
        }
      }
    }
    if (directCallers.size > 0) {
      (result as any).callerFiles = Array.from(directCallers);
    }

    // ── Step 1b: Check assumptions with bounded context ─────────────
    {
      const settings = loadCodingAgentsSettings(workspaceRoot);
      const hypothesisModelOpts = {
        allowCloudFallback: input.allowCloudFallback ?? settings.allowCloudFallback,
        model: input.model,
      };
      const primaryPropose = settings.hypothesisModel ? modelProposer(workspaceRoot, sessionId, hypothesisModelOpts) : undefined;
      // Real large change zone: 3+ target files OR high blast-radius hub (3+ direct callers)
      const isLargeChangeZone = Boolean((effectiveTargetFiles && effectiveTargetFiles.length >= 3) || (directCallers.size >= 3));
      const shouldRunValidator = settings.subagentValidation || (settings.hypothesisGate !== 'off' && isLargeChangeZone);
      // Pass scoped 1-hop neighborhood to subagent validator
      const scopedValidatorFiles = prioritizedFiles.filter(f =>
        (effectiveTargetFiles && effectiveTargetFiles.includes(f)) || contextFiles.includes(f) || directCallers.has(f)
      );
      let validationContext = '';
      if (shouldRunValidator && settings.hypothesisGate !== 'off') {
        const tasksMarkdown = input.action === 'resume' && await fs.pathExists(tasksFilePath)
          ? await fs.readFile(tasksFilePath, 'utf-8')
          : undefined;
        const blackboard = validationTasksBlackboard(input.action, tasksMarkdown, loadedTasks);
        const liveContext = buildCodingAgentWorkspaceContext({
          workspaceRoot,
          query: `${activeGoal} ${effectiveTargetFiles?.join(' ') ?? ''}`,
          targetFile: effectiveTargetFiles?.[0],
          debugKeywords: input.contextKeywords,
          maxChars: 5000,
        });
        let thoughtContext = '';
        if (thoughtContextApproved) {
          const dags = await readAgentThoughtDags({ workspaceRoot, config: settings.thoughtSources, maxSources: 20 });
          thoughtContext = expandAgentThoughtContext(dags, activeGoal, 2500);
        }
        validationContext = [blackboard && `[tasks.md blackboard]\n${blackboard}`, liveContext, thoughtContext && `[approved agent thoughts]\n${thoughtContext}`].filter(Boolean).join('\n\n');
      }
      const subPropose = shouldRunValidator
        ? makeSubagentValidator(workspaceRoot, sessionId, undefined, scopedValidatorFiles.length > 0 ? scopedValidatorFiles : prioritizedFiles, validationContext)
        : undefined;

      const composedPropose = (primaryPropose || subPropose)
        ? async (ctx: Parameters<NonNullable<typeof primaryPropose>>[0]) => {
            const [a, b] = await Promise.allSettled([
              primaryPropose ? primaryPropose(ctx) : Promise.resolve([]),
              subPropose ? subPropose(ctx) : Promise.resolve([]),
            ]);
            const seen = new Set(ctx.derived.map(h => h.probe));
            const merged: Array<{ claim: string; probe: string }> = [];
            for (const p of [
              ...(a.status === 'fulfilled' ? (a as PromiseFulfilledResult<any[]>).value : []),
              ...(b.status === 'fulfilled' ? (b as PromiseFulfilledResult<any[]>).value : []),
            ]) {
              if (p && typeof p.probe === 'string' && !seen.has(p.probe)) { seen.add(p.probe); merged.push(p); }
            }
            return merged;
          }
        : undefined;

      const gate = await runHypothesisGate({
        mode: resolveGateMode(workspaceRoot), goal: activeGoal, files: validationFiles,
        targetFiles: effectiveTargetFiles, tasks: nextPendingTask ? [nextPendingTask] : undefined, workspaceRoot,
        ...(composedPropose ? { propose: composedPropose } : {}),
        ...(settings.hypothesisModel ? { revise: modelReviser(workspaceRoot, sessionId, hypothesisModelOpts) } : {}),
      });
      if (gate.replanned) {
        activeGoal = gate.goal;
        result.replannedGoal = gate.goal;
        caTrace('hypothesis gate re-planned', gate.goal.slice(0, 80));
      }
      const shouldWriteHypotheses = gate.refuted.length > 0
        || gate.blocked
        || gate.replanned
        || (loadedTasks && loadedTasks.length > 0)
        || (await fs.pathExists(path.join(workspaceRoot, HYPOTHESES_FILE)));
      if (gate.hypotheses.length > 0 && shouldWriteHypotheses) {
        await writeHypothesesFile(workspaceRoot, activeGoal, gate.hypotheses).catch(() => {});
        result.hypotheses = gate.hypotheses;
        result.hypothesesFile = 'hypotheses.md';
        if (await fs.pathExists(tasksFilePath)) {
          const tasksMarkdown = await fs.readFile(tasksFilePath, 'utf-8');
          await fs.writeFile(tasksFilePath, withHypothesisSummary(tasksMarkdown, gate.hypotheses), 'utf-8');
        }
      } else if (gate.hypotheses.length > 0) {
        result.hypotheses = gate.hypotheses;
      }
      for (const h of gate.refuted) {
        result.diagnostics.push({ filePath: '', message: `Assumption refuted: ${h.claim} (${h.evidence})`, severity: gate.blocked ? 'error' : 'warning', source: 'hypothesis' });
      }
      if (gate.blocked) {
        caTrace('hypothesis gate blocked', `${gate.refuted.length} refuted`);
        result.isPaused = true;
        result.status = 'paused';
        result.patchSummary = `Blocked before editing: ${gate.summary} Correct the goal or the plan (see hypotheses.md), or set hypothesisGate to "warn" in .free-llm-mcp/coding-agents.json.`;
        return finalizeResult();
      }
    }

    // ── Step 2: Locate (VectorStore RAG) ────────────────────────────────────
    caTrace('locate');
    result.pipelineStage = 'locate';
    const store = new VectorStore();
    const docNodes: DocumentNode[] = [];

    for (const relPath of codeFiles) {
      try {
        const fullPath = path.resolve(workspaceRoot, relPath);
        if (await fs.pathExists(fullPath)) {
          const content = await fs.readFile(fullPath, 'utf-8');
          docNodes.push({ id: relPath, text: content });
        }
      } catch { /* Skip unreadable files */ }
    }

    if (effectiveTargetFiles && effectiveTargetFiles.length > 0) {
      result.relevantFiles = effectiveTargetFiles.map(f => path.normalize(f).replace(/\\/g, '/'));
    } else {
      await store.index(docNodes);
      const searchMatches = await store.query(activeGoal, topK);
      const matchedPaths = searchMatches.map(m => m.id);
      result.relevantFiles = matchedPaths.length > 0 ? matchedPaths : codeFiles.slice(0, topK);
    }

    // Multi-file edits can pause to review file-scoped plans interactively.
    // Preserves backward compatibility: default is false (batch execution), unless
    // explicitly enabled via input.pauseBeforeMultiFile === true or CODING_AGENTS_PAUSE_BEFORE_MULTI_FILE=true.
    const shouldPause = input.pauseBeforeMultiFile === true ||
      (input.pauseBeforeMultiFile === undefined && process.env.CODING_AGENTS_PAUSE_BEFORE_MULTI_FILE === 'true');
    if (shouldPause
      && input.action !== 'resume'
      && !dryRun
      && !input.edits?.length
      && result.relevantFiles.length > 1) {
      const planned = await decomposeGoalIntelligently(activeGoal, workspaceRoot, result.relevantFiles, sessionId);
      const tasks = result.relevantFiles.map((file, index) => {
        const candidate = planned[index];
        return {
          id: 'task-' + (index + 1),
          task: candidate?.task || 'Implement the requested change in ' + file,
          status: 'pending' as const,
          targetFile: file,
          context: candidate?.context || 'Keep this task scoped to the target file. Review the result before resuming the next task.',
          log: [],
        };
      });
      let tasksMarkdown = withAgentThoughtContextApproval(serializeTasksMarkdown(input.goal, tasks));
      if (result.hypotheses) tasksMarkdown = withHypothesisSummary(tasksMarkdown, result.hypotheses);
      await fs.writeFile(tasksFilePath, tasksMarkdown, 'utf-8');
      result.pipelineStage = 'completed';
      result.tasksPlan = tasks;
      result.tasksFile = 'tasks.md';
      result.isPaused = true;
      result.status = 'paused';
      result.patchSummary = 'Paused before editing ' + result.relevantFiles.length + ' files. Review tasks.md, then call action="resume" to execute one file-scoped task at a time and provide feedback between tasks.';
      return finalizeResult();
    }

    // ── Step 2b: Automatic Wiring Discovery for New Files ────────────────────
    const discoveredWiring: string[] = [];
    const wiringSnippets: string[] = [];

    for (const relPath of result.relevantFiles) {
      const fullPath = path.resolve(workspaceRoot, relPath);
      if (!(await fs.pathExists(fullPath))) {
        const { wiringFiles, snippets } = await discoverWiringTargets(relPath, workspaceRoot, sessionId);
        discoveredWiring.push(...wiringFiles);
        wiringSnippets.push(...snippets);
      }
    }

    if (discoveredWiring.length > 0) {
      result.wiringFiles = Array.from(new Set(discoveredWiring));
      result.wiringContext = wiringSnippets;
    }

    // ── Step 3: Anchor [PATH#SHA8] ───────────────────────────────────────────
    caTrace('anchor', `files=${result.relevantFiles.length}`);
    result.pipelineStage = 'anchor';
    const anchors: SnapshotAnchor[] = [];
    const patches: LineAnchoredPatch[] = [];
    // What each changed file looked like before/after, for the verify trust-boundary check.
    const patchFacts: PatchFact[] = [];
    // Appended after the verification diagnostics so existing consumers still see those first.
    const noopWarnings: DiagnosticResult[] = [];
    let noopFiles = 0;

    // Hoist model resolution — avoid N×listLocalModels HTTP calls (one per file)
    let resolvedModel: string | null = null;
    const isAstOnlyRun = (!!input.astEditOps && input.astEditOps.length > 0) || (!!input.lineEdits && input.lineEdits.length > 0);
    if (!dryRun && !isAstOnlyRun) {
      try {
        const { listLocalModels, rankCandidateModels } = await import('../../providers/ollama-local.js');
        const models = await listLocalModels();
        if (models.length > 0) {
          // A caller-pinned model wins over llmfit and the router (it may exceed the VRAM budget on purpose).
          if (input.model) {
            resolvedModel = models.find(m => m === input.model || m.startsWith(`${input.model}:`)) ?? null;
            if (!resolvedModel) {
              result.diagnostics.push({ filePath: '', message: `model '${input.model}' is not installed locally (have: ${models.join(', ')}); using the automatic choice instead.`, severity: 'warning', source: 'llm-patch' });
            }
          }

          // Single installed model requires no hardware/router ranking.
          if (!resolvedModel && models.length === 1) {
            resolvedModel = models[0];
          }

          // Check llmfit hardware recommendations to find the optimal coding model
          if (!resolvedModel) try {
            const { recommendModels } = await import('../../services/llmfit.js');
            // The first probe can take ~9 s (it starts a subprocess) and its result is cached afterwards, so a slow
            // one must not hold up the edit: past the limit the router below chooses, and the probe warms the cache.
            const probeMs = Number(process.env.CODING_AGENTS_LLMFIT_MS) || 3000;
            const fitResult = await Promise.race([
              recommendModels({ useCase: 'coding', limit: 5, workspaceRoot, timeoutMs: probeMs }),
              new Promise<never>((_, reject) => setTimeout(() => reject(new Error('llmfit probe is slow')), probeMs).unref()),
            ]);
            const recommendedOllamaNames = (fitResult.models || [])
              .map(m => m.ollamaName)
              .filter(Boolean) as string[];

            for (const rec of recommendedOllamaNames) {
              const match = models.find(m => m === rec || m.startsWith(`${rec}:`));
              if (match) {
                resolvedModel = match;
                break;
              }
            }
          } catch {
            // Fall back gracefully to heuristic candidate ranking
          }

          if (!resolvedModel) {
            // Capability- and budget-aware choice among installed models (real /api/show
            // capabilities and llmfit memory); falls back to name heuristics if discovery fails.
            let ranked: string[];
            try {
              const { listModelProfiles, rankProfiles } = await import('../../services/model-router.js');
              const profiles = (await listModelProfiles()).filter(p => models.includes(p.name));
              ranked = rankProfiles(profiles, 'code').filter(r => r.fitsBudget).map(r => r.name);
              if (ranked.length === 0) ranked = rankCandidateModels(models);
            } catch {
              ranked = rankCandidateModels(models);
            }
            resolvedModel = ranked[0] ?? null;
          }
        }
      } catch {
        console.warn('[coding-agents] Ollama unreachable — only a cloud fallback (allowCloudFallback) can edit now');
      }
    }

    // ── Step 4: Edit (AST rewrites + LLM generation) ─────────────────────────
    result.pipelineStage = 'edit';
    if (run) run.totalCount = result.relevantFiles.length;
    // Blackboard tracking: did any file in this resume fail to produce a real
    // patch (LLM generation failure or hallucinated-replacement guard)? Used
    // to decide whether the task actually completed or should stay pending
    // for another resume attempt.
    let taskHadFailure = false;

    // Multi-file runs: every file's prompt sees the others' API surface, edited ones in their new form.
    // relatedFiles: part of the change, not edited in this call (a narrowed repair); shown in their current form.
    const changeFiles = [...new Set([...result.relevantFiles, ...(input.relatedFiles ?? [])])];
    const structureDag = new FileStructureDag();
    const runContents = new Map<string, string>();
    const editedInRun = new Set<string>(input.relatedFiles ?? []);
    if (changeFiles.length > 1) {
      for (const f of changeFiles) {
        const abs = path.resolve(workspaceRoot, f);
        if (await fs.pathExists(abs)) runContents.set(f, await fs.readFile(abs, 'utf-8'));
      }
    }

    for (const relPath of result.relevantFiles) {
      if (run?.controller.signal.aborted) break;
      if (run) RunRegistry.progress(`coding_agents:${sessionId}`, relPath, run.completedCount, run.totalCount);
      const fullPath = path.resolve(workspaceRoot, relPath);
      assertSafe(fullPath, workspaceRoot); // security: block path traversal
      assertPatchPathAllowed(workspaceRoot, relPath); // security: block protected harness configs and bridges.json

      const fileExists = await fs.pathExists(fullPath);
      const originalContent = fileExists ? await fs.readFile(fullPath, 'utf-8') : '';
      const lines = originalContent ? originalContent.split(/\r?\n/) : [];
      const tag = computeTag(originalContent);
      const hashTag = `[${relPath}#${tag}]`;

      anchors.push({
        filePath: relPath,
        hashTag,
        lineCount: lines.length,
        capturedAt: Date.now(),
      });

      let patchedContent = originalContent;
      let rewrites = 0;

      // 4a. Candidate patch retrieval: from cached proposal or via local/cloud LLM generation
      const cachedPatch = isCachedProposalApply ? cachedProposal?.patchPlan?.find(p => p.filePath === relPath) : undefined;
      let candidatePatchedContent: string | null = null;
      let candidateFailed = false;

      if (cachedPatch && typeof cachedPatch.fullPatchedContent === 'string') {
        candidatePatchedContent = cachedPatch.fullPatchedContent;
      } else if (!dryRun && (!input.astEditOps || input.astEditOps.length === 0) && (!input.lineEdits || input.lineEdits.length === 0)) {
        const generated = await generateFilePatch({
          input: { ...input, _symbolGraph: symbolGraph } as any, result, relPath, fullPath, workspaceRoot, sessionId, run, resolvedModel, originalContent, activeGoal, objective: planGoal,
          loadedTasks, nextPendingTask, changeFiles, runContents, editedInRun, thoughtContextApproved, structureDag,
        });
        candidatePatchedContent = generated.patchedContent;
        candidateFailed = generated.failed;
      }

      if (candidatePatchedContent !== null) {
        const effectiveGoal = (isCachedProposalApply && cachedProposal?.goal) ? cachedProposal.goal : (input.goal || '');
        const lost = lostSymbols(relPath, originalContent, candidatePatchedContent, effectiveGoal);
        if (lost.length > 0) {
          result.symbolLoss = [...(result.symbolLoss ?? []), ...lost];
          result.diagnostics.push({ filePath: relPath, message: 'The edit removed ' + lost.join(', ') + ', which the goal does not mention, so it was not written.', severity: 'error', source: 'llm-patch' });
          taskHadFailure = true;
        } else {
          patchedContent = candidatePatchedContent;
        }
        if (candidateFailed) taskHadFailure = true;
      }

      // 4b. Structural AST rewrites (OMP-style $$$VAR patterns)
      if (input.astEditOps && input.astEditOps.length > 0) {
        for (const op of input.astEditOps) {
          const { content: rewritten, matchCount } = await applyStructuralRewrite(fullPath, patchedContent, op.pat, op.out);
          if (matchCount > 0) {
            patchedContent = rewritten;
            rewrites += matchCount;
          } else {
            // Validate AST edits: flag zero-match as diagnostic warning
            result.diagnostics.push({
              filePath: relPath,
              message: `AST pattern "${op.pat}" matched 0 occurrences in ${relPath}`,
              severity: 'warning',
              source: 'ast-syntactic',
            });
          }
        }
        // A zero-match astEditOps call is a no-op, not a success — the file
        // is unchanged, but this only ever surfaced as a 'warning' diagnostic,
        // which taskHadFailure doesn't check (only 'error'/'llm-patch' does).
        // Without this, a DAG task resumed with a pattern that doesn't match
        // gets marked 'completed' on the blackboard despite accomplishing
        // nothing, and the DAG moves on instead of retrying with a corrected
        // pattern.
        if (rewrites === 0) {
          taskHadFailure = true;
        }
      }

      // 4c. Deterministic sed / line-slice edits (no LLM involved)
      if (input.lineEdits && input.lineEdits.length > 0) {
        const lineRes = applyLineEdits(patchedContent, input.lineEdits, relPath);
        if (lineRes.errors.length > 0) {
          for (const errMsg of lineRes.errors) {
            result.diagnostics.push({ filePath: relPath, message: errMsg, severity: 'error', source: 'ast-syntactic' });
          }
          taskHadFailure = true;
        } else if (lineRes.appliedCount > 0) {
          patchedContent = lineRes.content;
          rewrites += lineRes.appliedCount;
        }
      }

      const replacementLines = patchedContent ? patchedContent.split(/\r?\n/) : [];
      const { unifiedDiff, origSnippet, replSnippet, startLine: windowStartLine } = generateUnifiedDiff(
        relPath,
        hashTag,
        lines,
        replacementLines
      );

      if (fileExists && isNoopPatch(lines, replacementLines)) {
        // Nothing to propose. This used to be listed as a "proposed" patch holding only a
        // trailing-newline artifact, which read as if the edit had been attempted and succeeded.
        noopFiles++;
        if (!dryRun) {
          noopWarnings.push({
            filePath: relPath,
            message: 'No change was produced for this file (the model returned the original text or no edit applied).',
            severity: 'warning',
            source: 'llm-patch',
          });
          taskHadFailure = true;
        }
      }
      if (!(fileExists && isNoopPatch(lines, replacementLines))) {
        patchFacts.push({ filePath: relPath, before: fileExists ? originalContent : null, after: patchedContent, isNew: !fileExists });
      }
      // Still recorded (verification diagnostics run over every entry), now with the warning above.
      patches.push({
        filePath: relPath,
        anchorTag: hashTag,
        startLine: windowStartLine,
        endLine: lines.length,
        originalSnippet: origSnippet,
        replacementSnippet: replSnippet,
        fullPatchedContent: patchedContent, // full content for diagnostics & writes
        unchanged: fileExists && patchedContent === originalContent,
        unifiedDiff,
        isNewFile: !fileExists,
      });

      if (patchedContent && patchedContent !== runContents.get(relPath)) {
        runContents.set(relPath, patchedContent);
        editedInRun.add(relPath);
      }
      structureDag.updateFile(relPath, patchedContent);
      result.astRewritesCount = (result.astRewritesCount || 0) + rewrites;
      if (run) {
        run.completedCount++;
        RunRegistry.progress(`coding_agents:${sessionId}`, relPath, run.completedCount, run.totalCount);
      }
    }

    // 4c. Atomic Multi-File Single Update with Zero-Waste Pre-Apply CAS Checkpointing
    const hasVerifySteps = Boolean(input.verifySteps && input.verifySteps.length > 0);
    const verifyLabel = hasVerifySteps ? `verifySteps(${input.verifySteps!.length})` : (input.verifyCommand ?? '');
    const runConfiguredVerify = async (touchedFiles: string[]): Promise<(Awaited<ReturnType<typeof runVerifyCommand>> & { logFilePath?: string }) | undefined> => {
      if (hasVerifySteps && input.verifySteps) {
        const pRes = await runVerifyPipeline(input.verifySteps, workspaceRoot, { sessionId });
        const failedStep = pRes.steps.find((s) => !s.ok);
        return {
          ok: pRes.ok,
          exitCode: failedStep?.exitCode ?? (pRes.ok ? 0 : 1),
          timedOut: false,
          outputTail: pRes.outputTail,
          failedCases: pRes.failedCases,
          durationMs: pRes.durationMs,
          logFilePath: pRes.logFilePath,
        };
      }
      if (input.verifyCommand) {
        return cachedVerify(input.verifyCommand, workspaceRoot, touchedFiles);
      }
      return undefined;
    };
    let verifyBaseline: (Awaited<ReturnType<typeof runVerifyCommand>> & { logFilePath?: string }) | undefined;
    // Trust boundary: when the edit touches anything the check could execute (tests, scripts, hooks),
    // creates a test, deletes a file or adds a destructive call, the check is NOT run automatically and
    // the edit is withheld; the user runs the check and reports the output (verifyReport).
    // Independent review of the proposed diff (never executes anything). It can stop an apply only
    // with a concrete input/expected/actual finding; otherwise it is reported and the edit proceeds.
    let reviewBlocked = false;
    // Runs when there is NO objective check, or when tests cannot be the sole judge (the agent itself
    // touched/added tests, or a requested test produced no edit, or review was explicitly requested).
    // Also skipped for test-only edits and for deterministic AST edits.
    const reviewExplicitlyRequested = input.review === true;
    const agentTouchedTests = patchFacts.some(f => isTestFile(f.filePath));
    const testHadNoop = noopWarnings.some(w => isTestFile(w.filePath));
    const shouldReview = !input.verifyCommand || reviewExplicitlyRequested || agentTouchedTests || testHadNoop;

    if (!dryRun && input.review !== false && shouldReview && !(input.astEditOps && input.astEditOps.length > 0) && resolvedModel && patchFacts.length > 0 && !patchFacts.every(f => isTestFile(f.filePath))) {
      try {
        const { chatLocal } = await import('../../providers/ollama-local.js');
        const diff = patches.map(p => p.unifiedDiff).join('\n');
        result.review = await reviewPatch({
          instruction: input.goal,
          diff,
          model: resolvedModel,
          chat: async (prompt) => (await chatLocal(resolvedModel as string, [
            { role: 'system', content: 'You are a strict, concise code reviewer. Follow the reply format exactly.' },
            { role: 'user', content: prompt },
          ], { temperature: 0, maxTokens: 400 })).content,
        });
        if (result.review.verdict === 'blocked') {
          reviewBlocked = true;
          taskHadFailure = true;
          result.message = `Not applied: the independent reviewer found a concrete failing case. ${result.review.findings.filter(f => f.blocking).map(f => f.text).join(' | ')}`;
        }
      } catch {
        result.review = { verdict: 'skipped', findings: [], model: resolvedModel ?? undefined };
      }
    }

    let verifyWithheld = false;
    let verifyManual = false;
    if (!dryRun && input.resolve?.action === 'apply' && input.verifyCommand && patches.length > 0) {
      const assessment = assessPatchesForVerify(patchFacts, input.verifyCommand);
      if (!assessment.suspicious && assessment.manualRun) {
        // Tests were written or changed by the agent: apply the edit, but never execute them here.
        verifyManual = true;
        result.verification = {
          command: input.verifyCommand, status: 'needs_user', ok: false, baselineOk: false,
          exitCode: null, timedOut: false, outputTail: '', durationMs: 0, reasons: assessment.manualReasons,
        };
        result.message = `Applied. The agent changed tests, so it did not run them. Run "${input.verifyCommand}" yourself and send its exit code and output back as verifyReport (a failure comes back as a debugger brief for the next attempt).`;
      }
      if (assessment.suspicious) {
        verifyWithheld = true;
        result.verification = {
          command: input.verifyCommand, status: 'needs_user', ok: false, baselineOk: false,
          exitCode: null, timedOut: false, outputTail: '', durationMs: 0, reasons: assessment.reasons,
        };
        result.message = `Not applied: ${assessment.reasons.join('; ')}. Review the diff. To proceed, apply without verifyCommand, run \`${input.verifyCommand}\` yourself, and send its exit code and output back as verifyReport.`;
      }
    }
    // A generation that produced nothing for a new or empty file leaves a blank patch. Writing it used to throw,
    // and the repair loop treats a thrown error as final, so the reason the model's reply was unusable never reached it.
    // Not applied instead: the failure diagnostic becomes the retry brief.
    const blankPatchFiles = !dryRun ? patches.filter(p => !p.fullPatchedContent?.trim()).map(p => p.filePath) : [];
    for (const f of blankPatchFiles) {
      if (!result.diagnostics.some(d => d.filePath === f && d.severity === 'error')) {
        result.diagnostics.push({ filePath: f, message: 'The model produced no usable content for this file, so nothing was written.', severity: 'error', source: 'llm-patch' });
      }
    }
    const blankPatch = blankPatchFiles.length > 0;
    if (!dryRun && input.resolve?.action === 'apply' && patches.length > 0 && !verifyWithheld && !reviewBlocked && !blankPatch) {
      for (const patch of patches) {
        assertPatchPathAllowed(workspaceRoot, patch.filePath);
      }
      // Does the check pass BEFORE the edit? If it already fails, a failure afterwards proves nothing
      // about the patch, so it is reported but not used as a gate.
      caTrace('edit done; baseline check');
      // the same tree was usually just checked by the previous attempt's after-check (#108)
      if ((input.verifyCommand || hasVerifySteps) && !verifyManual) verifyBaseline = await runConfiguredVerify(patches.map(p => p.filePath));
      caTrace('baseline check done', (verifyBaseline as { cached?: boolean } | undefined)?.cached ? 'cached' : '');
      // Step 1: Snapshot original files into CAS before modifying
      const preApplyMap: Record<string, string> = {};
      const preHistoryMap: Record<string, string | null> = {};
      for (const patch of patches) {
        const fullPath = path.resolve(workspaceRoot, patch.filePath);
        if (await fs.pathExists(fullPath)) {
          const original = await fs.readFile(fullPath, 'utf-8');
          preApplyMap[patch.filePath] = original;
          preHistoryMap[patch.filePath] = original;
        } else {
          // Brand-new file: record a null slot so undo_file can delete it (R1).
          preHistoryMap[patch.filePath] = null;
        }
      }

      // Per-file undo history (depth CAS_FILE_HISTORY_DEPTH, default 3): the
      // pre-apply versions are recorded BEFORE the transactional write so an
      // interrupted apply still leaves a consistent newest-first buffer behind.
      globalCasStore.recordFileVersions(workspaceRoot, preHistoryMap);

      const checkpoint = globalCasStore.createCheckpoint(
        sessionId,
        `Pre-apply snapshot before '${input.goal}'`,
        preApplyMap
      );
      result.checkpointId = checkpoint.checkpointId;

      // Step 2: Transactional write across all files (temp files + atomic renames)
      const tempWrites: Array<{ tmpPath: string; fullPath: string }> = [];
      try {
        for (const patch of patches) {
          const fullPath = path.resolve(workspaceRoot, patch.filePath);
          if (!patch.fullPatchedContent?.trim()) {
            throw new Error(`Refusing to write empty patch for ${patch.filePath} — content was blank`);
          }
          const tmpPath = `${fullPath}.oagent.${sessionId}.tmp`;
          await fs.ensureDir(path.dirname(fullPath));
          await fs.writeFile(tmpPath, patch.fullPatchedContent, 'utf-8');
          tempWrites.push({ tmpPath, fullPath });
        }

        // Commit all renames atomically
        for (const { tmpPath, fullPath } of tempWrites) {
          await fs.rename(tmpPath, fullPath);
        }
        for (const patch of patches) structureDag.updateFile(patch.filePath, patch.fullPatchedContent);
      } catch (writeErr: any) {
        // Rollback any temporary files on error
        for (const { tmpPath } of tempWrites) {
          try { await fs.remove(tmpPath); } catch { /* ignore */ }
        }
        throw writeErr;
      }

      // R2: persist CAS state (checkpoint manifest + per-file undo history)
      // right after the writes commit, so a restart can still rollback/undo
      // this apply. Best-effort: a failed flush must never fail the apply —
      // in-memory CAS stays authoritative for this session either way.
      await globalCasStore.flushCasToDisk().catch((flushErr: any) => {
        result.diagnostics.push({
          filePath: patches[0]?.filePath || 'unknown',
          message: `CAS disk persistence flush failed (in-memory checkpoint still valid for this session): ${flushErr?.message || flushErr}`,
          severity: 'warning',
          source: 'llm-patch',
        });
      });
    }

    result.anchors = anchors;
    result.patchPlan = patches;
    result.patchSummary = patches.map(p => p.unifiedDiff).join('\n');

    // ── Step 5: LSP Verify (OMP-style multi-language dispatcher) ─────────────
    result.pipelineStage = 'verify';
    const diagnosticsList: DiagnosticResult[] = [];

    if (input.verifyLspDiagnostics !== false || input.lspAction) {
      for (const patch of patches) {
        const fileDiags = await dispatchLspDiagnostics(patch, workspaceRoot);
        diagnosticsList.push(...fileDiags);

        // Extract symbols for TS/JS files
        if (/\.(ts|tsx|js|jsx)$/i.test(patch.filePath)) {
          patch.symbols = await extractTsMorphSymbols(patch.filePath, patch.fullPatchedContent);
        }
      }
    }

    result.diagnostics.push(...diagnosticsList, ...noopWarnings);
    if (dryRun && noopFiles > 0 && noopFiles === patches.length) {
      // dryRun:true never calls a model, so every entry is the unchanged file; say so instead of
      // letting an empty diff read as "the agent proposed nothing useful".
      result.message = 'dryRun:true only enumerates files; no model was run, so there is no proposal. Re-run with dryRun:false (then resolve:{action:"apply"}) to generate and apply an edit.';
    }
    result.pipelineStage = 'completed';
    // applied = true only when patches were actually written to disk
    result.applied = !dryRun && input.resolve?.action === 'apply' && !verifyWithheld && !reviewBlocked && !blankPatch;
    if (result.applied && noopFiles === patches.length && (result.symbolLoss?.length || 0) > 0) {
      result.applied = false;
      result.message = `${result.message ? result.message + ' ' : ''}Refused to apply changes: unmentioned symbols were lost (${result.symbolLoss!.join(', ')}).`;
    }
    if (result.applied) { globalEpisodicCache.flush().catch(() => {}); }
    if (result.applied && noopFiles > 0 && noopFiles < patches.length) {
      result.partialApply = true;
      const noopNames = noopWarnings.map(w => w.filePath).join(', ');
      result.message = `${result.message ? result.message + ' ' : ''}Warning: ${noopNames} had no changes produced by the model.`;
    }

    // Behavioural gate: re-run the check on the patched workspace. A regression (passed before,
    // fails now) is an error diagnostic, which the post-apply gate below turns into an automatic
    // rollback from the CAS checkpoint.
    if (result.applied && (input.verifyCommand || hasVerifySteps) && verifyBaseline) {
      caTrace('check after apply');
      const after = (await runConfiguredVerify(patches.map(p => p.filePath)))!;
      caTrace('check done', `ok=${after.ok}`);
      result.verification = {
        command: verifyLabel,
        status: after.ok ? 'passed' : (verifyBaseline.ok ? 'regressed' : 'not_green'),
        ok: after.ok,
        baselineOk: verifyBaseline.ok,
        exitCode: after.exitCode,
        timedOut: after.timedOut,
        outputTail: after.outputTail,
        failedCases: after.failedCases,
        baselineFailedCases: verifyBaseline.failedCases,
        ...(verifyBaseline.ok ? {} : { baselineBrief: buildRepairBrief({ command: verifyLabel, exitCode: verifyBaseline.exitCode, timedOut: verifyBaseline.timedOut, outputTail: verifyBaseline.outputTail, failedCases: verifyBaseline.failedCases, patchedFiles: patches.map(p => p.filePath) }) }),
        durationMs: after.durationMs,
        ...(after.logFilePath ? { logFilePath: after.logFilePath } : {}),
      };
      if (!after.ok) {
        const regression = verifyBaseline.ok;
        const d: DiagnosticResult = {
          filePath: '(verifyCommand)',
          message: regression
            ? `verifyCommand "${verifyLabel}" passed before the edit and fails after it${after.timedOut ? ' (timed out)' : ` (exit ${after.exitCode})`}; the edit is being rolled back. Output tail:
${after.outputTail}`
            : `verifyCommand "${verifyLabel}" was already failing before the edit, so it is not used as a gate. Output tail:
${after.outputTail}`,
          severity: regression ? 'error' : 'warning',
          source: 'verify-command',
        };
        diagnosticsList.push(d);
        result.diagnostics.push(d);
        // regressed: rolled back below. not_green (it was failing before too): kept, so a retry can build
        // on it; either way the failing output becomes a debugger brief for the next attempt.
        taskHadFailure = true;
        {
          result.verification.repairBrief = buildRepairBrief({
            command: verifyLabel, exitCode: after.exitCode, timedOut: after.timedOut, outputTail: after.outputTail, failedCases: after.failedCases,
            // what failed before this edit, and what it deleted, so the brief can say "you broke these" (#109)
            baselineFailedCases: informativeBaseline(verifyBaseline),
            deletedLines: patchFacts.flatMap(f => deletedLines(f.before, f.after)).slice(0, 15),
            missingExports: exportGaps(activeGoal, patches.map(p => ({ filePath: p.filePath, content: p.fullPatchedContent }))),
            patchedFiles: patches.map(p => p.filePath),
            fileContents: Object.fromEntries(patches.filter(p => typeof p.fullPatchedContent === 'string').map(p => [p.filePath, p.fullPatchedContent as string])),
          });
        }
      }
    }

    // Post-apply verification gate: diagnostics above were computed AFTER the
    // write already landed (Step 5 runs after Step 4c) — without this, a
    // patch with real compiler errors still stays on disk, diagnostics or not.
    // Observed live: an LLM-hallucinated full-file replacement produced 22
    // real TS errors (unresolved names, syntax errors) and was still applied.
    // A CAS checkpoint already exists for this apply — use it to roll back
    // automatically rather than leave broken code on disk.
    if (result.applied && result.checkpointId) {
      // runTsMorphCheck's per-file in-memory project has no lib.d.ts or sibling
      // modules loaded (by design — see its own comment), so semantic TS
      // diagnostics (code >= 2000: "Cannot find module", "Cannot find name
      // Buffer/path", etc.) are known, accepted noise on ANY real file with
      // relative imports or Node globals — not a corruption signal. Syntax
      // errors (code < 2000: malformed grammar) ARE reliable regardless of
      // missing project context, and non-ts-morph sources (subprocess: full
      // python/go/rustc compiles) are already trustworthy in full.
      const hasErrorDiagnostics = diagnosticsList.some(d =>
        d.severity === 'error' && !(d.source === 'ast-syntactic' && typeof d.code === 'number' && d.code >= 2000)
      );
      if (hasErrorDiagnostics) {
        taskHadFailure = true;
        try {
          const { restoredCount, files } = await globalCasStore.restoreCheckpointToDisk(result.checkpointId, workspaceRoot);
          // The CAS checkpoint only captures files that existed BEFORE this run
          // (Step 4c's preApplyMap) — it has no prior version of a brand-new
          // file to restore, so restoring it is a no-op for those. Delete them
          // directly instead, or a broken new file survives while the result
          // claims a clean rollback happened.
          const deletedNewFiles: string[] = [];
          for (const patch of patches) {
            if (patch.isNewFile) {
              const fullPath = path.resolve(workspaceRoot, patch.filePath);
              await fs.remove(fullPath).catch(() => {});
              deletedNewFiles.push(patch.filePath);
            }
          }
          result.applied = false;
          result.restoredFiles = [...files, ...deletedNewFiles];
          // Hand the compiler messages to a retry (the loop would otherwise see only a silent rollback).
          const syntaxBrief = buildSyntaxBrief(diagnosticsList);
          if (syntaxBrief) result.rollbackBrief = syntaxBrief;
          result.patchSummary = `Automatically rolled back ${restoredCount} file(s)${deletedNewFiles.length ? ` and removed ${deletedNewFiles.length} newly-created file(s)` : ''}: the applied patch introduced ${diagnosticsList.filter(d => d.severity === 'error').length} compiler error(s), which usually means the LLM's output doesn't actually belong to the target file. Checkpoint: ${result.checkpointId}. Re-run with a more explicit goal, astEditOps, or action:"resume".`;
        } catch (rollbackErr: any) {
          result.diagnostics.push({
            filePath: patches[0]?.filePath || 'unknown',
            message: `Applied patch introduced compiler errors AND automatic rollback failed (${rollbackErr.message}) — file(s) may be left in a broken state. Checkpoint ${result.checkpointId} is still available for manual rollback via resolve:{action:"rollback"}.`,
            severity: 'error',
            source: 'llm-patch',
          });
        }
      }
    }

    // Update tasks.md state if executing a tasks DAG. Blackboard: record what
    // actually happened this resume (not just flip a checkbox) — a failed
    // attempt stays 'pending' so the next resume retries the SAME task, with
    // this attempt's outcome visible in its log rather than silently lost.
    if (loadedTasks && nextPendingTask && !dryRun) {
      const succeeded = !taskHadFailure && codingTaskSucceeded({
        applied: !!result.applied,
        error: result.error,
        diagnostics: result.diagnostics,
        patches: result.patchPlan,
      });
      nextPendingTask.status = succeeded ? 'completed' : 'pending';
      const outcomeParts = [
        `resume#${taskResumeCount}`,
        `files=[${result.relevantFiles.join(', ')}]`,
        result.modelUsed ? `model=${result.modelUsed}` : 'model=none',
        `applied=${!!result.applied}`,
        `diagnostics=${result.diagnostics.length}`,
      ];
      if (!succeeded) {
        outcomeParts.push(result.error ? `error="${result.error}"` : 'outcome=failed (see diagnostics)');
      }
      (nextPendingTask.log ??= []).push(`${new Date().toISOString()} ${outcomeParts.join(' ')}`);

      let tasksMarkdown = withAgentThoughtContextApproval(serializeTasksMarkdown(planGoal, loadedTasks), thoughtContextApproved);
      if (result.hypotheses) tasksMarkdown = withHypothesisSummary(tasksMarkdown, result.hypotheses);
      await withFileLock(tasksFilePath, async () => {
        await fs.writeFile(tasksFilePath, tasksMarkdown, 'utf-8');
      });
      result.tasksPlan = loadedTasks;
      result.tasksFile = 'tasks.md';
      const remaining = loadedTasks.filter(t => t.status === 'pending');
      if (remaining.length > 0) {
        result.isPaused = true;
        result.status = 'paused';
      }
    }

  } catch (err: any) {
    result.error = err.message || String(err);
  }

  return finalizeResult();
}
