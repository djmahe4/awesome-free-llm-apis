import { getMcpDir } from '../utils/mcp-home.js';
import { resolveWithin } from '../utils/workspace-roots.js';
import fetch from 'node-fetch';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { resolveConfigDir } from '../utils/config-path.js';
import { listHermesSkills, findHermesSkill, loadHermesSkillContent, searchHermesSkills } from '../hermes/loader.js';
import { RunRegistry } from '../pipeline/middlewares/RunRegistry.js';
import { parseGitHubRepoUrl, loadSkillPromptFromRepo, discoverRepoSkills } from '../reverse/github-skills.js';

const SKILL_INDEX_URL = 'https://sickn33.github.io/agentic-awesome-skills/skills.json';
const RAW_BASE_URL = 'https://raw.githubusercontent.com/sickn33/agentic-awesome-skills/main';
const API_BASE_URL = 'https://api.github.com/repos/sickn33/agentic-awesome-skills/contents';

interface SkillIndexEntry {
  id?: string;
  name?: string;
  path?: string;
  description?: string;
  plugin?: {
    setup?: {
      type?: string;
      summary?: string;
      docs?: string | null;
    };
  };
}

export interface LoadSkillPromptInput {
  type: 'load' | 'search' | 'list';
  keywords?: string[];
  name?: string;
  /** @internal alias of `name`, still accepted from older callers; `name` is the documented field. */
  skill?: string;
  workspaceDir?: string;
  /** 'hermes' searches/loads the bundled external/hermes/ skill set instead of the agentic-awesome index. */
  source?: 'agentic-awesome' | 'hermes';
  /** Identifies a background multi-file download run across calls for a 'load' of a large agentic-awesome skill; defaults to the skill name. */
  sessionId?: string;
  /** 'run' (default) starts/returns a background download run; 'status' polls it. Mirrors use_free_llm's run/continue/status pattern — a skill with many files can legitimately take a while, so this shouldn't be killed by a hard timeout. */
  pollAction?: 'run' | 'status';
  /** @internal Custom directory for installing skills, used in tests. */
  targetSkillsDir?: string;
  /** @internal Mockable fetch double for testing. */
  fetchImpl?: any;
  /** @internal GitHub token override for testing. */
  token?: string;
}

export interface LoadSkillPromptResult {
  success: boolean;
  skills?: { name: string, description: string }[];
  suggestions?: { name: string, description: string }[];
  filePath?: string;
  error?: string;
  skill?: string;
  description?: string;
  terminalSetupHint?: string;
  prompt?: string;
  status?: 'running';
  sessionId?: string;
  message?: string;
}

// Background agentic-awesome skill downloads, keyed by run key — a skill can have
// many files, and fetchAllFiles() recurses through them sequentially, so a large
// skill runs off the request/response path instead of blocking the whole call;
// callers poll with pollAction:'status' using the same sessionId.
const skillDownloadResultsCache = new Map<string, LoadSkillPromptResult>();

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

const FETCH_TIMEOUT_MS = 15_000;

