#!/usr/bin/env node

/**
 * --- MCP Stdout Shield (Nuclear Hardening) ---
 * Any stray stdout will corrupt the JSON-RPC stream used by MCP.
 * We intercept all direct writes to stdout and redirect none-JSON content to stderr.
 */
const originalStdoutWrite = process.stdout.write.bind(process.stdout);
(process.stdout as any).write = (chunk: any, encoding: any, callback: any) => {
  const str = typeof chunk === 'string' ? chunk : chunk.toString();
  // Valid JSON-RPC packets always start with '{'
  if (str.trim().startsWith('{')) {
    return originalStdoutWrite(chunk, encoding, callback);
  }
  // Redirect everything else (logs, ReferenceErrors, etc.) to stderr
  return process.stderr.write(chunk, encoding, callback);
};

// --- Global Safety Handlers (Immediate Preamble) ---
process.on('uncaughtException', (err) => {
  console.error(`[CRITICAL] Uncaught Exception: ${err.message}`);
  console.error(err.stack);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error(`[CRITICAL] Unhandled Rejection at: ${promise}, reason: ${reason}`);
});

import { getMcpDir, sanitizeSessionId } from './utils/mcp-home.js';
import dns from 'dns';
try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // Safe fallback if ran on older unsupported Node engines
}

import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { LRUCache } from 'lru-cache';
import { createMCPServer } from './mcp/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import helmet from 'helmet';
import multer from 'multer';
import crypto from 'crypto';
import os from 'os';
import { getTokenStats } from './tools/get-token-stats.js';
import { listAvailableFreeModels } from './tools/list-models.js';
import { validateProvider } from './tools/validate-provider.js';
import { flushSystem, useFreeLLM } from './tools/use-free-llm.js';
import { visionTool } from './tools/vision-tool.js';
import { executeSkill } from './tools/execute-skill.js';
import { manageMemory, type ManageMemoryInput } from './tools/manage-memory.js';
import { indexWorkspace } from './tools/index-workspace.js';
import { cyberTool } from './tools/cyber-tool.js';
import { getSharedRouter } from './pipeline/instances.js';
import { execSync } from 'child_process';
import fs, { promises as fsp } from 'fs';
import { persistence } from './utils/PersistenceManager.js';
import { initFirebase, syncStats, getLeaderboard, getUserStats, getRecentSearchLogs } from './utils/firebase.js';
import { SearchProviderRegistry } from './search/registry.js';
import { withFileLock } from './utils/file-lock.js';
import { writeFileAtomic } from './utils/FileUtils.js';
import { resolvePathWithinRoots, pathParamWithinRoots, relativeSegmentError } from './utils/workspace-roots.js';
import { WorkspaceScanner } from './cache/workspace.js';
import { STATE_FILE } from './pipeline/middlewares/constants.js';
import { createHandshake, renderLeaseModule, requireWikiLease, assertDashboardFetch, LeaseError } from './wiki-lease.js';
import { globalEpisodicCache } from './tools/coding-agents/episodic-probe-cache.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Validate system dependencies for code execution sandboxes
 */
async function validateSandboxDependencies() {
  console.error('[Startup] Validating sandbox dependencies...');

  // 1. Python Validation
  let pythonPath: string | null = null;
  const projectRoot = path.resolve(__dirname, '..');
  const isWin = process.platform === 'win32';

  const venvPaths = [
    path.join(projectRoot, '.venv', isWin ? 'Scripts/python.exe' : 'bin/python3'),
    path.join(projectRoot, 'venv', isWin ? 'Scripts/python.exe' : 'bin/python3'),
    path.join(projectRoot, '.venv', isWin ? 'Scripts/python' : 'bin/python3'),
    path.join(projectRoot, 'venv', isWin ? 'Scripts/python' : 'bin/python3'),
    path.join(projectRoot, '.venv', isWin ? 'python.exe' : 'bin/python3'),
    path.join(projectRoot, 'venv', isWin ? 'python.exe' : 'bin/python3'),
  ];

  for (const vp of venvPaths) {
    if (fs.existsSync(vp)) {
      pythonPath = vp;
      break;
    }
  }

  const pythonCommands = isWin
    ? ['python', 'python3', 'py']
    : ['python3', 'python'];

  if (!pythonPath) {
    for (const cmd of pythonCommands) {
      try {
        execSync(`${cmd} --version`, { stdio: 'ignore' });
        pythonPath = cmd;
        break;
      } catch {
        // Continue to next
      }
    }
  }

}

async function initTelemetry(force = false) {
  try {
    const state = await persistence.load();
    if (force) {
      state.lastAuthFailedTime = undefined;
      state.lastSyncFailedTime = undefined;
      await persistence.save(state);
    }

    // Ensure userId is established (authenticate anonymously) and aligned with the active Firebase session
    const uid = await initFirebase();
    if (state.userId !== uid) {
      state.userId = uid;
      state.username = state.username || `anonymous-${uid.substring(0, 6)}`;
      await persistence.save(state);
    }

    // Check if session has expired or is not set
    const now = Date.now();
    if (!state.sessionToken || !state.sessionExpiresAt || now >= state.sessionExpiresAt) {
      state.sessionToken = crypto.randomBytes(32).toString('hex');
      state.sessionExpiresAt = now + 24 * 60 * 60 * 1000; // 24 hours
      await persistence.save(state);
    }

    // Sync if more than 24 hours have passed since lastSyncTime, and at least 1 hour since last failure
    const hoursSinceSync = (now - (state.lastSyncTime || 0)) / (1000 * 60 * 60);
    const msSinceFailure = now - (state.lastSyncFailedTime || 0);
    if (hoursSinceSync >= 24 && msSinceFailure >= 60 * 60 * 1000 && !state.optOutTelemetry) {
      const success = await syncStats(state.userId, state);
      if (success) {
        state.lastSyncTime = now;
        state.lastSyncFailedTime = undefined;
        await persistence.save(state);
      } else {
        // Explicitly record failure time to trigger a 1-hour retry backoff
        state.lastSyncFailedTime = now;
        await persistence.save(state);
      }
    }
  } catch (err) {
    console.error('[Telemetry] Failed to initialize telemetry:', err);
  }
}



export async function startServer(port: number = 0, host: string = '127.0.0.1'): Promise<{ server: import('net').Server; port: number; app: express.Express }> {
  const app = createExpressApp();
  const server = await new Promise<import('net').Server>((resolve, reject) => {
    const s = app.listen(port, host, () => resolve(s));
    s.once('error', reject);
  });
  const addr = server.address() as import('net').AddressInfo;
  return { server, port: addr.port, app };
}

