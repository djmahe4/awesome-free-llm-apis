/**
 * DocChangeWatcher — Offline (zero-LLM) file-change watcher & comment-to-doc mapper.
 *
 * Watches source file changes (via fs.watch + DiffScanner fallback), extracts file-level
 * comments, JSDoc blocks, @doc/NOTE/IMPORTANT annotations, exported symbols, and API routes,
 * then maps those signals against all markdown docs under `docs/` (and `README.md`) to
 * register concrete doc-update suggestions in `.free-llm-mcp/doc-watch-suggestions.json`.
 */

import fs from 'node:fs/promises';
import fssync, { type FSWatcher } from 'node:fs';
import path from 'node:path';
import { DiffScanner } from '../pipeline/middlewares/diff-scanner.js';
import { DocsSchemaManager } from './docs-schema-manager.js';

export interface FileCommentSignals {
  filePath: string;
  headerComments: string[];
  inlineAnnotations: string[];
  exportedSymbols: string[];
  routesAndTools: string[];
}

export interface DocWatchSuggestion {
  sourceFile: string;
  docFile: string;
  matchReason: 'schema_mapping' | 'symbol_or_path_mention' | 'tool_or_route_mention';
  matchedSignals: string[];
  extractedComments: string[];
  reason: string;
  updatedAt: string;
}

const EXCLUDE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.free-llm-mcp',
  '.gemini', '.cache', 'coverage', '.next', '.nuxt', '__pycache__', 'venv',
]);

const WATCHED_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.py', '.go', '.rs']);

/**
 * Extracts comments, exported symbols, and tool/route identifiers from a source file offline.
 */