// fetchAllFiles() below recurses through GitHub API directory listings, calling
// this per directory and per file — an unbounded fetch() here previously let a
// GitHub rate-limit stall or network partition hang the whole skill load with
// no way to abort or recover.
async function fetchWithTimeout(url: string): Promise<import('node-fetch').Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { signal: controller.signal as any });
  } catch (err: any) {
    if (err.name === 'AbortError') {
      throw new Error(`Timed out fetching ${url} after ${FETCH_TIMEOUT_MS}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  return (await response.json()) as T;
}

async function fetchText(url: string): Promise<string> {
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url}: HTTP ${response.status}`);
  return await response.text();
}

async function getBaseDir(workspaceDir?: string): Promise<string> {
  if (workspaceDir) {
    return resolveConfigDir(workspaceDir);
  }
  return getMcpDir();
}

async function getLocalSkillsIndex(configDir: string): Promise<SkillIndexEntry[]> {
  const indexFile = path.join(configDir, 'skills.json');

  try {
    const stats = await fs.stat(indexFile);
    const now = Date.now();
    const oneDay = 24 * 60 * 60 * 1000;

    if (now - stats.mtimeMs > oneDay) {
      return await refreshSkillsIndex(configDir, indexFile);
    }

    const content = await fs.readFile(indexFile, 'utf-8');
    return JSON.parse(content);
  } catch (e) {
    return await refreshSkillsIndex(configDir, indexFile);
  }
}

async function refreshSkillsIndex(configDir: string, indexFile: string): Promise<SkillIndexEntry[]> {
  await fs.mkdir(configDir, { recursive: true });
  const index = await fetchJson<SkillIndexEntry[]>(SKILL_INDEX_URL);
  await fs.writeFile(indexFile, JSON.stringify(index, null, 2));
  return index;
}

async function searchSkills(keywords: string[], baseDir: string): Promise<{ name: string, description: string }[]> {
  const index = await getLocalSkillsIndex(baseDir);
  if (!keywords || keywords.length === 0) return [];

  const scored = index.map(entry => {
    let score = 0;
    const target = `${entry.id} ${entry.name} ${entry.description}`.toLowerCase();
    keywords.forEach(k => {
      if (target.includes(normalize(k))) score++;
    });
    return {
      name: entry.name || entry.id || '',
      description: entry.description || '',
      score
    };
  })
  .filter(e => e.score > 0)
  .sort((a, b) => b.score - a.score);

  return scored.slice(0, 10).map(e => ({ name: e.name, description: e.description }));
}

async function fetchAllFiles(
  skillPath: string,
  accumulator: { path: string, content: string }[] = [],
  onFile?: (count: number) => void,
): Promise<{ path: string, content: string }[]> {
  const response = await fetchWithTimeout(`${API_BASE_URL}/${skillPath}`);
  if (!response.ok) throw new Error(`Failed to fetch contents of ${skillPath}: HTTP ${response.status}`);
  const items = await response.json() as any[];

  for (const item of items) {
    if (item.type === 'dir') {
      await fetchAllFiles(item.path, accumulator, onFile);
    } else if (item.type === 'file') {
      const ext = item.name.split('.').pop()?.toLowerCase();
      const textExtensions = ['md', 'txt', 'js', 'ts', 'py', 'sh', 'json', 'yml', 'yaml', 'jsx', 'tsx'];
      if (textExtensions.includes(ext || '')) {
        const content = await fetchText(item.download_url);
        accumulator.push({ path: item.path, content });
        onFile?.(accumulator.length);
      }
    }
  }
  return accumulator;
}

async function loadHermesSkillPrompt(input: LoadSkillPromptInput): Promise<LoadSkillPromptResult> {
  if (input.type === 'list') {
    const skills = await listHermesSkills();
    return { success: true, skills: skills.map(s => ({ name: s.name, description: s.description })) };
  }

  if (input.type === 'search') {
    const results = await searchHermesSkills(input.keywords || []);
    return { success: true, skills: results.map(s => ({ name: s.name, description: s.description })) };
  }

  if (input.type === 'load') {
    const name = input.name || input.skill || '';
    const found = await findHermesSkill(name);
    if (!found) {
      const keywords = name.split(/\s+/).filter(Boolean);
      const results = await searchHermesSkills(keywords);
      return {
        success: false,
        error: `Skill "${name}" not found`,
        suggestions: results.map(s => ({ name: s.name, description: s.description })),
      };
    }

    const loaded = await loadHermesSkillContent(found.id);
    if (!loaded) {
      return { success: false, error: `Hermes skill "${name}" was found in the manifest but its SKILL.md is missing on disk — run \`npm run fetch-hermes\`.` };
    }

    return {
      success: true,
      skill: found.name,
      description: found.description,
      prompt: loaded.content,
    };
  }

  return { success: false, error: 'Invalid type for source "hermes". Use "load", "search", or "list".' };
}


/** A skill id that is safe to use as ONE folder name under skills/ (null otherwise). */
export function safeSkillSlug(id: unknown): string | null {
  if (typeof id !== 'string') return null;
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id) && !id.includes('..') ? id : null;
}