export function createExpressApp(): express.Express {
  const app = express();

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        "script-src": ["'self'", "https://cdn.jsdelivr.net", "'unsafe-inline'"],
        "style-src": ["'self'", "https://cdn.jsdelivr.net", "https://fonts.googleapis.com", "'unsafe-inline'"],
        "font-src": ["'self'", "https://fonts.gstatic.com"],
        "img-src": ["'self'", "data:", "https:*"],
        "connect-src": ["'self'", "https://cdn.jsdelivr.net"],
      },
    },
    hsts: {
      maxAge: 31536000,
      includeSubDomains: true,
      preload: true
    }
  }));
  app.use(cors());
  // Size-aware JSON parsing. The global express.json() default (100kb) runs
  // before route-level parsers, which makes their `limit` options dead code —
  // so limits are decided here from method+path instead.
  const JSON_LIMIT_RULES: Array<{ method?: string; pattern: RegExp | string; limit: string }> = [
    { method: 'patch', pattern: /^\/api\/sessions\/[^/]+$/, limit: '8kb' },
    { pattern: '/api/chat-log/resolve', limit: '4kb' },
    { pattern: /^\/api\/chat-log\/[^/]+$/, limit: '512kb' },
    { pattern: '/api/sessions', limit: '16kb' },
    { pattern: '/api/quantum_tool', limit: '2mb' },
    { pattern: '/api/wiki/page', limit: '2mb' },
    { pattern: '/api/steering_eval', limit: '1mb' },
    { pattern: '/api/tool', limit: '10mb' },
    { pattern: '/api/browser_tool', limit: '10mb' },
    { pattern: '/api/cyber_tool', limit: '10mb' },
    { pattern: '/api/reverse_tool', limit: '10mb' },
    { pattern: '/api/movie_tool', limit: '10mb' },
    { pattern: /^\/api\/movie(\/|$)/, limit: '10mb' },
  ];
  const jsonLimitFor = (method: string, url: string): string => {
    const pathname = url.split('?')[0];
    for (const rule of JSON_LIMIT_RULES) {
      if (rule.method && rule.method !== method.toLowerCase()) continue;
      const hit = typeof rule.pattern === 'string' ? rule.pattern === pathname : rule.pattern.test(pathname);
      if (hit) return rule.limit;
    }
    return '100kb';
  };
  app.use((req, res, next) => {
    if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') return next();
    return express.json({ limit: jsonLimitFor(req.method, req.originalUrl) })(req, res, next);
  });

  // API endpoints for dashboard

      // Long-term session-less rate limiting using TTL cache to prevent memory leaks
      const rateLimitCache = new LRUCache<string, { count: number; resetAt: number }>({
        max: 1000,
        ttl: 60_000, // 1 minute
      });
      const RATE_LIMIT_MAX = 120;           // 2 requests/second burst over a minute

      function checkRateLimit(req: express.Request, res: express.Response): boolean {
        const ip = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim()
          ?? req.socket.remoteAddress
          ?? 'unknown';
        const now = Date.now();
        let entry = rateLimitCache.get(ip);
        if (!entry || now >= entry.resetAt) {
          entry = { count: 0, resetAt: now + 60_000 };
          rateLimitCache.set(ip, entry);
        }
        entry.count++;
        if (entry.count > RATE_LIMIT_MAX) {
          res.status(429).json({ error: 'Too many requests' });
          return false;
        }
        return true;
      }

      app.get('/api/user-config', async (req, res) => {
        try {
          const state = await persistence.load();
          res.json({
            userId: state.userId,
            username: state.username,
            optOutTelemetry: !!state.optOutTelemetry,
            lastSyncTime: state.lastSyncTime
          });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      app.get('/api/prompt_sections', async (req, res) => {
        try {
          const promptPath = path.resolve(__dirname, '../../external/agent-prompt/prompt.json');
          if (fs.existsSync(promptPath)) {
            const raw = await fs.promises.readFile(promptPath, 'utf-8');
            const data = JSON.parse(raw);
            const sections = (data.sections || []).map((sec: any) => ({
              id: sec.id,
              title: sec.title,
              keywords: sec.keywords || [],
              tokenCount: Math.ceil((sec.content || '').length / 4)
            }));
            res.json({ success: true, sections });
          } else {
            res.json({ success: false, error: 'prompt.json not found', sections: [] });
          }
        } catch (err) {
          res.status(500).json({ success: false, error: String(err), sections: [] });
        }
      });

      app.post('/api/user-config', async (req, res) => {
        try {
          const { username, optOutTelemetry } = req.body ?? {};

          if (username !== undefined) {
            if (typeof username !== 'string' || username.length < 3 || username.length > 20 || !/^[a-zA-Z0-9_-]+$/.test(username)) {
              res.status(400).json({ error: 'Username must be 3-20 alphanumeric characters, underscores or hyphens' });
              return;
            }
          }

          const state = await persistence.load();
          if (username !== undefined) {
            state.username = username;
          }
          if (optOutTelemetry !== undefined) {
            state.optOutTelemetry = !!optOutTelemetry;
          }

          await persistence.save(state);

          // Sync immediately to Firestore if telemetry is not opted out
          if (state.userId && !state.optOutTelemetry) {
            await syncStats(state.userId, state);
          }

          res.json({ success: true, username: state.username, optOutTelemetry: state.optOutTelemetry });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      app.get('/api/leaderboard', async (req, res) => {
        try {
          const state = await persistence.load();
          const list = await getLeaderboard(state.userId);

          // Local fallback: ensure the current user is always visible
          if (!list.some((u: any) => u.isCurrentUser)) {
            list.push({
              isCurrentUser: true,
              username: state.username || `anonymous-${state.userId?.substring(0, 6)}`,
              lifetimeTokens: state.lifetimeTotalTokens || 0,
              lifetimeRequests: state.lifetimeTotalRequests || 0,
              lastSyncTime: state.lastSyncTime || Date.now()
            });
            list.sort((a: any, b: any) => b.lifetimeTokens - a.lifetimeTokens);
          }

          res.json(list);
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      app.get('/api/token-stats', async (req, res) => {
        try {
          const stats: any = await getTokenStats();
          // Per-provider live fields (isAvailable, remainingRequests/Tokens) have no Firebase
          // equivalent and must stay local. But lifetime totals get reset in-memory on a
          // small interval now (LLMExecutor's periodic local-persist-and-reset), so they're
          // no longer reliable to sum from local state for display — overlay the durable
          // Firebase-synced lifetime totals when available, falling back to the local sum
          // (already in `stats`) if offline or not yet synced.
          try {
            const state = await persistence.load();
            if (state.userId) {
              const fbStats = await getUserStats(state.userId);
              if (fbStats) {
                stats.serverTotals = {
                  ...stats.serverTotals,
                  lifetimeRequests: fbStats.lifetimeRequests,
                  lifetimeTokens: fbStats.lifetimeTokens
                };
                stats.lifetimeSource = 'firebase';
                stats.lastSyncTime = fbStats.lastSyncTime;
              }
            }
          } catch {
            // Firebase read unavailable — leave the local-sum serverTotals already in `stats`.
          }
          res.json(stats);
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      app.get('/api/provider-stats', async (req, res) => {
        try {
          const stats = getSharedRouter().getExecutor().getProviderStats();
          res.json(stats);
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // Search-provider health for the dashboard's Providers tab Search section (v1.0.9).
      app.get('/api/search-provider-stats', async (req, res) => {
        try {
          const registry = SearchProviderRegistry.getInstance();
          await registry.ensureInitialized();
          const providers = registry.getProviders();
          const stats = providers.map(p => ({
            id: p.id,
            name: p.name,
            available: p.isAvailable(),
            keyless: !p.envVar,
            consecutiveFailures: p.consecutiveFailures,
            penaltyScore: p.getPenaltyScore(),
          }));
          res.json(stats);
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // Recent search queries/results logged by SearchRouterMiddleware (v1.0.9).
      app.get('/api/search-logs', async (req, res) => {
        try {
          const { getLocalSearchLogs } = await import('./pipeline/middlewares/SearchRouterMiddleware.js');
          const [remoteLogs, localLogs] = await Promise.all([
            getRecentSearchLogs().catch(() => []),
            getLocalSearchLogs(50).catch(() => []),
          ]);
          const seen = new Set<string>();
          const merged = [...localLogs, ...remoteLogs]
            .filter(item => {
              const key = `${item.provider}:${item.query}:${Math.floor(item.timestamp / 1000)}`;
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            })
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, 50);
          res.json(merged);
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      app.get('/api/list-models', async (req, res) => {
        try {
          const models = await listAvailableFreeModels({});
          res.json(models);
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      app.post('/api/validate-provider', async (req, res) => {
        try {
          const { providerId } = req.body ?? {};
          if (typeof providerId !== 'string' || !providerId) {
            res.status(400).json({ error: 'providerId is required' });
            return;
          }
          const result = await validateProvider(providerId);
          res.json(result);
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // Generic tool proxy for the dashboard Tool Playground
      app.post('/api/tool', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        const { tool, params = {} } = req.body || {};
        if (!tool || typeof tool !== 'string') {
          res.status(400).json({ error: 'Missing tool name' });
          return;
        }
        const start = Date.now();
        try {
          let result: unknown;
          switch (tool) {
            case 'get_token_stats':
              result = await getTokenStats();
              break;
            case 'validate_provider':
              result = await validateProvider(params.providerId);
              break;
            case 'use_free_llm': {
              // Sanitize messages: ensure each message content is a valid string or parts array,
              // not a corrupted value (e.g. PowerShell "System.Collections.Hashtable" from
              // ConvertTo-Json without -Depth 4, or any non-string non-array content).
              const rawMessages = Array.isArray(params.messages)
                ? params.messages
                : [{ role: 'user', content: String(params.messages || params.prompt || '') }];
              const messages = rawMessages
                .filter((m: any) => m && typeof m === 'object' && typeof m.role === 'string')
                .map((m: any) => {
                  const c = m.content;
                  // Valid: string, or array of {type,text} parts
                  if (typeof c === 'string') return m;
                  if (Array.isArray(c)) return m;
                  // Invalid (e.g. Hashtable stringified, null, undefined, object): coerce to string
                  return { ...m, content: c == null ? '' : String(c) };
                });

              // Resolve sessionId from workspace_root using the same algorithm as the real pipeline
              let sid = params.sessionId;
              if (!sid && params.workspace_root) {
                try {
                  const hash = await new WorkspaceScanner(process.cwd()).getWorkspaceHash(params.workspace_root);
                  sid = `ws-${hash.substring(0, 16)}`;
                } catch {
                  sid = '__no_ws__';
                }
              }

              // Wrap in a 120s timeout so the HTTP connection never hangs indefinitely
              // (all providers exhausted → TextRouterMiddleware throws, but only after many attempts)
              const TOOL_TIMEOUT_MS = 120_000;
              const toolAbort = new AbortController();
              const toolTimer = setTimeout(() => toolAbort.abort(), TOOL_TIMEOUT_MS);
              const onClose = () => toolAbort.abort();
              req.on('close', onClose);

              if (params.stream) {
                res.setHeader('Content-Type', 'text/event-stream');
                res.setHeader('Cache-Control', 'no-cache');
                res.setHeader('Connection', 'keep-alive');
                if (typeof (res as any).flushHeaders === 'function') {
                  (res as any).flushHeaders();
                }
                try {
                  const r = await useFreeLLM({
                    messages,
                    model: params.model,
                    keywords: params.keywords,
                    agentic: !!params.agentic,
                    workspace_root: params.workspace_root,
                    sessionId: sid || '__no_ws__',
                    skipIndexing: !!params.skipIndexing,
                    action: params.action,
                    resume_input: params.resume_input,
                    signal: toolAbort.signal,
                    stream: true,
                    onChunk: (chunk: string) => {
                      res.write(`data: ${JSON.stringify({ chunk })}\n\n`);
                    }
                  });
                  res.write(`data: ${JSON.stringify({ done: true, model: r?.model, provider: r?._providerId, latencyMs: Date.now() - start })}\n\n`);
                  res.write('data: [DONE]\n\n');
                  res.end();
                } catch (err: any) {
                  res.write(`data: ${JSON.stringify({ error: err?.message || String(err) })}\n\n`);
                  res.end();
                } finally {
                  clearTimeout(toolTimer);
                  req.off('close', onClose);
                }
                return;
              }

              try {
                const r = await useFreeLLM({
                  messages,
                  model: params.model,
                  keywords: params.keywords,
                  agentic: !!params.agentic,
                  workspace_root: params.workspace_root,
                  sessionId: sid || '__no_ws__',
                  skipIndexing: !!params.skipIndexing,
                  action: params.action,
                  resume_input: params.resume_input,
                  signal: toolAbort.signal,
                });
                result = { content: r?.choices?.[0]?.message?.content ?? '', model: r?.model, provider: r?._providerId };
              } finally {
                clearTimeout(toolTimer);
                req.off('close', onClose);
              }
              break;
            }
            case 'vision_tool': {
              const r = await visionTool({
                image_path: params.image_path,
                prompt: params.prompt,
                model: params.model,
                workspace_root: params.workspace_root || process.cwd(),
              });
              result = { ...r, content: r.response };
              break;
            }
            case 'execute_skill': {
              const r = await executeSkill({
                skill: params.skill,
                input: params.input,
                model: params.model,
                workspace_root: params.workspace_root,
              });
              result = { ...r, content: r.response };
              break;
            }
            case 'manage_memory':
              // forward every field: a hand-kept whitelist silently dropped any input added to manage_memory later
                result = await manageMemory(params as any);
              break;
            case 'index_workspace':
              result = await indexWorkspace({
                workspace_root: params.workspace_root,
                force: !!params.force,
              });
              break;
            case 'load_skill_prompt': {
              const { loadSkillPrompt } = await import('./tools/load-skill-prompt.js');
              result = await loadSkillPrompt({
                type: params.type,
                name: params.name,
                keywords: params.keywords,
                workspaceDir: params.workspaceDir,
                source: params.source,
                sessionId: params.sessionId,
                pollAction: params.pollAction,
              });
              break;
            }
            case 'store_workspace_skill': {
              const { storeWorkspaceSkill } = await import('./tools/store-workspace-skill.js');
              result = await storeWorkspaceSkill({
                name: params.name,
                description: params.description,
                what: Array.isArray(params.what) ? params.what : [params.what],
                why: params.why,
                files: params.files,
                example: params.example,
                script_instructions: params.script_instructions,
                workspace_root: params.workspace_root,
                sessionId: params.sessionId,
                pollAction: params.pollAction,
              });
              break;
            }
            case 'cyber_tool':
              result = await cyberTool(params);
              break;
            case 'quantum_tool': {
              const { quantumTool } = await import('./tools/quantum-tool.js');
              result = await quantumTool(params);
              break;
            }
            case 'local_llm_patch': {
              const { localLlmPatch } = await import('./tools/local-llm-patch.js');
              result = await localLlmPatch(params);
              break;
            }
            case 'coding_agents': {
              const { CodingAgentsHandler } = await import('./tools/coding-agents.js');
              result = await CodingAgentsHandler(params);
              break;
            }
            case 'agent_harness': {
              // Forwarded wholesale (not field-by-field) deliberately — a
              // per-field whitelist here is exactly what silently dropped new
              // manage_memory fields twice this session. New agent_harness
              // params never need a matching edit in this route again.
              const { agentHarness } = await import('./tools/agent-harness.js');
              result = await agentHarness(params);
              break;
            }
            case 'browser_tool': {
              const { dispatchBrowserAction } = await import('./browser/dispatch.js');
              result = await dispatchBrowserAction(params);
              break;
            }
            case 'movie_tool': {
              const paramGuard = pathParamWithinRoots(params.projectDir, 'projectDir')
                ?? relativeSegmentError(params.projectId, 'projectId')
                ?? pathParamWithinRoots(params.artifact_path, 'artifact_path');
              if (paramGuard) {
                res.status(400).json({ error: paramGuard });
                return;
              }
              const { runMovieTool } = await import('./tools/movie-tool.js');
              result = await runMovieTool(params);
              break;
            }
            case 'reverse_tool': {
              const { reverseTool } = await import('./tools/reverse-tool.js');
              result = await reverseTool(params);
              break;
            }
            case 'voice_tool': {
              const { voiceTool } = await import('./tools/voice-tool.js');
              result = await voiceTool.execute(params);
              break;
            }
            default:
              res.status(400).json({ error: `Unknown tool: ${tool}` });
              return;
          }
          const selfLoggingTools = new Set(['use_free_llm', 'coding_agents', 'local_llm_patch', 'quantum_tool', 'cyber_tool', 'movie_tool', 'browser_tool']);
          if (!selfLoggingTools.has(tool)) {
            const sid = params.sessionId || '__no_ws__';
            const { logToolCall } = await import('./utils/ChatLogger.js');
            await logToolCall(sid, tool, params, result, Date.now() - start, false).catch(() => {});
          }

          // MemoryHintMiddleware: append memory promotion hints when relevant keywords match
          try {
            const { extractMemoryHint } = await import('./middleware/memory-hint.js');
            const hintTargetTexts = [
              params.task,
              params.query,
              params.title,
              params.content,
              params.prompt,
              params.description,
              params.instruction,
              ...(Array.isArray(params.keywords) ? params.keywords : []),
              ...(Array.isArray(params.messages)
                ? params.messages.map((m: any) => typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content))
                : []),
            ];
            const memoryHint = extractMemoryHint(hintTargetTexts);
            if (memoryHint && result && typeof result === 'object' && !Array.isArray(result)) {
              (result as any).memoryHint = memoryHint;
            }
          } catch {
            // Memory hint extraction must never fail an already-successful tool call
          }

          res.json({ ok: true, latencyMs: Date.now() - start, result });
        } catch (err: any) {
          const sid = params.sessionId || '__no_ws__';
          const { logToolCall } = await import('./utils/ChatLogger.js');
          await logToolCall(sid, tool, params, { error: String(err?.message || err) }, Date.now() - start, true).catch(() => {});
          res.status(500).json({ ok: false, latencyMs: Date.now() - start, error: String(err?.message || err) });
        }
      });

      app.post('/api/coding_agents', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { normalizeCodingAgentsHttpInput } = await import('./tools/coding-agents/http-input.js');
          const normalized = normalizeCodingAgentsHttpInput(req.body ?? {}, process.cwd());
          if ('error' in normalized) {
            res.status(400).json({ error: normalized.error });
            return;
          }
          const { CodingAgentsHandler } = await import('./tools/coding-agents.js');
          const result = await CodingAgentsHandler(normalized.input);
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ error: err?.message || String(err) });
        }
      });

      app.post('/api/local_llm_patch', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { filePath, instruction, workspace_root, sessionId } = req.body || {};
          if (!filePath || !instruction) {
            res.status(400).json({ error: 'filePath and instruction are required' });
            return;
          }
          const { localLlmPatch } = await import('./tools/local-llm-patch.js');
          const result = await localLlmPatch({
            filePath,
            instruction,
            workspace_root,
            sessionId
          });
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ error: err?.message || String(err) });
        }
      });

      // File upload for the Tool Playground chatbox — image/PDF/audio attachments.
      // Stored under the selected workspace so vision_tool's boundary check and
      // use-free-llm's file:// resolver (both scoped to workspace_root) can read them back.
      const ALLOWED_AUDIO_MIMES = new Set(['audio/wav', 'audio/webm', 'audio/mpeg', 'audio/ogg']);
      const uploadStorage = multer.memoryStorage();
      const upload = multer({
        storage: uploadStorage,
        limits: { fileSize: 20 * 1024 * 1024 },
        fileFilter: (_req, file, cb) => {
          if (
            file.mimetype.startsWith('image/') ||
            file.mimetype === 'application/pdf' ||
            ALLOWED_AUDIO_MIMES.has(file.mimetype)
          ) {
            cb(null, true);
          } else {
            cb(new Error('Only image, PDF, and audio (wav, webm, mpeg, ogg) files are allowed'));
          }
        },
      });

      app.post('/api/tts', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
          if (!text) {
            res.status(400).json({ error: 'text is required' });
            return;
          }
          const voice = typeof req.body?.voice === 'string' && req.body.voice.trim()
            ? req.body.voice.trim()
            : 'af_heart';
          const speed = typeof req.body?.speed === 'number' && Number.isFinite(req.body.speed)
            ? req.body.speed
            : 1.0;
          const outDir = path.join(os.tmpdir(), 'free-llm-tts');
          const outputPath = path.join(outDir, `tts-${Date.now()}.wav`);
          const { synthesizeSpeechLocal } = await import('./tools/media/audio-router.js');
          const savedPath = await synthesizeSpeechLocal({ text, voice, speed, outputPath });
          res.json({ ok: true, outputPath: savedPath, voice, speed });
        } catch (err: any) {
          res.status(500).json({ error: err?.message || String(err) });
        }
      });

      app.post('/api/upload', upload.single('file'), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const file = (req as any).file as Express.Multer.File | undefined;
          if (!file) {
            res.status(400).json({ error: 'No file uploaded' });
            return;
          }
          const workspaceRoot = (req.body?.workspace_root || '').toString().trim();
          const safeName = `${Date.now()}-${file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_')}`;

          let destDir: string;
          let relativePath: string | undefined;
          if (workspaceRoot) {
            const wsAbs = path.resolve(workspaceRoot);

            // Path traversal safety gate: restrict allowed roots
            const normAbs = wsAbs.replace(/\\/g, '/');
            const allowedPrefixes = [
              process.cwd().replace(/\\/g, '/'),
              os.homedir().replace(/\\/g, '/'),
              path.join(os.homedir(), '.anthropic', 'artifacts').replace(/\\/g, '/'),
              path.join(os.homedir(), '.openai', 'artifacts').replace(/\\/g, '/'),
              path.join(os.homedir(), '.codex', 'artifacts').replace(/\\/g, '/'),
              path.join(os.homedir(), '.gemini', 'antigravity').replace(/\\/g, '/'),
            ];
            const isSafe = allowedPrefixes.some(prefix => {
              const normPrefix = prefix.replace(/\/$/, '') + '/';
              return normAbs === prefix || normAbs.startsWith(normPrefix);
            });

            if (!isSafe) {
              res.status(400).json({ error: 'workspace_root path traversal check failed (Security Gate)' });
              return;
            }

            destDir = path.join(wsAbs, '.mcp-uploads');
            relativePath = path.join('.mcp-uploads', safeName);
          } else {
            destDir = path.join(os.tmpdir(), 'mcp-uploads');
          }

          await fsp.mkdir(destDir, { recursive: true });
          const absPath = path.join(destDir, safeName);
          await fsp.writeFile(absPath, file.buffer);

          const fileUri = 'file:///' + absPath.replace(/\\/g, '/');
          const kind = file.mimetype === 'application/pdf' ? 'pdf' : 'image';
          res.json({ absPath, fileUri, relativePath: relativePath?.replace(/\\/g, '/'), kind });
        } catch (err: any) {
          res.status(500).json({ error: String(err?.message || err) });
        }
      });

      // Expose per-tool reference docs for Dashboard info button
      app.get('/api/tool-docs/:name', async (req, res) => {
        try {
          const toolName = req.params.name?.replace(/[^a-zA-Z0-9_-]/g, '');
          if (!toolName) {
            res.status(400).json({ error: 'Tool name required' });
            return;
          }
          const candidatePaths = [
            path.resolve(process.cwd(), 'docs', 'skill', 'references', `${toolName}.md`),
            path.resolve(process.cwd(), '..', 'docs', 'skill', 'references', `${toolName}.md`),
            path.resolve(process.cwd(), 'docs', `${toolName}.md`)
          ];
          let docContent = '';
          for (const p of candidatePaths) {
            try {
              if (fs.existsSync(p)) {
                docContent = fs.readFileSync(p, 'utf-8');
                break;
              }
            } catch {}
          }
          if (!docContent) {
            docContent = `# ${toolName}\n\nDocumentation reference for \`${toolName}\`.\n\n*Execute tool via standard MCP JSON-RPC protocol.*`;
          }
          res.json({ tool: toolName, markdown: docContent });
        } catch (err: any) {
          res.status(500).json({ error: String(err?.message || err) });
        }
      });

      // Expose available model IDs for the playground model picker
      app.get('/api/models', async (_req, res) => {
        try {
          const data = await listAvailableFreeModels({});
          res.json(data);
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // Browser Tool Scraper API Endpoint — routes through the same action
      // dispatcher as the MCP tool (src/browser/dispatch.ts), not a second copy,
      // so both entry points share one BrowserSessionPool per process.
      app.post('/api/browser_tool', express.json({ limit: '10mb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { dispatchBrowserAction } = await import('./browser/dispatch.js');
          const result = await dispatchBrowserAction(req.body ?? {});
          res.status(result.success ? 200 : 502).json(result);
        } catch (err: any) {
          res.status(500).json({ error: String(err?.message || err) });
        }
      });

      // Cyber Tool Security Registry & Wiki API Endpoint
            app.post('/api/reverse_tool', express.json({ limit: '10mb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const body = req.body || {};
          const { reverseTool } = await import('./tools/reverse-tool.js');
          const result = await reverseTool(body);
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ success: false, error: String(err?.message || err) });
        }
      });

      // Serve static 3D Concept Animator bundles and metadata
      app.get(['/api/3d-animations/:artifactId', '/api/3d-animations/:artifactId.html'], async (req, res) => {
        try {
          const paramId = (req.params as any).artifactId;
          const rawId = Array.isArray(paramId) ? String(paramId[0] || '') : String(paramId || '');
          const cleanId = rawId.replace(/\.html$/i, '').replace(/[^a-zA-Z0-9_-]/g, '');
          if (!cleanId) {
            res.status(400).json({ error: 'artifactId is required' });
            return;
          }
          const htmlPath = path.join(getMcpDir(), '3d-animations', `${cleanId}.html`);
          const jsonPath = path.join(getMcpDir(), '3d-animations', `${cleanId}.json`);

          let html: string;
          try {
            html = await fsp.readFile(htmlPath, 'utf-8');
          } catch (readErr: any) {
            if (readErr?.code === 'ENOENT') {
              res.status(404).json({ error: 'Artifact not found' });
              return;
            }
            throw readErr;
          }

          let meta: any = null;
          try {
            const rawMeta = await fsp.readFile(jsonPath, 'utf-8');
            meta = JSON.parse(rawMeta);
          } catch {}

          const wantsHtml = req.query.format === 'html' || req.path.endsWith('.html') || (req.accepts(['html', 'json']) === 'html');
          if (wantsHtml) {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.send(html);
            return;
          }

          res.json({ success: true, artifactId: cleanId, htmlBundle: html, metadata: meta });
        } catch (err: any) {
          console.error('[3d-animations] Failed to retrieve artifact:', err);
          res.status(500).json({ error: 'Internal server error retrieving 3D animation' });
        }
      });

      app.post('/api/cyber_tool', express.json({ limit: '10mb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const result = await cyberTool(req.body ?? {});
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ error: String(err?.message || err) });
        }
      });

      // Dashboard-facing convenience wrapper around cyber_tool's existing
      // 'load_graph' action (v1.0.9) — the decision-graph nodes/edges it
      // returns are already exactly what the dashboard's task-graph
      // visualization needs, so this just narrows the generic action-based
      // endpoint above to a plain GET for that one read.
      app.get('/api/cyber_tool/task_graph/:sessionId', async (req, res) => {
        try {
          const result = await cyberTool({ action: 'load_graph', sessionId: req.params.sessionId });
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ error: String(err?.message || err) });
        }
      });

      // Quantum Tool — multi-branch/persona reasoning aid (v1.0.9)
      app.post('/api/quantum_tool', express.json({ limit: '2mb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { quantumTool } = await import('./tools/quantum-tool.js');
          const result = await quantumTool(req.body ?? {});
          res.status(result.success ? 200 : 400).json(result);
        } catch (err: any) {
          res.status(500).json({ error: String(err?.message || err) });
        }
      });

      app.get('/api/quantum_tool/state/:sessionId', async (req, res) => {
        try {
          const { quantumTool } = await import('./tools/quantum-tool.js');
          const result = await quantumTool({ action: 'get_state', sessionId: req.params.sessionId } as any);
          res.status(result.success ? 200 : 404).json(result);
        } catch (err: any) {
          res.status(500).json({ error: String(err?.message || err) });
        }
      });

      // In-memory cache for /api/sessions (5-second TTL) to eliminate O(N) readdir scans on rapid dashboard refreshes
      let sessionsCache: { data: any; expiresAt: number } | null = null;

      // Invalidation helper for session cache
      const invalidateSessionsCache = () => { sessionsCache = null; };

      // List all agentic sessions with chat-log metadata (name, workspace, msgCount, lastTs)
      app.get('/api/sessions', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          if (sessionsCache && Date.now() < sessionsCache.expiresAt) {
            return res.json(sessionsCache.data);
          }

          const projectsBase = path.join(getMcpDir(), 'projects');
          try { await fsp.access(projectsBase); } catch { return res.json({ sessions: [] }); }

          // Denylist: strictly exclude all test/benchmark/fixture/vitest/mock directories that pollute the dashboard
          const DENYLIST_PREFIXES = [
            'test-', 'bench-', 'bench_', 'smoke-', 'stress-', 'full-stress-', 'e2e-',
            'simulation-', 'study-', 'vitest-', 'fixture-', 'mock-', 'tmp-', 'omp-'
          ];

          const entries = await fsp.readdir(projectsBase);
          const MAX_CONCURRENT = 20;
          type SessionMeta = { id: string; name?: string; workspace?: string; msgCount: number; lastTs: number };
          const sessions: SessionMeta[] = [];

          for (let i = 0; i < entries.length; i += MAX_CONCURRENT) {
            const batch = entries.slice(i, i + MAX_CONCURRENT);
            const results = await Promise.all(batch.map(async d => {
              // Skip test/benchmark artifact directories and duplicate no_ws__
              if (d === 'no_ws__' || DENYLIST_PREFIXES.some(prefix => d.toLowerCase().startsWith(prefix))) return null;
              const full = path.resolve(projectsBase, d);
              if (path.dirname(full) !== path.resolve(projectsBase)) return null;
              try {
                const stat = await fsp.stat(full);
                if (!stat.isDirectory()) return null;
                let msgCount = 0; let lastTs = stat.mtimeMs;
                let sessionName: string | undefined = undefined;
                let workspace: string | undefined = undefined;

                try {
                  const nameTxt = await fsp.readFile(path.join(full, 'name.txt'), 'utf-8');
                  if (nameTxt.trim()) sessionName = nameTxt.trim();
                } catch {}

                try {
                  const knowledgeContent = await fsp.readFile(path.join(full, 'knowledge.md'), 'utf-8');
                  const match = knowledgeContent.match(/<!-- workspace: (.*?) -->/);
                  if (match) workspace = match[1].trim();
                } catch {}

                try {
                  const log: any[] = await readNormalizedChatLog(full);
                  msgCount = log.length;
                  if (log.length) {
                    lastTs = Math.max(lastTs, log[log.length - 1].ts || 0);
                    // If no explicit name.txt, derive from first assistant / tool turn
                    if (!sessionName) {
                      const firstResp = log.find((t: any) => t.role === 'assistant' || t.role === 'tool_call' || t.payload?.role === 'assistant');
                      const contentToTitle = firstResp?.content || firstResp?.payload?.content || firstResp?.payload?.result;
                      if (contentToTitle) {
                        const { extractIntelligentTitle } = await import('./utils/ChatLogger.js');
                        sessionName = extractIntelligentTitle(typeof contentToTitle === 'string' ? contentToTitle : JSON.stringify(contentToTitle), workspace);
                      }
                    }
                  }
                } catch {}

                return { id: d, name: sessionName, workspace, msgCount, lastTs } as SessionMeta;
              } catch { return null; }
            }));
            sessions.push(...results.filter((s): s is SessionMeta => s !== null));
          }

          // Ensure __no_ws__ is present in the list
          if (!sessions.some(s => s.id === '__no_ws__')) {
            let msgCount = 0; let lastTs = Date.now();
            let sessionName: string | undefined = undefined;
            try {
              const fullNoWs = path.join(projectsBase, '__no_ws__');
              const nameTxt = await fsp.readFile(path.join(fullNoWs, 'name.txt'), 'utf-8');
              if (nameTxt.trim()) sessionName = nameTxt.trim();
            } catch {}
            try {
              const log: any[] = await readNormalizedChatLog(path.join(projectsBase, '__no_ws__'));
              msgCount = log.length;
              if (log.length) lastTs = log[log.length - 1].ts || Date.now();
            } catch {}
            sessions.push({ id: '__no_ws__', name: sessionName || '⚡ One-shot [none]', msgCount, lastTs });
          }

          sessions.sort((a, b) => b.lastTs - a.lastTs);
          const responsePayload = { sessions };
          sessionsCache = { data: responsePayload, expiresAt: Date.now() + 5000 };
          res.json(responsePayload);
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // POST /api/sessions — Explicitly create a new conversation session
      app.post('/api/sessions', express.json({ limit: '16kb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          invalidateSessionsCache();
          const { workspace = '', name = '' } = req.body || {};
          const wsTrimmed = (workspace || '').toString().trim();
          let baseHash = 'conv';
          if (wsTrimmed) {
            const hash = await new WorkspaceScanner(process.cwd()).getWorkspaceHash(wsTrimmed);
            baseHash = `ws-${hash.substring(0, 12)}`;
          } else {
            baseHash = `session-${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
          }

          // Append random suffix so users can have multiple distinct sessions on the same workspace
          const suffix = Math.random().toString(36).substring(2, 7);
          const sessionId = `${baseHash}-${suffix}`;

          const projectsBase = path.join(getMcpDir(), 'projects');
          const projectDir = path.resolve(projectsBase, sessionId);
          await fsp.mkdir(projectDir, { recursive: true });

          const wsTag = wsTrimmed ? `[${path.basename(wsTrimmed.replace(/[/\\]+$/, '')) || 'ws'}]` : '[none]';
          const defaultName = name ? `${name.trim()} ${wsTag}` : `New Conversation ${wsTag}`;
          await fsp.writeFile(path.join(projectDir, 'name.txt'), defaultName, 'utf-8');

          if (wsTrimmed) {
            await fsp.writeFile(path.join(projectDir, 'knowledge.md'), `<!-- workspace: ${wsTrimmed} -->\n# Session Memory\n`, 'utf-8');
          }

          res.json({ success: true, sessionId, name: defaultName, workspace: wsTrimmed });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // PATCH /api/sessions/:sessionId — Rename conversation
      app.patch('/api/sessions/:sessionId', express.json({ limit: '8kb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          invalidateSessionsCache();
          const { sessionId } = req.params;
          if (!/^(?!\.\.?)([\w\-\.]{1,64}|__no_ws__)$/.test(sessionId)) {
            return res.status(400).json({ error: 'Invalid sessionId' });
          }
          const { name = '' } = req.body || {};
          if (!name || typeof name !== 'string') {
            return res.status(400).json({ error: 'Name is required' });
          }

          const projectsBase = path.join(getMcpDir(), 'projects');
          const projectDir = path.resolve(projectsBase, sessionId);
          await fsp.mkdir(projectDir, { recursive: true });
          await fsp.writeFile(path.join(projectDir, 'name.txt'), name.trim(), 'utf-8');

          res.json({ success: true, sessionId, name: name.trim() });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // Return knowledge.md content and momentum queues for a given session
      app.get('/api/memory/:sessionId', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { sessionId } = req.params;
          // Step 1: Reject IDs with dots-only sequences or characters outside word/hyphen/dot
          if (!/^(?!\.\.?$)[\w\-\.]{1,128}$/.test(sessionId)) {
            res.status(400).json({ error: 'Invalid sessionId' });
            return;
          }
          // Step 2: Resolve and verify the resulting path is a direct child of projects/
          const projectsBase = path.join(getMcpDir(), 'projects');
          const projectDir = path.resolve(projectsBase, sessionId);
          if (path.dirname(projectDir) !== projectsBase) {
            res.status(400).json({ error: 'Invalid sessionId' });
            return;
          }

          // Phase 3 Optimization: Parallelize knowledge and queue reads
          const [knowledgeRes, queuesRes] = await Promise.all([
            fsp.readFile(path.join(projectDir, 'knowledge.md'), 'utf-8').catch(() => 'No memory yet – session not started.'),
            fsp.readFile(path.join(projectDir, STATE_FILE), 'utf-8').catch(() => null)  // Bug fix: was 'queues.json', real writer uses STATE_FILE (state.json)
          ]);

          // Queue entries are `{id, task}` objects as of the Phase 2 schema migration
          // (AgenticMiddleware.ts's QueueTask) — this endpoint just proxies parsed state.json
          // straight to the dashboard, so `any[]` here (not a duplicated empty-state literal
          // importing AgenticMiddleware.ts) is intentional; it never constructs real entries.
          let queues: Record<string, any[]> = {
            nowQueue: [], nextQueue: [], blockedQueue: [], improveQueue: []
          };
          if (queuesRes) {
            try {
              queues = JSON.parse(queuesRes);
            } catch {
              // Ignore parse errors
            }
          }

          res.json({ sessionId, knowledge: knowledgeRes, queues });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // ------------------------------------------------------------------
      // /api/wiki/* — dedicated wiki endpoints for the dashboard (PR #64).
      //
      // Data routes are gated by the hybrid post-quantum lease issued from
      // GET /api/wiki/lease.mjs (hard 401 {ok:false,error} without one).
      // Envelope: { ok: true, result } / { ok: false, error }.
      // ------------------------------------------------------------------
      const wikiQuery = (value: unknown): string | undefined => {
        const single = Array.isArray(value) ? value[0] : value;
        return typeof single === 'string' && single.length ? single : undefined;
      };

      const wikiWorkspaceRoot = (req: express.Request): string | undefined =>
        wikiQuery(req.query.workspace_root) ?? wikiQuery((req.body as Record<string, unknown> | undefined)?.workspace_root);

      const wikiRequireString = (value: unknown, field: string): string => {
        if (typeof value !== 'string' || !value.length) throw new LeaseError(`${field} is required`, 400);
        return value;
      };

      const wikiOptionalStringList = (value: unknown, field: string): string[] | undefined => {
        if (value === undefined || value === null) return undefined;
        if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
          throw new LeaseError(`${field} must be an array of strings`, 400);
        }
        return value as string[];
      };

      const wikiFail = (res: express.Response, err: unknown): void => {
        const message = err instanceof Error ? err.message : String(err);
        const status = err instanceof LeaseError ? err.status
          : /requires|does not exist|exceeds maximum size/i.test(message) ? 400
          : 500;
        res.status(status).json({ ok: false, error: message });
      };

      /** rate limit -> lease gate -> handler (handlers catch their own errors). */
      const wikiData = (
        method: 'get' | 'post',
        route: string,
        handler: (req: express.Request, res: express.Response) => Promise<void>
      ): void => {
        app[method](route, (req, res) => {
          if (!checkRateLimit(req, res)) return;
          requireWikiLease(req, res, () => {
            handler(req, res).catch((err) => wikiFail(res, err));
          });
        });
      };

      // Lease issuance: dynamically rendered ESM module, dashboard (same-origin
      // browser fetch) only. Returns `finish(clientSecrets)` for the caller.
      app.get('/api/wiki/lease.mjs', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        if (!assertDashboardFetch(req, res)) return;
        try {
          const params = createHandshake({
            kemPub: wikiQuery(req.query.kem) ?? '',
            xPub: wikiQuery(req.query.x) ?? '',
          });
          res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.send(renderLeaseModule(params));
        } catch (err) {
          wikiFail(res, err);
        }
      });

      // GET /api/wiki/pages?include=content — metadata list, or list + content
      // in one round trip (replaces the dashboard's per-title read fan-out).
      wikiData('get', '/api/wiki/pages', async (req, res) => {
        const workspace_root = wikiWorkspaceRoot(req);
        const list = (await manageMemory({ action: 'wiki_list', workspace_root })) as { pages?: any[] };
        const pages: any[] = Array.isArray(list?.pages) ? list.pages : [];
        if (wikiQuery(req.query.include) !== 'content') {
          res.json({ ok: true, result: { pages } });
          return;
        }
        const withContent = await Promise.all(pages.map(async (meta) => {
          try {
            const read = (await manageMemory({ action: 'wiki_read', title: meta.title, workspace_root })) as { page?: any };
            return { ...meta, content: read?.page?.content ?? '' };
          } catch {
            return { ...meta, content: '' };
          }
        }));
        res.json({ ok: true, result: { pages: withContent } });
      });

      // GET /api/wiki/page?title=
      wikiData('get', '/api/wiki/page', async (req, res) => {
        const title = wikiRequireString(wikiQuery(req.query.title), 'title');
        const result = (await manageMemory({ action: 'wiki_read', title, workspace_root: wikiWorkspaceRoot(req) })) as { page?: any };
        res.json({ ok: true, result: { page: result?.page ?? null } });
      });

      // POST /api/wiki/page — upsert { title, content, tags?, links? } (2mb limit)
      wikiData('post', '/api/wiki/page', async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const title = wikiRequireString(body.title, 'title');
        const content = wikiRequireString(body.content, 'content');
        const tags = wikiOptionalStringList(body.tags, 'tags');
        const links = wikiOptionalStringList(body.links, 'links');
        const written = (await manageMemory({
          action: 'wiki_write', title, content, tags, links,
          workspace_root: wikiWorkspaceRoot(req),
        })) as { page?: any };
        res.json({ ok: true, result: { page: written?.page ?? null } });
      });

      // GET /api/wiki/search?query=&limit=&persona=
      wikiData('get', '/api/wiki/search', async (req, res) => {
        const query = wikiRequireString(wikiQuery(req.query.query) ?? wikiQuery(req.query.q), 'query');
        const limit = Number(wikiQuery(req.query.limit)) || 10;
        const searched = (await manageMemory({
          action: 'wiki_search', query, limit, persona: wikiQuery(req.query.persona),
          workspace_root: wikiWorkspaceRoot(req),
        })) as { results?: any[] };
        res.json({ ok: true, result: { results: searched?.results ?? [] } });
      });

      // GET /api/wiki/graph — full node/edge graph
      wikiData('get', '/api/wiki/graph', async (req, res) => {
        const graph = await manageMemory({ action: 'graph_query', workspace_root: wikiWorkspaceRoot(req) });
        res.json({ ok: true, result: graph });
      });

      // POST /api/wiki/graph/node — { node }
      wikiData('post', '/api/wiki/graph/node', async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const node = body.node;
        if (typeof node !== 'object' || node === null || Array.isArray(node)) {
          throw new LeaseError('node object is required', 400);
        }
        const created = await manageMemory({
          action: 'node_add',
          node: node as ManageMemoryInput['node'],
          workspace_root: wikiWorkspaceRoot(req),
        });
        res.json({ ok: true, result: created });
      });

      // POST /api/wiki/graph/link — { from, to, relation }
      wikiData('post', '/api/wiki/graph/link', async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const from = wikiRequireString(body.from, 'from');
        const to = wikiRequireString(body.to, 'to');
        const relation = wikiRequireString(body.relation, 'relation');
        const linked = await manageMemory({
          action: 'node_link', from, to, relation,
          workspace_root: wikiWorkspaceRoot(req),
        });
        res.json({ ok: true, result: linked });
      });

      // Helper to read and normalize chat log format (chat-logs.json or chat-log.json)
      async function readNormalizedChatLog(dirPath: string): Promise<any[]> {
        let raw = '';
        try {
          raw = await fsp.readFile(path.join(dirPath, 'chat-logs.json'), 'utf-8');
        } catch {
          try {
            raw = await fsp.readFile(path.join(dirPath, 'chat-log.json'), 'utf-8');
          } catch {
            return [];
          }
        }

        try {
          const parsed = JSON.parse(raw);
          if (!Array.isArray(parsed)) return [];
          return parsed.map((entry: any) => {
            if (entry && entry.payload && typeof entry.payload === 'object') {
              return {
                ts: entry.timestamp || entry.payload.ts || Date.now(),
                sessionId: entry.sessionId,
                type: entry.type,
                ...entry.payload,
              };
            }
            return entry;
          });
        } catch {
          return [];
        }
      }

      // ─── Chat Log API ─────────────────────────────────────────────────────────
      // Resolve workspace path → stable session ID (same hash the agentic tools use)
      // Isolated per CWD: each MCP server instance has its own data/projects/ tree.
      app.post('/api/chat-log/resolve', express.json({ limit: '4kb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const ws: string = (req.body?.workspace || '').toString().trim();
          if (!ws) return res.json({ sessionId: '__no_ws__' });
          // Bug fix: use the real WorkspaceScanner hash algorithm, not base64 (was producing wrong IDs)
          const hash = await new WorkspaceScanner(process.cwd()).getWorkspaceHash(ws);
          const sessionId = `ws-${hash.substring(0, 16)}`;
          res.json({ sessionId });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // GET /api/chat-log/:sessionId?q=<search>
      // Returns up to 200 turns; filters by q if provided.
      // Read is lock-free (safe for concurrent readers).
      app.get('/api/chat-log/:sessionId', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const rawSid = req.params.sessionId || '';
          const sessionId = rawSid === 'no_ws__' ? '__no_ws__' : rawSid;
          if (!/^(?!\.\..?)([\w\-\.]{1,64}|__no_ws__)$/.test(sessionId)) {
            return res.status(400).json({ error: 'Invalid sessionId' });
          }
          const projectsBase = path.join(getMcpDir(), 'projects');
          const safeSid = sanitizeSessionId(sessionId);
          const dirPath = path.resolve(projectsBase, safeSid);
          // Path traversal guard: must stay within projectsBase
          if (!dirPath.startsWith(path.resolve(projectsBase) + path.sep) && dirPath !== path.resolve(projectsBase, '__no_ws__')) {
            return res.status(400).json({ error: 'Invalid sessionId' });
          }
          const log = await readNormalizedChatLog(dirPath);

          let workspace = '';
          if (sessionId !== '__no_ws__') {
            try {
              const knowledgePath = path.resolve(projectsBase, sessionId, 'knowledge.md');
              const knowledgeContent = await fsp.readFile(knowledgePath, 'utf-8');
              const match = knowledgeContent.match(/<!-- workspace: (.*?) -->/);
              if (match) {
                workspace = match[1].trim();
              }
            } catch {}
          }

          const q = ((req.query.q as string) || '').toLowerCase().trim();
          const filtered = q
            ? log.filter((m: any) => (m.content || '').toLowerCase().includes(q) || (m.tool || '').toLowerCase().includes(q))
            : log;
          res.json({ sessionId, log: filtered.slice(-200), workspace });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // ─── Harness & Multi-Agent Telemetry API ─────────────────────────────────
      app.get('/api/harness/runs', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const workspaceRoot = (req.query.workspace as string) || process.cwd();
          const harnessDir = path.resolve(workspaceRoot, '.free-llm-mcp', 'harness');
          const wikiDir = path.resolve(workspaceRoot, '.free-llm-mcp', 'wiki');

          // Collect workspace wiki page metadata for knowledge nexus visualization
          let wikiPages: Array<{ title: string; updatedAt: number; size: number; snippet?: string }> = [];
          if (fs.existsSync(wikiDir)) {
            try {
              const files = await fsp.readdir(wikiDir);
              wikiPages = await Promise.all(
                files.filter(f => f.endsWith('.md')).slice(0, 50).map(async f => {
                  const stat = await fsp.stat(path.join(wikiDir, f));
                  let snippet = '';
                  try {
                    const content = await fsp.readFile(path.join(wikiDir, f), 'utf-8');
                    snippet = content.replace(/^---[\s\S]*?---\s*/, '').slice(0, 140).trim();
                  } catch {}
                  return { title: f.replace(/\.md$/, ''), updatedAt: stat.mtimeMs, size: stat.size, snippet };
                })
              );
            } catch {}
          }

          if (!fs.existsSync(harnessDir)) {
            return res.json({ runs: [], activeScopes: [], reasoningScopes: [], wikiPages });
          }

          const entries = await fsp.readdir(harnessDir);
          const runs: any[] = [];
          for (const runId of entries) {
            if (!/^[a-zA-Z0-9_\-\.]{1,128}$/.test(runId)) continue;
            const runJsonPath = path.join(harnessDir, runId, 'run.json');
            try {
              if (fs.existsSync(runJsonPath)) {
                const data = JSON.parse(await fsp.readFile(runJsonPath, 'utf-8'));
                runs.push(data);
              }
            } catch {}
          }

          // Load active file and reasoning scopes
          let activeScopes: any[] = [];
          const scopeFile = path.join(harnessDir, 'scopes.json');
          if (fs.existsSync(scopeFile)) {
            try { activeScopes = JSON.parse(await fsp.readFile(scopeFile, 'utf-8')); } catch {}
          }

          let reasoningScopes: any[] = [];
          const reasoningFile = path.join(harnessDir, 'reasoning_scopes.json');
          if (fs.existsSync(reasoningFile)) {
            try { reasoningScopes = JSON.parse(await fsp.readFile(reasoningFile, 'utf-8')); } catch {}
          }

          res.json({ runs, activeScopes, reasoningScopes, wikiPages });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      app.get('/api/harness/runs/:runId', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { runId } = req.params;
          const limit = Math.min(1000, Math.max(1, parseInt(req.query.limit as string) || 250));
          const workspaceRoot = (req.query.workspace as string) || process.cwd();
          const { HarnessStore } = await import('./harness/store.js');
          const store = new HarnessStore(runId, workspaceRoot);
          const run = await store.loadRun();
          if (!run) return res.status(404).json({ error: 'Run not found' });
          const approvals = await store.listApprovals();
          const trace = await store.readTrace(limit);
          const rawTasks = await store.loadTasksMarkdown();
          const { readSessionMemory } = await import('./harness/session-memory.js');
          const sessionMemory = await readSessionMemory(store.runDirPath);
          res.json({ run, approvals, trace, tasks: rawTasks, sessionMemory });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // ─── Dedicated Movie Tool Endpoints ─────────────────────────────────────
      app.post('/api/movie_tool', express.json({ limit: '10mb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const body = req.body || {};
          const paramGuard = pathParamWithinRoots(body.projectDir, 'projectDir')
            ?? relativeSegmentError(body.projectId, 'projectId')
            ?? pathParamWithinRoots(body.artifact_path, 'artifact_path');
          if (paramGuard) {
            return res.status(400).json({ success: false, error: paramGuard });
          }
          const { runMovieTool } = await import('./tools/movie-tool.js');
          const result = await runMovieTool(body);
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ success: false, error: String(err?.message || err) });
        }
      });

      app.get('/api/movie_tool/timeline/:projectId', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { projectId } = req.params;
          const paramGuard = relativeSegmentError(projectId, 'projectId');
          if (paramGuard) {
            return res.status(400).json({ success: false, error: paramGuard });
          }
          const { runMovieTool } = await import('./tools/movie-tool.js');
          const result = await runMovieTool({ action: 'get_timeline', projectId });
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ success: false, error: String(err?.message || err) });
        }
      });

      // ─── Dedicated Media Preview Endpoint ───────────────────────────────────
      app.get('/api/media/preview', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const rawFile = (req.query.file as string || '').trim();
          if (!rawFile || rawFile.includes('\0')) {
            return res.status(400).json({ error: 'Valid file parameter required' });
          }

          const resolvedPath = resolvePathWithinRoots(rawFile);
          if (!resolvedPath) {
            return res.status(403).json({ error: 'File is outside the allowed roots (WORKSPACE_ROOTS)' });
          }

          // Disallow traversal outside allowed file extensions or root boundary if relative
          const allowedExts = new Set(['.mp4', '.webm', '.ogg', '.mov', '.avi', '.mkv', '.mp3', '.m4a', '.wav', '.flac', '.png', '.jpg', '.jpeg', '.webp', '.pdf']);
          const ext = path.extname(resolvedPath).toLowerCase();
          if (!allowedExts.has(ext)) {
            return res.status(400).json({ error: `File type ${ext} not permitted for media preview` });
          }

          if (!fs.existsSync(resolvedPath)) {
            return res.status(404).json({ error: 'File not found' });
          }

          return res.sendFile(resolvedPath);
        } catch (err: any) {
          res.status(500).json({ error: String(err?.message || err) });
        }
      });

      // Convenience aliases matching plan specification (/api/movie/*)
      app.get('/api/movie/timeline', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const projectId = (req.query.projectId as string) || 'default';
          const projectIdGuard = relativeSegmentError(projectId, 'projectId');
          if (projectIdGuard) {
            return res.status(400).json({ success: false, error: projectIdGuard });
          }
          let projectDir: string | undefined = undefined;
          const rawWorkspace = req.query.workspace as string;
          if (rawWorkspace && typeof rawWorkspace === 'string') {
            const trimmed = rawWorkspace.trim();
            if (trimmed) {
              const candidate = resolvePathWithinRoots(trimmed);
              if (!candidate) {
                return res.status(400).json({ success: false, error: 'workspace is outside the allowed roots (WORKSPACE_ROOTS)' });
              }
              try {
                if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
                  projectDir = candidate;
                }
              } catch {}
            }
          }
          const { runMovieTool } = await import('./tools/movie-tool.js');
          const result = await runMovieTool({ action: 'get_timeline', projectId, projectDir });
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ success: false, error: String(err?.message || err) });
        }
      });

      app.post('/api/movie/artifact', express.json({ limit: '10mb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { runMovieTool } = await import('./tools/movie-tool.js');
          const paramGuard = pathParamWithinRoots(req.body?.projectDir, 'projectDir') ?? relativeSegmentError(req.body?.projectId, 'projectId');
          if (paramGuard) {
            return res.status(400).json({ success: false, error: paramGuard });
          }
          const result = await runMovieTool({ ...req.body, action: 'add_artifact' });
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ success: false, error: String(err?.message || err) });
        }
      });

      app.post('/api/movie/effect', express.json({ limit: '10mb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { runMovieTool } = await import('./tools/movie-tool.js');
          const paramGuard = pathParamWithinRoots(req.body?.projectDir, 'projectDir') ?? relativeSegmentError(req.body?.projectId, 'projectId');
          if (paramGuard) {
            return res.status(400).json({ success: false, error: paramGuard });
          }
          const result = await runMovieTool({ ...req.body, action: 'apply_effect' });
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ success: false, error: String(err?.message || err) });
        }
      });

      app.post('/api/movie/approve', express.json({ limit: '10mb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { runMovieTool } = await import('./tools/movie-tool.js');
          const paramGuard = pathParamWithinRoots(req.body?.projectDir, 'projectDir') ?? relativeSegmentError(req.body?.projectId, 'projectId');
          if (paramGuard) {
            return res.status(400).json({ success: false, error: paramGuard });
          }
          const result = await runMovieTool({ ...req.body, action: 'approve_artifact' });
          res.json(result);
        } catch (err: any) {
          res.status(500).json({ success: false, error: String(err?.message || err) });
        }
      });

      // POST /api/steering_eval — Live System Prompt Steering & Ingestion Inspection Endpoint
      app.post('/api/steering_eval', express.json({ limit: '1mb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          const { query = '', keywords = [], agentic = false, sessionId = 'steering-eval-session', subtask } = req.body || {};
          let rawKeywordsList: string[] = [];
          if (Array.isArray(keywords)) {
            rawKeywordsList = keywords.map(k => String(k));
          } else if (typeof keywords === 'string') {
            rawKeywordsList = keywords.split(',');
          }

          const userKeywords = rawKeywordsList
            .map(k => k.replace(/[\[\]"'`]/g, '').trim().toLowerCase())
            .filter(Boolean);

          // An explicit `workspaceRoot` key (even empty/null) = faithful evaluation
          // with no fallback to the server's own directory. Absent key = demo mode
          // (default to the server's workspace, as the dashboard expects).
          const hasWorkspaceRootKey = !!(req.body && Object.prototype.hasOwnProperty.call(req.body, 'workspaceRoot'));
          const workspaceRootRaw = hasWorkspaceRootKey ? (req.body as any).workspaceRoot : undefined;

          let resolvedWsRoot: string | undefined;
          if (typeof workspaceRootRaw === 'string') {
            const trimmed = workspaceRootRaw.trim();
            if (trimmed && !trimmed.includes('\0')) {
              try {
                const candidate = path.isAbsolute(trimmed) ? path.normalize(trimmed) : path.resolve(process.cwd(), trimmed);
                if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
                  resolvedWsRoot = candidate;
                }
              } catch {}
            }
            // explicit empty/invalid string → stays undefined (true no-workspace eval)
          } else if (!hasWorkspaceRootKey) {
            resolvedWsRoot = process.cwd();
          }

          // Auto-derived keywords belong to demo mode: a faithful no-workspace
          // one-shot must not be steered into groundings the caller never asked for.
          const effectiveKeywords = userKeywords.length > 0
            ? userKeywords
            : (resolvedWsRoot !== undefined && query
                ? (query.toLowerCase().match(/\b[a-z]{3,}\b/g)?.filter((w: string) => !['the','and','for','with','from','that','this','have','are','was','were','lets','check','please','could','would','should'].includes(w)).slice(0, 8) || [])
                : []);

          const { evaluatePromptSections, getIntelligentSystemPrompt } = await import('./pipeline/middlewares/prompts.js');
          const promptEval = await evaluatePromptSections({
            context: query,
            keywords: effectiveKeywords,
            isSubtask: agentic,
            workspaceRoot: resolvedWsRoot
          });

          const { WorkspaceContextMiddleware } = await import('./pipeline/middlewares/WorkspaceContextMiddleware.js');
          const middleware = new WorkspaceContextMiddleware();

          let planDetails: any = null;
          let subtaskObj: any = null;

          // Local (LLM-free) decomposition — also used below for the savings estimate.
          const { decomposeGoal } = await import('./pipeline/middlewares/AgenticMiddleware.js');

          if (agentic && resolvedWsRoot !== undefined) {
            const { buildExecutionPlan } = await import('./pipeline/middlewares/task-classifier.js');
            const { tasks: steps } = decomposeGoal(query || 'Execute multi-step task');
            const plan = await buildExecutionPlan(steps, resolvedWsRoot);
            planDetails = {
              userBrief: plan.userBrief,
              phases: [
                ...(plan.phase1 || []).map((t: any) => ({ ...t, phase: 1 })),
                ...((plan as any).phase2 || []).map((t: any) => ({ ...t, phase: 2 }))
              ]
            };
            const firstTask = planDetails.phases[0];
            subtaskObj = {
              id: firstTask?.id || 'subtask-1',
              title: firstTask?.task || query || 'Execute initial subtask'
            };
          } else if (subtask && typeof subtask === 'object' && !Array.isArray(subtask)) {
            subtaskObj = {
              id: (typeof subtask.id === 'string' && subtask.id.trim()) || 'subtask-eval-1',
              title: (typeof subtask.title === 'string' && subtask.title.trim()) || `Execute task: ${query || 'System prompt steering test'}`
            };
          }

          const context: any = {
            request: {
              model: 'gemini-3.1-flash-lite',
              agentic: !!agentic,
              messages: [{ role: 'user', content: query || 'Test query' }]
            },
            taskType: 'coder',
            keywords: effectiveKeywords,
            workspaceRoot: resolvedWsRoot,
            sessionId,
            isOnePass: !agentic,
            subtask: subtaskObj
          };

          await middleware.execute(context, async () => {});
          const steeringTelemetry = context.telemetry?.steeringTelemetry || {};

          // Prefer the prompt the middleware actually injected (markers + L2-L4
          // layers + grounding gate) over a re-assembly that would miss them.
          const injectedRaw = String(steeringTelemetry.fullAssembledSystemPrompt || '');
          const hasRealInjection = !agentic && injectedRaw.includes('<!-- WORKSPACE_CONTEXT_START -->');

          const buildTaskHeader = (id: string, title: string) =>
            `\n\n## 📝 CURRENT SUBTASK\nYou are currently executing this subtask:\n- **Task**: ${title}\n- **Subtask ID**: ${id}\n\nStrictly focus on this subtask using the tools provided.`;

          let assembledPrompt = '';
          if (hasRealInjection) {
            assembledPrompt = injectedRaw;
          } else if (agentic) {
            assembledPrompt = await getIntelligentSystemPrompt({
              context: subtaskObj?.title || query,
              keywords: effectiveKeywords,
              memory: context.telemetry?.memoryContext,
              workspace: context.telemetry?.grepContext,
              workspaceRoot: resolvedWsRoot,
              isSubtask: true
            });
            if (subtaskObj) assembledPrompt += buildTaskHeader(subtaskObj.id, subtaskObj.title);
          }
          // else: non-agentic without a grounding signal — nothing was injected.

          // Only report sections that are actually present in the reported prompt.
          const matchedSections = assembledPrompt
            ? promptEval.matchedSections.filter((s: any) => assembledPrompt.includes(s.title))
            : [];
          steeringTelemetry.matchedSections = matchedSections;
          steeringTelemetry.fullAssembledSystemPrompt = assembledPrompt;
          steeringTelemetry.planDetails = planDetails;
          steeringTelemetry.subtaskContext = subtaskObj;

          const mem = steeringTelemetry.memoryLayers || (steeringTelemetry.memoryLayers = {});
          const sysTokens = Math.ceil(assembledPrompt.length / 3.8);
          mem.sysPromptTokens = sysTokens;
          // Layers L2-L4 are already embedded in the reported system prompt. The
          // grounding gate is embedded non-agentic, but AgenticMiddleware appends
          // it separately to the first prompt (agentic only).
          mem.totalContextTokens = (mem.shortTermTokens || 0) + sysTokens + (agentic ? (mem.groundingTokens || 0) : 0);

          // Structured 5-layer memory hierarchy with explicit priorities and sample extracted text
          const memoryHierarchy = [
            {
              level: 'L1',
              priority: 1,
              name: 'Short-Term Session Memory',
              description: 'Recent conversation turns, immediate user instructions & live subtask execution state',
              tokens: steeringTelemetry.memoryLayers?.shortTermTokens || Math.ceil((query?.length || 10) / 3.8),
              active: true,
              content: `Turn 1: User prompt -> "${query || 'Test query'}"`
            },
            {
              level: 'L2',
              priority: 2,
              name: 'Long-Term Memory & ADR Decisions',
              description: 'Project preferences, verified technical rules & architectural decision records (.free-llm-mcp/wiki/adr/)',
              tokens: steeringTelemetry.memoryLayers?.longTermTokens || 0,
              active: (steeringTelemetry.memoryLayers?.longTermTokens || 0) > 0,
              content: context.telemetry?.memoryContext ? `## ADR / Decision Records\n${context.telemetry.memoryContext}` : '(No persistent ADR rules stored for this workspace)'
            },
            {
              level: 'L3',
              priority: 3,
              name: 'Workspace Wiki Knowledge',
              description: 'Curated technical documentation, module catalogues & domain guides (.free-llm-mcp/wiki/)',
              tokens: steeringTelemetry.memoryLayers?.wikiTokens || 0,
              active: (steeringTelemetry.memoryLayers?.wikiTokens || 0) > 0,
              content: context.telemetry?.wikiContext || '(No wiki documentation matched)'
            },
            {
              level: 'L4',
              priority: 4,
              name: 'Dynamic Code Snippets (Born-Rule Grep)',
              description: 'Relevance-scored folder snippets, symbol definitions & dependency graph context',
              tokens: steeringTelemetry.memoryLayers?.grepTokens || 0,
              active: (steeringTelemetry.memoryLayers?.grepTokens || 0) > 0,
              content: context.telemetry?.grepContext || '(No code snippets matched the query keywords)'
            },
            {
              level: 'L5',
              priority: 5,
              name: 'External Prompt & Skill Steering',
              description: 'Keyword-targeted prompt.json sections, persona templates & dynamic skills',
              tokens: sysTokens,
              active: sysTokens > 0,
              content: matchedSections.length > 0
                ? matchedSections.map(s => `### ${s.title} (${s.id})\n${s.content || ''}`).join('\n\n')
                : (assembledPrompt
                    ? `### Baseline System Prompt (${sysTokens} tok)\n${assembledPrompt}`
                    : '(No system prompt injected — no grounding signal)')
            }
          ];

          steeringTelemetry.memoryHierarchy = memoryHierarchy;
          steeringTelemetry.extractedWorkspaceContext = context.telemetry?.grepContext || '(No code snippets matched)';
          steeringTelemetry.dirTree = context.telemetry?.dirTree || '';
          steeringTelemetry.keywords = effectiveKeywords;
          steeringTelemetry.chatHistory = [{ role: 'user', content: query || 'Test query' }];

          // Measured single-pass payload vs estimated agentic run — local
          // decomposition only (decomposeGoal is LLM-free), no extra model calls.
          const shortTerm = mem.shortTermTokens || 0;
          const groundingOnce = mem.groundingTokens || 0;
          const { tasks: estTasks } = decomposeGoal(query || 'Execute multi-step task');
          const subtaskCount = agentic
            ? Math.max(1, planDetails?.phases?.length || estTasks.length)
            : Math.max(1, estTasks.length);

          const firstSubtaskText = agentic
            ? assembledPrompt
            : `${await getIntelligentSystemPrompt({
                context: estTasks[0]?.task || query,
                keywords: effectiveKeywords,
                memory: context.telemetry?.memoryContext,
                workspace: context.telemetry?.grepContext,
                workspaceRoot: resolvedWsRoot,
                isSubtask: true
              })}${estTasks[0] ? buildTaskHeader(estTasks[0].id, estTasks[0].task) : ''}`;
          const perSubtaskTokens = Math.ceil(firstSubtaskText.length / 3.8) + shortTerm;

          let singlePassPayloadTokens: number;
          if (agentic) {
            const hasSignal = !!(resolvedWsRoot || context.telemetry?.memoryContext || context.telemetry?.grepContext || effectiveKeywords.length);
            if (hasSignal) {
              const singlePrompt = await getIntelligentSystemPrompt({
                context: query,
                keywords: effectiveKeywords,
                memory: context.telemetry?.memoryContext,
                workspace: context.telemetry?.grepContext,
                workspaceRoot: resolvedWsRoot,
                isSubtask: false
              });
              singlePassPayloadTokens = shortTerm + Math.ceil(singlePrompt.length / 3.8) + groundingOnce;
            } else {
              singlePassPayloadTokens = shortTerm;
            }
          } else {
            // Non-agentic: the current payload IS the measured total.
            singlePassPayloadTokens = mem.totalContextTokens ?? shortTerm;
          }

          steeringTelemetry.comparison = {
            singlePassPayloadTokens,
            agenticFirstSubtaskTokens: perSubtaskTokens + groundingOnce,
            agenticRunTokens: subtaskCount * perSubtaskTokens + groundingOnce,
            agenticSubtaskCount: subtaskCount
          };

          res.json({
            success: true,
            telemetry: steeringTelemetry
          });
        } catch (err) {
          res.status(500).json({ success: false, error: String(err) });
        }
      });

      // POST /api/chat-log/:sessionId  { role, tool, content, latencyMs, ts }
      // Appends one turn atomically using file lock — safe across concurrent MCP instances.
      app.post('/api/chat-log/:sessionId', express.json({ limit: '512kb' }), async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          invalidateSessionsCache();
          const { sessionId } = req.params;
          if (!/^(?!\.\..?)([\w\-\.]{1,64}|__no_ws__)$/.test(sessionId)) {
            return res.status(400).json({ error: 'Invalid sessionId' });
          }
          const { role, tool, content, latencyMs, ts } = req.body || {};
          if (!role || !content) return res.status(400).json({ error: 'role and content required' });

          const { logChatTurn } = await import('./utils/ChatLogger.js');
          await logChatTurn(sessionId, { role, tool, content, latencyMs: latencyMs ?? null, ts: ts || Date.now() });

          res.json({ ok: true });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // DELETE /api/chat-log/:sessionId  — clear conversation (with lock)
      app.delete('/api/chat-log/:sessionId', async (req, res) => {
        if (!checkRateLimit(req, res)) return;
        try {
          invalidateSessionsCache();
          const rawSid = req.params.sessionId || '';
          const sessionId = rawSid === 'no_ws__' ? '__no_ws__' : rawSid;
          if (!/^(?!\.\..?)([\w\-\.]{1,64}|__no_ws__)$/.test(sessionId)) {
            return res.status(400).json({ error: 'Invalid sessionId' });
          }
          const projectsBase = path.join(getMcpDir(), 'projects');
          const safeSid = sanitizeSessionId(sessionId);
          const dir = path.resolve(projectsBase, safeSid);
          const logPath = path.join(dir, 'chat-logs.json');
          const legacyLogPath = path.join(dir, 'chat-log.json');
          await withFileLock(logPath, async () => {
            await writeFileAtomic(logPath, '[]');
            try { await writeFileAtomic(legacyLogPath, '[]'); } catch {}
          });
          res.json({ ok: true });
        } catch (err) {
          res.status(500).json({ error: String(err) });
        }
      });

      // v1.0.4 Memory Hardening: Use LRUCache for sessions to prevent memory leaks
      const sessionMap = new LRUCache<string, { server: any, transport: StreamableHTTPServerTransport }>({
        max: 1000,
        ttl: 1000 * 60 * 60, // 1 hour idle TTL
        dispose: (value) => {
          // Attempt to close transport if it's still alive when purged from cache
          try {
            console.error(`[Server] Purging stagnant session: closing transport`);
            value.transport.close();
          } catch (err) {
            // Ignore closure errors for already closed transports
          }
        }
      });

      const handleMcpRequest = async (req: express.Request, res: express.Response) => {
        // Support for dashboard status heartbeat
        if (req.method === 'GET' && req.query.heartbeat === 'true') {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'Access-Control-Allow-Origin': '*'
          });
          res.write('event: heartbeat\ndata: {"status":"online"}\n\n');
          const interval = setInterval(() => {
            res.write(': heartbeat\n\n'); // SSE comment to keep alive
          }, 15000);
          req.on('close', () => clearInterval(interval));
          return;
        }

        const sessionId = (req.headers['mcp-session-id'] as string) || (req.query.sessionId as string);

        if (sessionId && sessionMap.has(sessionId)) {
          const { transport } = sessionMap.get(sessionId)!;
          await transport.handleRequest(req, res, req.body);
          return;
        }

        // For new sessions (GET or POST initialize)
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => crypto.randomUUID(),
        });

        const sessionServer = await createMCPServer();
        await sessionServer.connect(transport);

        await transport.handleRequest(req, res, req.body);

        if (transport.sessionId) {
          sessionMap.set(transport.sessionId, { server: sessionServer, transport });

          // Cleanup on close
          transport.onclose = () => {
            if (transport.sessionId) {
              sessionMap.delete(transport.sessionId);
            }
          };
        }
      };

      app.all('/mcp', handleMcpRequest);

      // Backwards compatibility aliases
      app.get('/sse', handleMcpRequest);
      app.post('/messages', handleMcpRequest);

      // Security headers for dashboard documents (static routes registered
      // below; API routes above finish before this middleware runs).
      // script-src hashes cover index.html's two inline <script> blocks
      // (importmap + mermaid bootstrap) — update them if either block changes.
      const dashboardCsp = [
        "default-src 'self'",
        "script-src 'self' 'sha256-tGpJa3pSXa3a8oU4LBTwCr6knpiQndrqJNGgkEtIEqc=' 'sha256-d+I2Atf7cxRtJBWcPkEbKNzrWQMef8kek1LEMsFvUvo=' https://cdn.jsdelivr.net",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "img-src 'self' data: blob: https:",
        "media-src 'self' blob:",
        "font-src 'self' data: https://fonts.gstatic.com",
        "frame-src 'self' blob: data:",
        "connect-src 'self' ws: wss:",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
      ].join('; ');
      app.use((_req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', dashboardCsp);
        next();
      });

      // Serve dashboard static files
      const dashboardPath = path.join(__dirname, '../dashboard');
      app.use(express.static(dashboardPath));
      // Noble crypto packages for the browser (import-map targets in index.html:
      // /vendor/noble/post-quantum, /vendor/noble/curves, /vendor/noble/hashes).
      app.use('/vendor/noble', express.static(path.join(__dirname, '../node_modules/@noble')));

      // Global Error Handler (Express JSON parse errors and unhandled request exceptions)
      app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        const status = err.status || 500;
        const message = err.message || 'Internal Server Error';
        console.error(`[Server Error] ${status}: ${message}`);
        res.status(status).json({ success: false, error: message });
      });

      return app;
}