export function extractFileCommentSignals(content: string, relPath: string): FileCommentSignals {
  const headerComments: string[] = [];
  const inlineAnnotations: string[] = [];
  const exportedSymbols = new Set<string>();
  const routesAndTools = new Set<string>();

  // 1. JSDoc / block comments (/** ... */) — keep concise first line of each block
  const jsdocMatches = content.matchAll(/\/\*\*([\s\S]*?)\*\//g);
  for (const m of jsdocMatches) {
    const cleaned = m[1]
      .split(/\r?\n/)
      .map(l => l.replace(/^\s*\*\s?/, '').trim())
      .filter(l => l && !l.startsWith('@file'))
      .slice(0, 2)
      .join(' ');
    if (cleaned.length >= 8) {
      headerComments.push(cleaned.slice(0, 200));
    }
    if (headerComments.length >= 6) break;
  }

  // 2. Python triple-quoted module docstrings
  if (relPath.endsWith('.py')) {
    const pyDoc = content.match(/^\s*(?:"""|''')([\s\S]*?)(?:"""|''')/);
    if (pyDoc) {
      const cleaned = pyDoc[1].trim().split(/\r?\n/)[0]?.trim();
      if (cleaned) headerComments.push(cleaned.slice(0, 200));
    }
  }

  // 3. Single-line annotations (NOTE, IMPORTANT, TODO, @doc, Architecture, Mechanism, Purpose)
  const noteMatches = content.matchAll(/^\s*(?:\/\/|#)\s*((?:NOTE|IMPORTANT|TODO|@doc|Architecture|Mechanism|Purpose|Overview):?\s+[^\r\n]+)/gim);
  for (const m of noteMatches) {
    const line = m[1].trim();
    if (line.length >= 8) inlineAnnotations.push(line.slice(0, 200));
    if (inlineAnnotations.length >= 8) break;
  }

  // 4. Exported TypeScript/JS/Python symbols
  const exportMatches = content.matchAll(/export\s+(?:async\s+)?(?:function|class|interface|type|const|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/g);
  for (const m of exportMatches) {
    if (m[1].length >= 3) exportedSymbols.add(m[1]);
  }
  if (relPath.endsWith('.py')) {
    const pyDefs = content.matchAll(/^(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/gm);
    for (const m of pyDefs) {
      if (!m[1].startsWith('_') && m[1].length >= 3) exportedSymbols.add(m[1]);
    }
  }

  // 5. HTTP routes and MCP tool / action names
  const routeMatches = content.matchAll(/app\.(?:get|post|put|delete|patch)\(\s*['"`]([^'"`]+)['"`]/g);
  for (const m of routeMatches) routesAndTools.add(m[1]);

  const caseMatches = content.matchAll(/case\s+['"]([a-z0-9_]+)['"]\s*:/g);
  for (const m of caseMatches) {
    if (m[1].length >= 4) routesAndTools.add(m[1]);
  }

  return {
    filePath: relPath.replace(/\\/g, '/'),
    headerComments,
    inlineAnnotations,
    exportedSymbols: Array.from(exportedSymbols).slice(0, 20),
    routesAndTools: Array.from(routesAndTools).slice(0, 20),
  };
}

export class DocChangeWatcher {
  private static instance: DocChangeWatcher;
  private watchers = new Map<string, FSWatcher>();
  private dirtyFiles = new Map<string, Set<string>>();
  private debounceTimers = new Map<string, NodeJS.Timeout>();

  public static getInstance(): DocChangeWatcher {
    if (!DocChangeWatcher.instance) {
      DocChangeWatcher.instance = new DocChangeWatcher();
    }
    return DocChangeWatcher.instance;
  }

  public getLedgerPath(workspaceRoot: string): string {
    return path.join(workspaceRoot, '.free-llm-mcp', 'doc-watch-suggestions.json');
  }

  /**
   * Starts a non-blocking recursive file watcher on `workspaceRoot` (or `src/` if present).
   * Safe to call multiple times; no-ops if already watching.
   */
  public startWatching(workspaceRoot: string): boolean {
    const root = path.resolve(workspaceRoot);
    if (this.watchers.has(root)) return false;

    const watchTarget = fssync.existsSync(path.join(root, 'src'))
      ? path.join(root, 'src')
      : root;

    try {
      const watcher = fssync.watch(watchTarget, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const abs = path.resolve(watchTarget, filename);
        const rel = path.relative(root, abs).replace(/\\/g, '/');
        if (rel.split('/').some(seg => EXCLUDE_DIRS.has(seg))) return;
        if (!WATCHED_EXTS.has(path.extname(rel))) return;

        let set = this.dirtyFiles.get(root);
        if (!set) {
          set = new Set();
          this.dirtyFiles.set(root, set);
        }
        set.add(rel);

        const existingTimer = this.debounceTimers.get(root);
        if (existingTimer) clearTimeout(existingTimer);
        this.debounceTimers.set(
          root,
          setTimeout(() => {
            void this.flushDirtyFiles(root);
          }, 1500)
        );
      });
      watcher.unref?.();
      this.watchers.set(root, watcher);
      return true;
    } catch {
      return false;
    }
  }

  public stopWatching(workspaceRoot?: string): void {
    if (workspaceRoot) {
      const root = path.resolve(workspaceRoot);
      const timer = this.debounceTimers.get(root);
      if (timer) clearTimeout(timer);
      this.debounceTimers.delete(root);
      this.watchers.get(root)?.close();
      this.watchers.delete(root);
      return;
    }
    for (const timer of this.debounceTimers.values()) clearTimeout(timer);
    this.debounceTimers.clear();
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
  }

  private async flushDirtyFiles(workspaceRoot: string): Promise<void> {
    const pending = Array.from(this.dirtyFiles.get(workspaceRoot) ?? []);
    if (pending.length === 0) return;
    this.dirtyFiles.delete(workspaceRoot);
    try {
      await this.mapChangesToDocSuggestions(workspaceRoot, pending);
    } catch {
      // Non-fatal background flush
    }
  }

  /**
   * Collects all markdown docs under `docs/` (excluding `docs/plans/`) and `README.md`.
   */
  private async collectDocFiles(workspaceRoot: string): Promise<Array<{ relPath: string; content: string }>> {
    const results: Array<{ relPath: string; content: string }> = [];

    const walk = async (dir: string) => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (EXCLUDE_DIRS.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        const rel = path.relative(workspaceRoot, full).replace(/\\/g, '/');
        if (entry.isDirectory()) {
          if (rel === 'docs/plans' || rel.endsWith('/docs/plans')) continue;
          await walk(full);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          try {
            const content = await fs.readFile(full, 'utf-8');
            results.push({ relPath: rel, content });
          } catch {
            // ignore unreadable doc
          }
        }
      }
    };

    await walk(path.join(workspaceRoot, 'docs'));

    for (const topDoc of ['README.md', 'AGENTS.md']) {
      try {
        const content = await fs.readFile(path.join(workspaceRoot, topDoc), 'utf-8');
        results.push({ relPath: topDoc, content });
      } catch {
        // optional
      }
    }

    return results;
  }

  /**
   * Maps changed source files (via extracted comments, symbols, routes, and docs-schema.yaml)
   * to affected markdown documentation files and persists suggestions offline.
   */
  public async mapChangesToDocSuggestions(
    workspaceRoot: string,
    changedRelPaths: string[]
  ): Promise<DocWatchSuggestion[]> {
    const root = path.resolve(workspaceRoot);
    const sourceFiles = changedRelPaths
      .map(p => p.replace(/\\/g, '/'))
      .filter(p => WATCHED_EXTS.has(path.extname(p)) && !p.startsWith('docs/'));

    if (sourceFiles.length === 0) return this.getPendingSuggestions(root);

    const docs = await this.collectDocFiles(root);
    const schema = await DocsSchemaManager.getInstance().loadSchema(root);
    const existing = await this.getPendingSuggestions(root);
    const byKey = new Map<string, DocWatchSuggestion>();
    for (const s of existing) {
      byKey.set(`${s.sourceFile}::${s.docFile}`, s);
    }

    const now = new Date().toISOString();

    for (const relSrc of sourceFiles) {
      let srcContent = '';
      try {
        srcContent = await fs.readFile(path.resolve(root, relSrc), 'utf-8');
      } catch {
        continue;
      }

      const signals = extractFileCommentSignals(srcContent, relSrc);
      const baseName = path.basename(relSrc, path.extname(relSrc));
      const comments = [...signals.headerComments, ...signals.inlineAnnotations].slice(0, 4);

      // 1. Explicit docs-schema.yaml mapping
      const schemaMatches = (schema?.codeDocsMapping ?? []).filter(
        m => m.codePath.replace(/\\/g, '/') === relSrc
      );
      const schemaDocPaths = new Set(schemaMatches.map(m => m.docPath.replace(/\\/g, '/')));

      for (const doc of docs) {
        const matchedSignals: string[] = [];
        let matchReason: DocWatchSuggestion['matchReason'] | null = null;

        if (schemaDocPaths.has(doc.relPath)) {
          matchReason = 'schema_mapping';
          matchedSignals.push(`schema:${relSrc}`);
        }

        const escBase = baseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (doc.content.includes(relSrc) || (baseName.length >= 5 && new RegExp(`\\b${escBase}\\b`, 'i').test(doc.content))) {
          matchReason = matchReason ?? 'symbol_or_path_mention';
          matchedSignals.push(baseName);
        }

        for (const sym of signals.exportedSymbols) {
          if (sym.length >= 4 && new RegExp(`\\b${sym}\\b`).test(doc.content)) {
            matchReason = matchReason ?? 'symbol_or_path_mention';
            matchedSignals.push(sym);
          }
          if (matchedSignals.length >= 5) break;
        }

        for (const rt of signals.routesAndTools) {
          if (doc.content.includes(rt)) {
            matchReason = matchReason ?? 'tool_or_route_mention';
            matchedSignals.push(rt);
          }
          if (matchedSignals.length >= 6) break;
        }

        if (!matchReason || matchedSignals.length === 0) continue;

        const commentHint = comments.length > 0
          ? ` Comments/notes: "${comments[0]}"`
          : '';
        byKey.set(`${relSrc}::${doc.relPath}`, {
          sourceFile: relSrc,
          docFile: doc.relPath,
          matchReason,
          matchedSignals: Array.from(new Set(matchedSignals)).slice(0, 6),
          extractedComments: comments,
          reason: `Source "${relSrc}" changed (${matchedSignals.slice(0, 3).join(', ')}). Review & update "${doc.relPath}".${commentHint}`,
          updatedAt: now,
        });
      }
    }

    const merged = Array.from(byKey.values()).slice(-100);
    await this.saveLedger(root, merged);
    return merged;
  }

  /**
   * Scans workspace changes (dirty watcher buffer + DiffScanner) and maps them offline.
   */
  public async scanAndMapChanges(
    workspaceRoot: string,
    explicitFiles?: string[]
  ): Promise<DocWatchSuggestion[]> {
    const root = path.resolve(workspaceRoot);
    const dirty = Array.from(this.dirtyFiles.get(root) ?? []);
    this.dirtyFiles.delete(root);

    let diffFiles: string[] = [];
    if (!explicitFiles || explicitFiles.length === 0) {
      try {
        const scan = await DiffScanner.scan(root);
        diffFiles = scan.changedFiles ?? [];
      } catch {
        diffFiles = [];
      }
    }

    const allChanged = Array.from(new Set([...(explicitFiles ?? []), ...dirty, ...diffFiles]));
    if (allChanged.length === 0) {
      return this.getPendingSuggestions(root);
    }
    return this.mapChangesToDocSuggestions(root, allChanged);
  }

  public async getPendingSuggestions(workspaceRoot: string): Promise<DocWatchSuggestion[]> {
    try {
      const raw = await fs.readFile(this.getLedgerPath(path.resolve(workspaceRoot)), 'utf-8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  public async clearSuggestions(workspaceRoot: string, docFile?: string): Promise<void> {
    const root = path.resolve(workspaceRoot);
    if (!docFile) {
      await this.saveLedger(root, []);
      return;
    }
    const norm = docFile.replace(/\\/g, '/');
    const remaining = (await this.getPendingSuggestions(root)).filter(s => s.docFile !== norm);
    await this.saveLedger(root, remaining);
  }

  private async saveLedger(workspaceRoot: string, suggestions: DocWatchSuggestion[]): Promise<void> {
    const ledgerPath = this.getLedgerPath(workspaceRoot);
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true });
    await fs.writeFile(ledgerPath, JSON.stringify(suggestions, null, 2), 'utf-8');
  }
}