/** Resolves a remote file path inside a skill folder; null when it would land outside (or is not a plain relative path). */
export function resolveSkillFile(skillDir: string, relativePath: string): string | null {
  if (typeof relativePath !== 'string' || relativePath.length === 0 || relativePath.includes('\0')) return null;
  if (/^[a-zA-Z]:/.test(relativePath) || path.isAbsolute(relativePath) || relativePath.startsWith('/') || relativePath.startsWith('\\')) return null;
  return resolveWithin(skillDir, relativePath);
}

export async function loadSkillPrompt(input: LoadSkillPromptInput): Promise<LoadSkillPromptResult> {
  const targetRepo = input.name || input.skill;
  const parsed = targetRepo ? parseGitHubRepoUrl(targetRepo) : null;
  if (
    parsed &&
    (input.type === 'load' || input.type === 'search' || input.type === 'list')
  ) {
    if (input.type === 'list' || input.type === 'search') {
      const result = await discoverRepoSkills({
        owner: parsed.owner,
        repo: parsed.repo,
        fetchImpl: input.fetchImpl,
        token: input.token,
      });
      let skills = result.skills.map(s => ({ name: s.name, description: s.description }));
      if (input.type === 'search') {
        const rawKeywords = (input.keywords && input.keywords.length > 0)
          ? input.keywords
          : (input.name && input.name !== targetRepo ? input.name : '').split(/\s+/).filter(k => k.trim().length > 0);
        if (rawKeywords.length > 0) {
          const lowerKeywords = rawKeywords.map(k => k.toLowerCase());
          skills = skills.filter(s => {
            const combined = `${s.name} ${s.description}`.toLowerCase();
            return lowerKeywords.some(kw => combined.includes(kw));
          });
        }
      }
      return { success: true, skills };
    }

    if (input.type === 'load') {
      let skillName = (input.skill && !parseGitHubRepoUrl(input.skill) ? input.skill : undefined)
        ?? (input.name && !parseGitHubRepoUrl(input.name) ? input.name : undefined)
        ?? input.keywords?.[0];
      return await loadSkillPromptFromRepo({
        repoUrl: targetRepo!,
        skillName,
        workspaceDir: input.workspaceDir,
        targetSkillsDir: input.targetSkillsDir,
        overwrite: true,
        fetchImpl: input.fetchImpl,
        token: input.token,
      });
    }
  }
  try {
    if (input.source === 'hermes') {
      return await loadHermesSkillPrompt(input);
    }

    const configDir = await getBaseDir(input.workspaceDir);

  if (input.type === 'search') {
    const rawKeywords = (input.keywords && input.keywords.length > 0)
      ? input.keywords
      : (input.name || input.skill || '').split(/\s+/).filter(k => k.trim().length > 0);

    if (rawKeywords.length === 0) {
      // Empty keywords array provided — return empty result immediately to avoid context bloat
      return { success: true, skills: [] };
    }

    if ((input as any).source === 'hermes') {
      const results = await searchHermesSkills(rawKeywords);
      return { success: true, skills: results.map(s => ({ name: s.name, description: s.description })) };
    }

    // Try local/online index first, then fallback to bundled Hermes skills
    const localResults = await searchSkills(rawKeywords, configDir);
    if (localResults.length > 0) {
      return { success: true, skills: localResults };
    }

    const hermesResults = await searchHermesSkills(rawKeywords);
    return { success: true, skills: hermesResults.map(s => ({ name: s.name, description: s.description })) };
  }

    if (input.type === 'load') {
      const name = input.name || input.skill || '';

      if (input.pollAction === 'status') {
        const runKey = `load_skill_prompt:${input.sessionId || name}`;
        const run = RunRegistry.get(runKey);
        if (!run) {
          return { success: false, error: `No download run found for sessionId '${input.sessionId || name}'. Call with type:'load' first.` };
        }
        if (!run.done) {
          return { success: true, status: 'running', sessionId: input.sessionId || name, message: `Downloading skill files: ${run.completedCount}/${run.totalCount} (last: ${run.lastSubtask || 'n/a'})` };
        }
        return skillDownloadResultsCache.get(runKey) || { success: false, error: 'Run finished but no cached result was found.' };
      }

      // 1. Hermes check first: if bundled Hermes skill exists, load it immediately
      if (input.source !== 'agentic-awesome') {
        const hermesFound = await findHermesSkill(name);
        if (hermesFound) {
          const loaded = await loadHermesSkillContent(hermesFound.id);
          if (loaded) {
            return {
              success: true,
              skill: hermesFound.name,
              description: hermesFound.description,
              prompt: loaded.content,
            };
          }
        }
      }

      // 2. Otherwise search and load from local/remote agentic-awesome index
      const index = await getLocalSkillsIndex(configDir);
      const found = index.find(e => normalize(e.name || '') === normalize(name) || normalize(e.id || '') === normalize(name));

      if (!found || !found.path) {
        const keywords = name.split(/\s+/).filter(k => k.length > 0);
        const results = await searchSkills(keywords, configDir);
        if (results.length > 0) {
          return {
            success: false,
            error: `Skill "${name}" not found`,
            suggestions: results,
          };
        }
        // Fallback to Hermes search if local index search yields no results
        const hermesResults = await searchHermesSkills(keywords);
        return {
          success: false,
          error: `Skill "${name}" not found`,
          suggestions: hermesResults.map(s => ({ name: s.name, description: s.description })),
        };
      }

      // The id comes from a remote index: it becomes a folder name, so it must be a plain slug.
      const slug = safeSkillSlug(found.id || found.name || name);
      if (!slug) {
        return { success: false, error: `Refusing to install skill: its id ${JSON.stringify(String(found.id || found.name || name).slice(0, 60))} is not a plain folder name.` };
      }
      const skillDir = path.join(configDir, 'skills', slug);
      await fs.mkdir(skillDir, { recursive: true });

      const skillPath = found.path.replace(/^\/+/, '');
      const runKey = `load_skill_prompt:${input.sessionId || name}`;

      const existingRun = RunRegistry.get(runKey);
      if (existingRun && !existingRun.done) {
        return { success: true, status: 'running', sessionId: input.sessionId || name, message: `Download already running: ${existingRun.completedCount}/${existingRun.totalCount}. Poll with pollAction:'status'.` };
      }

      const run = RunRegistry.start(runKey);
      (async () => {
        try {
          const files = await fetchAllFiles(skillPath, [], (count) => {
            RunRegistry.progress(runKey, `${count} file(s) discovered`, count, Math.max(count, run.totalCount));
          });
          run.totalCount = files.length;

          for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const relativePath = file.path.replace(`${skillPath}/`, '');
            // Remote file paths are untrusted too: never write outside the skill folder.
            const fullPath = resolveSkillFile(skillDir, relativePath);
            if (!fullPath) throw new Error(`Refusing to write outside the skill folder: ${JSON.stringify(relativePath.slice(0, 80))}`);
            await fs.mkdir(path.dirname(fullPath), { recursive: true });
            await fs.writeFile(fullPath, file.content);
            RunRegistry.progress(runKey, relativePath, i + 1, files.length);
          }

          const skillMdPath = path.join(skillDir, 'SKILL.md');
          const skillMdContent = await fs.readFile(skillMdPath, 'utf-8');

          skillDownloadResultsCache.set(runKey, {
            success: true,
            filePath: skillMdPath,
            skill: found.name || found.id || name,
            description: found.description || '',
            prompt: skillMdContent,
          });
          RunRegistry.finish(runKey);
        } catch (err: any) {
          skillDownloadResultsCache.set(runKey, { success: false, error: err?.message || 'Unknown error occurred.' });
          RunRegistry.finish(runKey, err?.message);
        }
      })();

      return {
        success: true,
        status: 'running',
        sessionId: input.sessionId || name,
        message: `Started downloading skill '${name}' in the background. Poll with pollAction:'status' and the same sessionId.`,
      };
    }

    return { success: false, error: 'Invalid type. Use "load" or "search".' };
  } catch (error: any) {
    return { success: false, error: error?.message || 'Unknown error occurred.' };
  }
}