async function main() {
  try {
    // Validate dependencies for code execution (Python sandbox)
    await validateSandboxDependencies();

    // Initialize telemetry / session manager
    await initTelemetry(true);

    // Harness boot reconciliation (P4 plan's own self-review point, never
    // wired until now): a run.json left 'running' by a prior crash/restart
    // must never look identical to one still legitimately in progress —
    // run.json persists to disk, so this is real work at boot. Best-effort,
    // never blocks server startup. MonitorRegistry.markAllOrphaned() is
    // deliberately NOT called here: its Map is in-memory only and starts
    // empty every process start, so at true boot there is nothing in it to
    // reconcile — calling it here would be a no-op dressed up as a fix. It
    // stays available for callers that actually hold a stale reference
    // across some other lifecycle event (tests, an admin action).
    try {
      const { reconcileRunsOnBoot } = await import('./harness/store.js');
      const reconciled = await reconcileRunsOnBoot();
      if (reconciled.length > 0) {
        console.error(`[harness] Boot reconciliation: ${reconciled.length} orphaned run(s) marked failed.`);
      }
    } catch (err: any) {
      console.error('[harness] Boot reconciliation failed (non-fatal):', err?.message || err);
    }

    // R2 — CAS disk persistence boot (same baseDir convention as
    // reconcileRunsOnBoot above: process.cwd()): prune expired checkpoints
    // (CAS_TTL_MS, default 24h) + GC orphan blobs, then hydrate the
    // in-memory store so rollback/undo_file issued after a restart still
    // resolve against on-disk state. Best-effort, never blocks startup;
    // without a prior flushCasToDisk there is simply no index.json and
    // this is a no-op.
    try {
      const { globalCasStore } = await import('./memory/ContentAddressableCheckpoint.js');
      const pruned = await globalCasStore.pruneCasOnBoot();
      if (pruned.removedManifests > 0 || pruned.removedBlobs > 0) {
        console.error(
          `[cas] Boot prune: ${pruned.removedManifests} expired checkpoint(s), ${pruned.removedBlobs} orphan blob(s) removed.`
        );
      }
      globalCasStore.initCasPersistence(process.cwd());
      const loaded = await globalCasStore.loadCasFromDisk();
      if (loaded) {
        const stats = globalCasStore.getStats();
        console.error(
          `[cas] Restored checkpoint store from disk (${stats.totalCheckpoints} manifest(s), ${stats.totalBlobs} blob(s)).`
        );
      }
    } catch (err: any) {
      console.error('[cas] Boot restore failed (non-fatal):', err?.message || err);
    }

    await globalEpisodicCache.load().catch(() => {});

    // Periodically check/sync telemetry every hour (supports continuous server runs)
    const telemetryInterval = setInterval(async () => {
      try {
        await initTelemetry();
      } catch (err) {
        // Silent warning
      }
    }, 60 * 60 * 1000);
    if (typeof telemetryInterval.unref === 'function') {
      telemetryInterval.unref();
    }

    const isSse = process.argv.includes('--sse');
    if (isSse) {
      const app = createExpressApp();
      const port = process.env.PORT ? parseInt(process.env.PORT) : 3000;

      // Auto-deploy/check SearXNG Docker container if docker is available
      import('./search/searxng-deploy.js').then(({ ensureSearxngContainer }) => {
        ensureSearxngContainer();
      }).catch(err => {
        console.error('[SearXNG Startup Check Error]:', err?.message || err);
      });

      // Inform user if optional local accelerators (Laya model, grep-ast) are missing
      import('./utils/env-health-check.js').then(({ checkOptionalLocalTools }) => {
        checkOptionalLocalTools((msg) => console.error(msg));
      }).catch(err => {
        console.error('[Env Health Check Error]:', err?.message || err);
      });

      const serverInstance = app.listen(port, () => {
        console.error(`MCP Dashboard & SSE Server running on http://localhost:${port}`);
        console.error(`Unified endpoint: http://localhost:${port}/mcp`);
      });

      import('./voice/live-voice-bridge.js')
        .then(({ attachLiveVoiceBridge }) => {
          attachLiveVoiceBridge(serverInstance);
          console.error(`Live Voice WS bridge attached at ws://localhost:${port}/ws/voice`);
        })
        .catch(err => {
          console.error('[LiveVoice WS Bridge Error]:', err?.message || err);
        });

      // Graceful shutdown
      const shutdown = async () => {
        console.error('Shutting down server...');

        // Flush persistence
        try {
          await flushSystem();
          console.error('Persistence flushed');
        } catch (err) {
          console.error('Failed to flush persistence:', err);
        }

        try {
          const { getBrowserSessionPool } = await import('./browser/BrowserSessionPool.js');
          await getBrowserSessionPool().shutdownAll();
        } catch (err) {
          console.error('Failed to close browser sessions:', err);
        }

        serverInstance.close(() => {
          console.error('Server closed');
          process.exit(0);
        });

        // Force exit after 5s
        setTimeout(() => process.exit(1), 5000);
      };

      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
    } else {
      const server = await createMCPServer();
      const transport = new StdioServerTransport();
      await server.connect(transport);
      console.error('MCP server running on stdio');

      // Same usage-persistence gap as the SSE path: without this, every stdio
      // session teardown (the common case for real MCP clients like Claude
      // Desktop) drops any usage counters still sitting in the 2s debounce window.
      const stdioShutdown = async () => {
        try {
          await flushSystem();
        } catch (err) {
          console.error('Failed to flush persistence:', err);
        }
        try {
          const { getBrowserSessionPool } = await import('./browser/BrowserSessionPool.js');
          await getBrowserSessionPool().shutdownAll();
        } catch (err) {
          console.error('Failed to close browser sessions:', err);
        }
        process.exit(0);
      };
      // SIGINT/SIGTERM, and the host closing stdin (how an MCP host normally ends a stdio server)
      const { installShutdownHooks } = await import('./utils/shutdown-hooks.js');
      installShutdownHooks(stdioShutdown);
    }
  } catch (err: any) {
    console.error(`[FATAL] Startup failed: ${err.message}`);
    console.error(err.stack);
    process.exit(1);
  }
}

main();
