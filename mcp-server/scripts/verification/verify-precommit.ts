import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { extractServerActions, extractPlaygroundActions, extractQuickstartActionRows, findActionDrift } from './action-sync.js';
import { findUndocumentedKeys, findNewDocGaps, findClosedDocGaps, type DocGaps } from './doc-sync.js';
import { computeGaps, findNewGaps, findClosedGaps, type Gaps } from './param-gaps.js';
import { findTempHygieneProblems, findRetrylessRemovals } from './test-hygiene.js';
import { handlerForTool, findHandlerSource, handlerInputType, findTypeSource, interfaceFields, findInputDrift, branchArgReads, browserParamDrift } from './input-sync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function run(cmd: string, cwd: string) {
  console.log(`[Check] Running: ${cmd} (in ${cwd})`);
  execSync(cmd, { cwd, stdio: 'inherit' });
}

async function main() {
  const mcpDir = path.resolve(__dirname, '..', '..');
  const rootDir = path.resolve(mcpDir, '..');

  console.log('=== Pre-Commit Quality & Tool Integrity Checks ===\n');

  // 1. TypeScript compiler diagnostics check on mcp-server/src
  console.log('1. Verifying TypeScript compilation (tsc -p tsconfig.build.json --noEmit)...');
  try {
    run('npx tsc -p tsconfig.build.json --noEmit', mcpDir);
    console.log('✓ TypeScript compilation check passed.\n');
  } catch (err) {
    console.error('✗ TypeScript compilation failed!');
    process.exit(1);
  }

  // 2. Tool Sync Check: Compare MCP tools against Docs, Skills, Playground, and Quickstart
  console.log('2. Verifying tool sync across docs, skills, playground, and quickstart...');

  const mcpIndexPath = path.join(mcpDir, 'src', 'mcp', 'index.ts');
  const mcpContent = fs.readFileSync(mcpIndexPath, 'utf-8');

  // Extract tools inside ListToolsRequestSchema handler
  const listToolsMatch = mcpContent.match(/ListToolsRequestSchema[\s\S]*?tools:\s*\[([\s\S]*?)\]\s*,\s*\}\)\);/);
  if (!listToolsMatch) {
    throw new Error('Could not find tools array inside ListToolsRequestSchema in src/mcp/index.ts');
  }
  const toolsBlock = listToolsMatch[1];

  const registeredTools = new Set<string>();
  const lines = toolsBlock.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//')) continue; // Ignore commented-out/deprecated tools
    const m = trimmed.match(/^name:\s*'([a-z0-9_]+)'/);
    if (m) {
      registeredTools.add(m[1]);
    }
  }

  console.log(`Found ${registeredTools.size} registered tools: ${Array.from(registeredTools).join(', ')}`);

  // Check Docs / References
  const referencesDir = path.join(mcpDir, 'docs', 'skill', 'references');
  const skillMdPath = path.join(mcpDir, 'docs', 'skill', 'SKILL.md');
  const skillContent = fs.readFileSync(skillMdPath, 'utf-8');

  const missingSkillDocs: string[] = [];
  const missingRefFiles: string[] = [];

  for (const tool of registeredTools) {
    if (!skillContent.includes(`### \`${tool}\``)) {
      missingSkillDocs.push(tool);
    }
    const refFile = path.join(referencesDir, `${tool}.md`);
    if (!fs.existsSync(refFile)) {
      missingRefFiles.push(tool);
    }
  }

  if (missingSkillDocs.length > 0) {
    console.warn(`⚠ Warning: Following tools missing in SKILL.md: ${missingSkillDocs.join(', ')}`);
  } else {
    console.log('✓ SKILL.md contains all registered tools.');
  }

  if (missingRefFiles.length > 0) {
    console.warn(`⚠ Notice: Tools without dedicated reference .md: ${missingRefFiles.join(', ')}`);
  } else {
    console.log('✓ Dedicated reference markdown files verified.');
  }

  // Verify Architectural and Core Documentation Integrity
  const requiredDocs = [
    { file: path.join(mcpDir, 'docs', 'guide.md'), needles: ['SearchRouterMiddleware', 'Phase 3: Routing', 'Quantum Scoring'] },
    { file: path.join(mcpDir, 'docs', 'setup.md'), needles: ['SearchRouterMiddleware', 'agent_harness', 'coding_agents'] },
    { file: path.join(mcpDir, 'docs', 'mcp-development.md'), needles: ['skill/references/architecture.md', 'skill/references/memory-usage.md', 'skill/references/agent_harness.md'] },
    { file: path.join(mcpDir, 'docs', 'skill', 'references', 'architecture.md'), needles: ['SearchRouterMiddleware', 'PersistenceManager', 'Consolidated Pipeline Directory Layout'] },
    { file: path.join(mcpDir, 'docs', 'skill', 'references', 'memory-usage.md'), needles: ['PersistenceManager', 'searchProviders', 'LOCAL_PERSIST_INTERVAL_MS'] },
    { file: path.join(mcpDir, 'README.md'), needles: ['15 zero-token-cost tools', 'SearchRouterMiddleware', 'agent_harness'] },
    { file: path.join(rootDir, 'README.md'), needles: ['15 zero-cost tools', 'SearchRouterMiddleware', 'agent_harness'] }
  ];

  for (const doc of requiredDocs) {
    if (!fs.existsSync(doc.file)) {
      console.error(`✗ Missing required documentation file: ${path.relative(rootDir, doc.file)}`);
      process.exit(1);
    }
    const content = fs.readFileSync(doc.file, 'utf-8');
    for (const needle of doc.needles) {
      if (!content.includes(needle)) {
        console.error(`✗ Documentation drift in ${path.relative(rootDir, doc.file)}: missing required section/token "${needle}"`);
        process.exit(1);
      }
    }
  }
  console.log('✓ Core documentation and architectural references verified.');


  // Check Dashboard Playground and Quickstart tabs
  const dashboardHtmlPath = path.join(mcpDir, 'dashboard', 'index.html');
  const dashboardJsDir = path.join(mcpDir, 'dashboard', 'js');
  const htmlContent = fs.readFileSync(dashboardHtmlPath, 'utf-8');
  // app.js was split into dashboard/js/NN-*.js; zero-padded names make
  // lexical sort == script-tag load order (see index.html footer).
  const appContent = fs.readdirSync(dashboardJsDir)
    .filter((f) => f.endsWith('.js'))
    .sort()
    .map((f) => fs.readFileSync(path.join(dashboardJsDir, f), 'utf-8'))
    .join('');

  const missingPlayground: string[] = [];
  const missingQuickstart: string[] = [];

  for (const tool of registeredTools) {
    // Check TOOLS array in app.js
    if (!appContent.includes(`id: '${tool}'`)) {
      missingPlayground.push(tool);
    }
    // Check Quickstart section in index.html
    if (!htmlContent.includes(`<span class="qs-tool-name">${tool}</span>`)) {
      missingQuickstart.push(tool);
    }
  }

  if (missingPlayground.length > 0) {
    console.error(`✗ Error: Tool playground is missing definitions for: ${missingPlayground.join(', ')}`);
    process.exit(1);
  } else {
    console.log('✓ Tool Playground (app.js) contains definitions for all tools.');
  }

  if (missingQuickstart.length > 0) {
    console.error(`✗ Error: Quickstart documentation tab is missing cards for: ${missingQuickstart.join(', ')}`);
    process.exit(1);
  } else {
    console.log('✓ Quickstart Tab (index.html) contains schemas for all tools.');
  }

  // 3. Parameter Schema Matching Across MCP Server, Playground, and Quickstart
  console.log('\n3. Verifying parameter schema matching across files...');

  // Extract properties per tool from src/mcp/index.ts
  const mcpToolProperties: Record<string, string[]> = {};
  const toolSplit = toolsBlock.split(/\{\s*name:\s*'/);
  for (const part of toolSplit) {
    const trimmed = part.trim();
    if (!trimmed || trimmed.startsWith('//')) continue;
    const nameMatch = trimmed.match(/^([a-z0-9_]+)'/);
    if (!nameMatch) continue;
    const toolName = nameMatch[1];
    if (!registeredTools.has(toolName)) continue;

    // Scan properties: { ... } matching balanced braces
    const pIdx = trimmed.indexOf('properties: {');
    const props: string[] = [];
    if (pIdx !== -1) {
      const openBrace = pIdx + 'properties: {'.length - 1;
      let depth = 0;
      let endBrace = -1;
      for (let i = openBrace; i < trimmed.length; i++) {
        if (trimmed[i] === '{') depth++;
        else if (trimmed[i] === '}') {
          depth--;
          if (depth === 0) { endBrace = i; break; }
        }
      }
      if (endBrace !== -1) {
        const propBlock = trimmed.slice(openBrace + 1, endBrace);
        // Only extract top-level keys
        let innerDepth = 0;
        const propLines = propBlock.split('\n');
        for (const line of propLines) {
          const tLine = line.trim();
          if (innerDepth === 0) {
            const keyMatch = tLine.match(/^([a-zA-Z0-9_]+):/);
            if (keyMatch && !tLine.startsWith('//')) {
              props.push(keyMatch[1]);
            }
          }
          for (const ch of line) {
            if (ch === '{') innerDepth++;
            else if (ch === '}') innerDepth = Math.max(0, innerDepth - 1);
          }
        }
      }
    }
    mcpToolProperties[toolName] = props;
  }

  // Extract fields per tool in app.js TOOLS
  const playgroundFields: Record<string, string[]> = {};
  const toolsStartIdx = appContent.indexOf('const TOOLS = [');
  const toolsEndIdx = appContent.indexOf('let activeTool = TOOLS[0];');
  if (toolsStartIdx !== -1 && toolsEndIdx !== -1) {
    const toolsSlice = appContent.slice(toolsStartIdx, toolsEndIdx);
    const toolBlocks = toolsSlice.split(/\n\s*\{\s*\n\s*id:\s*'/);
    for (let i = 1; i < toolBlocks.length; i++) {
      const b = toolBlocks[i];
      const toolName = b.slice(0, b.indexOf("'"));
      const fieldsIdx = b.indexOf('fields: [');
      if (fieldsIdx !== -1) {
        // Balanced square bracket search
        let depth = 0;
        let endIdx = -1;
        for (let j = fieldsIdx + 'fields: ['.length - 1; j < b.length; j++) {
          if (b[j] === '[') depth++;
          else if (b[j] === ']') {
            depth--;
            if (depth === 0) { endIdx = j; break; }
          }
        }
        if (endIdx !== -1) {
          const fieldsBlock = b.slice(fieldsIdx, endIdx);
          const fMatches = [...fieldsBlock.matchAll(/id:\s*'([a-zA-Z0-9_]+)'/g)].map(x => x[1]);
          playgroundFields[toolName] = fMatches;
        }
      }
    }
  }

  // Extract parameters per tool in Quickstart table
  const quickstartParams: Record<string, string[]> = {};
  const qsCards = htmlContent.split('<details class="qs-tool-card"');
  for (let i = 1; i < qsCards.length; i++) {
    const card = qsCards[i];
    const nameMatch = card.match(/<span class="qs-tool-name">([a-z0-9_]+)<\/span>/);
    if (!nameMatch) continue;
    const qTool = nameMatch[1];
    const tableMatch = card.match(/<table class="qs-table">([\s\S]*?)<\/table>/);
    if (tableMatch) {
      const pMatches = [...tableMatch[1].matchAll(/<tr><td><code>([a-zA-Z0-9_]+)<\/code><\/td>/g)].map(x => x[1]);
      quickstartParams[qTool] = pMatches;
    }
  }

  let driftWarnings = 0;
  for (const tool of registeredTools) {
    const mcpProps = mcpToolProperties[tool] || [];
    const pgFields = playgroundFields[tool] || [];
    const qsProps = quickstartParams[tool] || [];

    console.log(`Checking [${tool}] - Schema props (${mcpProps.length}), Playground fields (${pgFields.length}), Quickstart params (${qsProps.length})`);

    // Check for schema properties missing from playground or quickstart
    const missingInPlayground = mcpProps.filter(p => !pgFields.includes(p));
    const missingInQuickstart = mcpProps.filter(p => !qsProps.includes(p));

    if (missingInPlayground.length > 0) {
      console.warn(`  ↳ Playground (app.js) omitted props: ${missingInPlayground.join(', ')}`);
      driftWarnings++;
    }
    if (missingInQuickstart.length > 0) {
      console.warn(`  ↳ Quickstart (index.html) omitted props: ${missingInQuickstart.join(', ')}`);
      driftWarnings++;
    }
  }

  // Gaps already on record are tolerated (the baseline can only shrink); a new one fails the commit.
  {
    const baselinePath = path.join(__dirname, 'param-gaps.baseline.json');
    const current = computeGaps(mcpToolProperties, playgroundFields, quickstartParams, registeredTools);
    if (process.env.UPDATE_PARAM_BASELINE === '1') {
      fs.writeFileSync(baselinePath, JSON.stringify(current, null, 2) + String.fromCharCode(10), 'utf-8');
      console.log(`✓ Wrote ${path.relative(mcpDir, baselinePath)}`);
    }
    const baseline: Gaps = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf-8')) : {};
    const added = findNewGaps(current, baseline);
    if (added.length > 0) {
      for (const g of added) console.error(`✗ New frontend gap ${g}`);
      console.error('  Add the input to the playground (dashboard/js/04-playground-form.js) and the Quickstart table, or run with UPDATE_PARAM_BASELINE=1 to record it as a known gap.');
      process.exit(1);
    }
    for (const c of findClosedGaps(current, baseline)) console.warn(`ℹ Gap closed, regenerate the baseline (UPDATE_PARAM_BASELINE=1): ${c}`);
  }

  if (driftWarnings === 0) {
    console.log('✓ 100% parameter schema alignment across MCP server, playground, and quickstart.');
  } else {
    console.log(`ℹ Schema check completed with ${driftWarnings} parameter variance notices (documented variances).`);
  }

  // 3a. Input-type drift (hard fail): for every tool, follow the handler src/mcp/index.ts calls to the
  // module it is imported from, read the handler's input type, and require every caller-facing field in
  // the MCP inputSchema (fields meant for in-process callers carry `@internal` in their JSDoc). Handlers
  // without an object input type are checked by the args their dispatch branch reads; browser_tool by its
  // zod params against what each handler reads (or src/browser/unsupported.ts refuses).
  {
    const indexFile = mcpIndexPath;
    const serverRoot = path.resolve(path.dirname(mcpIndexPath), '..', '..');
    const inputProblems: string[] = [];
    for (const tool of registeredTools) {
      const props = mcpToolProperties[tool] || [];
      const h = handlerForTool(mcpContent, tool);
      const modFile = h ? path.resolve(path.dirname(indexFile), h.module).replace(/\.js$/, '.ts') : null;
      const hs = modFile && fs.existsSync(modFile) ? findHandlerSource(modFile, h!.fn) : null;
      const type = hs ? handlerInputType(hs.src, h!.fn) : null;
      const ts = type ? findTypeSource(hs!.file, type) : null;
      const fields = ts ? interfaceFields(ts.src, type!) : null;
      if (fields) {
        inputProblems.push(...findInputDrift(tool, fields, props));
      } else {
        for (const a of branchArgReads(mcpContent, tool)) {
          if (!props.includes(a)) inputProblems.push(`${tool}: arg '${a}' read in its dispatch branch is missing from the MCP inputSchema`);
        }
      }
    }
    inputProblems.push(...browserParamDrift(
      fs.readFileSync(path.join(serverRoot, 'src/browser/actionSchemas.ts'), 'utf8'),
      fs.readFileSync(path.join(serverRoot, 'src/browser/dispatch.ts'), 'utf8'),
      fs.readFileSync(path.join(serverRoot, 'src/browser/unsupported.ts'), 'utf8'),
    ));
    if (inputProblems.length > 0) {
      for (const p of inputProblems) console.error(`✗ Input drift ${p}`);
      console.error('  Add the field to the tool\'s inputSchema in src/mcp/index.ts, or mark it @internal in the input type if MCP callers must not set it.');
      process.exit(1);
    }
    console.log('✓ Every caller-facing input field of every tool handler is in its MCP inputSchema.');
  }

  // 3b. Action enums must be reachable from the playground and listed in the Quickstart (hard fail)
  const actionProblems = findActionDrift(
    extractServerActions(toolsBlock, registeredTools),
    extractPlaygroundActions(appContent),
    extractQuickstartActionRows(htmlContent),
  );
  if (actionProblems.length > 0) {
    for (const p of actionProblems) console.error(`✗ Action drift ${p}`);
    process.exit(1);
  }
  console.log('✓ Every tool action in src/mcp/index.ts is in the playground and Quickstart.');

  // 4. Provider Keys & Rate Limit / Health Tracking Sync
  console.log('\n4. Verifying .env.example provider keys against Quickstart tables and tracking...');
  const envExamplePath = path.join(mcpDir, '.env.example');
  const envExampleContent = fs.readFileSync(envExamplePath, 'utf-8');

  // Extract all provider key environment variable names
  const envKeys = new Set<string>();
  for (const line of envExampleContent.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Z0-9_]+)=/);
    if (match) {
      const varName = match[1];
      if (
        varName.endsWith('_KEY') ||
        varName.endsWith('_TOKEN') ||
        varName.endsWith('_ID') ||
        varName.endsWith('_URL')
      ) {
        // Exclude server/config keys
        if (!['FIREBASE_API_KEY', 'FIREBASE_AUTH_DOMAIN', 'FIREBASE_PROJECT_ID', 'FIREBASE_STORAGE_BUCKET', 'FIREBASE_MESSAGING_SENDER_ID', 'FIREBASE_APP_ID', 'FIREBASE_MEASUREMENT_ID', 'MCP_SECRET_KEY'].includes(varName)) {
          envKeys.add(varName);
        }
      }
    }
  }

  console.log(`Checking ${envKeys.size} provider environment variables: ${Array.from(envKeys).join(', ')}`);

  // Check coverage in dashboard/index.html quickstart tables
  const missingInQuickstartKeys: string[] = [];
  for (const envKey of envKeys) {
    if (!htmlContent.includes(`<code>${envKey}</code>`)) {
      missingInQuickstartKeys.push(envKey);
    }
  }

  if (missingInQuickstartKeys.length > 0) {
    console.error(`✗ .env.example keys missing from Quickstart tables in dashboard/index.html: ${missingInQuickstartKeys.join(', ')}`);
    process.exit(1);
  }
  console.log('✓ All .env.example provider keys documented in dashboard Quickstart tables.');

  // Verify rate-limit and circuit breaker error tracking across LLM and Search providers
  const persistencePath = path.join(mcpDir, 'src', 'utils', 'PersistenceManager.ts');
  const persistenceContent = fs.readFileSync(persistencePath, 'utf-8');
  if (!persistenceContent.includes('searchProviders?: Record<string')) {
    console.error('✗ PersistenceManager missing searchProviders persistent tracking interface.');
    process.exit(1);
  }
  if (!persistenceContent.includes('cooldownUntil?: number')) {
    console.error('✗ PersistenceManager missing cooldownUntil / rate limit tracking.');
    process.exit(1);
  }
  console.log('✓ PersistenceManager implements durable rate limit & circuit breaker tracking for LLM and Search.');

  // 5. Reasoning Model Count Verification (src/config/models.ts vs SKILL.md)
  console.log('\n5. Verifying reasoning / planning provider model counts against SKILL.md...');

  const modelsFilePath = path.join(mcpDir, 'src', 'config', 'models.ts');
  const modelsContent = fs.readFileSync(modelsFilePath, 'utf-8');

  // Extract model IDs marked with isReasoning: true
  const reasoningModelIds = new Set<string>();
  for (const line of modelsContent.split('\n')) {
    if (line.includes('isReasoning: true')) {
      const match = line.match(/'([^']+)'/);
      if (match) {
        reasoningModelIds.add(match[1]);
      }
    }
  }

  // Parse active providers from registry.ts
  const registryPath = path.join(mcpDir, 'src', 'providers', 'registry.ts');
  const registryContent = fs.readFileSync(registryPath, 'utf-8');
  const activeProviderFiles = new Set<string>();
  const newProviderMatches = [...registryContent.matchAll(/new\s+([A-Za-z0-9_]+)Provider\s*\(\)/g)];
  for (const m of newProviderMatches) {
    const className = m[1];
    const importRegex = new RegExp(`import\\s*\\{[^}]*\\b${className}Provider\\b[^}]*\\}\\s*from\\s*'\\./([^']+)\\.js'`);
    const importMatch = registryContent.match(importRegex);
    if (importMatch) {
      activeProviderFiles.add(`${importMatch[1]}.ts`);
    }
  }

  const providersDir = path.join(mcpDir, 'src', 'providers');
  const actualProviderReasoning = new Map<string, { count: number; models: string[] }>();

  for (const provFile of fs.readdirSync(providersDir)) {
    if (!provFile.endsWith('.ts') || !activeProviderFiles.has(provFile)) continue;
    const provCode = fs.readFileSync(path.join(providersDir, provFile), 'utf-8');
    const idMatch = provCode.match(/\bid\s*=\s*'([^']+)'/);
    if (!idMatch) continue;
    const providerId = idMatch[1];

    // Extract all model IDs defined in this provider
    const modelMatches = [...provCode.matchAll(/id:\s*'([^']+)'/g)].map(x => x[1]);
    const matchedReasoning = modelMatches.filter(m => reasoningModelIds.has(m));
    if (matchedReasoning.length > 0) {
      actualProviderReasoning.set(providerId, {
        count: matchedReasoning.length,
        models: matchedReasoning,
      });
    }
  }

  // Parse documented counts in mcp-server/docs/skill/SKILL.md
  const skillMdDocPath = path.join(mcpDir, 'docs', 'skill', 'SKILL.md');
  const skillDocContent = fs.readFileSync(skillMdDocPath, 'utf-8');

  const reasoningSectionMatch = skillDocContent.match(/---\s*5\.\s*REASONING\s*\/\s*PLANNING\s*PROVIDERS\s*---[\s\S]*?```/);
  if (!reasoningSectionMatch) {
    console.error('✗ Could not find section "--- 5. REASONING / PLANNING PROVIDERS ---" in SKILL.md');
    process.exit(1);
  }

  const sectionText = reasoningSectionMatch[0];
  const docLines = [...sectionText.matchAll(/(?:>\s*)?([a-z0-9_-]+)\s+\(([0-9]+)\s+models?\)/g)];
  const documentedCounts = new Map<string, number>();

  for (const m of docLines) {
    documentedCounts.set(m[1], parseInt(m[2], 10));
  }

  let reasoningErrors = 0;

  // Validate actual counts from models.ts against SKILL.md
  for (const [providerId, data] of actualProviderReasoning.entries()) {
    const docCount = documentedCounts.get(providerId);
    if (docCount === undefined) {
      console.error(`✗ Provider "${providerId}" has ${data.count} reasoning models in src/config/models.ts but is missing from SKILL.md!`);
      console.error(`  ↳ Models: ${data.models.join(', ')}`);
      reasoningErrors++;
    } else if (docCount !== data.count) {
      console.error(`✗ Provider "${providerId}" reasoning count mismatch: SKILL.md has (${docCount} models), but src/config/models.ts defines ${data.count} models!`);
      console.error(`  ↳ Actual models: ${data.models.join(', ')}`);
      reasoningErrors++;
    } else {
      console.log(`✓ Provider [${providerId}] verified: ${data.count} reasoning models match SKILL.md.`);
    }
  }

  // Validate no phantom providers in SKILL.md
  for (const [docProviderId, docCount] of documentedCounts.entries()) {
    if (!actualProviderReasoning.has(docProviderId)) {
      console.error(`✗ Provider "${docProviderId}" listed in SKILL.md with (${docCount} models) but has 0 reasoning models in src/config/models.ts!`);
      reasoningErrors++;
    }
  }

  if (reasoningErrors > 0) {
    console.error(`\n✗ Reasoning model count verification failed with ${reasoningErrors} errors!`);
    console.error('  Update SKILL.md to reflect the ground truth defined in src/config/models.ts.');
    process.exit(1);
  }

  console.log(`✓ All ${actualProviderReasoning.size} reasoning/planning providers match SKILL.md specification 100%.`);

  // 6. Security Vulnerability Audit Check (Fail if moderate, high, or critical)
  console.log('\n6. Verifying package security vulnerabilities (npm audit)...');
  let currentBranch = '';
  try {
    currentBranch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: mcpDir, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  } catch (err: any) {
    console.warn(`[verify-precommit] Could not determine git branch (${err?.message || err}). Defaulting to protected branch assumptions.`);
    currentBranch = 'unknown';
  }

  // Fail-closed security check: treat unknown, detached HEAD, or blank branches as protected
  const isProtectedBranch = !currentBranch || currentBranch === 'unknown' || currentBranch === 'HEAD' || currentBranch === 'main' || currentBranch === 'master';
  if (process.env.SKIP_AUDIT?.trim() === '1') {
    if (isProtectedBranch) {
      console.error(`✗ Security Audit Policy Violation: SKIP_AUDIT=1 is strictly prohibited on default or indeterminate branch ('${currentBranch}').`);
      process.exit(1);
    }
    console.warn(`⚠ Notice: SKIP_AUDIT=1 set on feature branch '${currentBranch}'. Skipping live npm audit gate.`);
  } else {
    try {
      const auditOutput = execSync('npm audit --json', {
        cwd: mcpDir,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe']
      });
      const auditReport = JSON.parse(auditOutput);
      const vulns = auditReport.metadata?.vulnerabilities || {
        info: 0,
        low: 0,
        moderate: 0,
        high: 0,
        critical: 0,
        total: 0
      };

      const blockerCount = (vulns.moderate || 0) + (vulns.high || 0) + (vulns.critical || 0);
      console.log(`Vulnerability summary: info=${vulns.info || 0}, low=${vulns.low || 0}, moderate=${vulns.moderate || 0}, high=${vulns.high || 0}, critical=${vulns.critical || 0}`);

      if (blockerCount > 0) {
        console.error(`✗ Security Audit Failed: Found ${blockerCount} unacceptable vulnerabilities higher than low/info!`);
        console.error(`  ↳ Moderate: ${vulns.moderate || 0}, High: ${vulns.high || 0}, Critical: ${vulns.critical || 0}`);
        process.exit(1);
      } else {
        console.log('✓ Security Audit Passed: 0 vulnerabilities higher than low or info.');
      }
    } catch (err: any) {
      if (err.stdout) {
        try {
          const auditReport = JSON.parse(err.stdout);
          if (auditReport.metadata?.vulnerabilities) {
            const vulns = auditReport.metadata.vulnerabilities;
            const blockerCount = (vulns.moderate || 0) + (vulns.high || 0) + (vulns.critical || 0);
            console.log(`Vulnerability summary: info=${vulns.info || 0}, low=${vulns.low || 0}, moderate=${vulns.moderate || 0}, high=${vulns.high || 0}, critical=${vulns.critical || 0}`);

            if (blockerCount > 0) {
              console.error(`✗ Security Audit Failed: Found ${blockerCount} unacceptable vulnerabilities higher than low/info!`);
              console.error(`  ↳ Moderate: ${vulns.moderate || 0}, High: ${vulns.high || 0}, Critical: ${vulns.critical || 0}`);
              process.exit(1);
            } else {
              console.log('✓ Security Audit Passed: Found only allowed (low/info) vulnerabilities.');
            }
          } else if (auditReport.error || auditReport.message) {
            console.warn(`⚠ Notice: npm audit endpoint unreachable (${auditReport.message || auditReport.error?.summary || 'network offline'}). Skipping live audit gate.`);
          }
        } catch (parseErr) {
          console.warn(`⚠ Warning: Could not parse npm audit JSON output (${err.message})`);
        }
      } else {
        console.warn(`⚠ Notice: npm audit check skipped (network offline or endpoint unreachable).`);
      }
    }
  }

  // 6b. Reference docs must mention every key of the result and settings types they describe (ratchet: existing
  // gaps are in doc-gaps.baseline.json and can only shrink; UPDATE_DOC_BASELINE=1 regenerates it).
  {
    const checks = [
      { type: 'CodingAgentsResult', src: 'src/tools/coding-agents/types.ts', doc: 'docs/skill/references/coding_agents.md' },
      { type: 'CodingAgentsSettings', src: 'src/tools/coding-agents/settings.ts', doc: 'docs/skill/references/coding_agents.md' },
    ];
    const current: DocGaps = {};
    for (const c of checks) {
      current[c.type] = findUndocumentedKeys(fs.readFileSync(path.join(mcpDir, c.src), 'utf-8'), c.type, fs.readFileSync(path.join(mcpDir, c.doc), 'utf-8'));
    }
    const docBaselinePath = path.join(__dirname, 'doc-gaps.baseline.json');
    if (process.env.UPDATE_DOC_BASELINE === '1') {
      fs.writeFileSync(docBaselinePath, JSON.stringify(current, null, 2) + String.fromCharCode(10), 'utf-8');
      console.log(`✓ Wrote ${path.relative(mcpDir, docBaselinePath)}`);
    }
    const docBaseline: DocGaps = fs.existsSync(docBaselinePath) ? JSON.parse(fs.readFileSync(docBaselinePath, 'utf-8')) : {};
    const undocumented = findNewDocGaps(current, docBaseline);
    if (undocumented.length > 0) {
      for (const u of undocumented) console.error(`✗ Undocumented ${u}`);
      console.error('  Describe the new field in the reference doc named in verify-precommit.ts (docs/skill/references/), or run with UPDATE_DOC_BASELINE=1 to record it as a known gap.');
      process.exit(1);
    }
    for (const c of findClosedDocGaps(current, docBaseline)) console.warn(`ℹ Documented now, regenerate the baseline (UPDATE_DOC_BASELINE=1): ${c}`);
    console.log('✓ New result and settings fields are described in the coding_agents reference.');
  }

  // 7. Test hygiene: temp files a test creates must be removed again
  console.log('\n7. Verifying tests clean up the temp files they create...');
  const testFiles: { path: string; content: string }[] = [];
  const walkTests = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkTests(full);
      else if (entry.name.endsWith('.ts')) testFiles.push({ path: path.relative(mcpDir, full), content: fs.readFileSync(full, 'utf-8') });
    }
  };
  walkTests(path.join(mcpDir, 'tests'));
  const leaks = findTempHygieneProblems(testFiles);
  if (leaks.length > 0) {
    console.error('✗ Tests that leave temp files behind:');
    for (const l of leaks) console.error(`  - ${l.file}: ${l.problem}`);
    process.exit(1);
  }
  for (const w of findRetrylessRemovals(testFiles)) console.warn(`⚠ ${w.file}: ${w.problem}`);
  console.log('✓ Every test that writes to the temp directory removes it.');

  // 8. Skill bundle /api/tool curl payload check & package.json script target check
  console.log('\n8. Verifying skill bundle /api/tool payloads and package.json script targets...');
  const bundlesDir = path.join(mcpDir, 'docs', 'skill', 'bundles');
  const badCurlExamples: string[] = [];
  if (fs.existsSync(bundlesDir)) {
    for (const entry of fs.readdirSync(bundlesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(bundlesDir, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillFile)) continue;
      const content = fs.readFileSync(skillFile, 'utf-8');
      if (content.includes('/api/tool') && /"args"\s*:/.test(content)) {
        badCurlExamples.push(path.relative(mcpDir, skillFile));
      }
    }
  }
  if (badCurlExamples.length > 0) {
    console.error(`✗ Skill bundle /api/tool curl example uses "args" instead of "params": ${badCurlExamples.join(', ')}`);
    process.exit(1);
  }
  console.log('✓ All skill bundle /api/tool curl examples use "params" instead of "args".');

  const pkgPath = path.join(mcpDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { scripts?: Record<string, string> };
  const knownMissingScriptTargets = new Set([
    'smoke-test:searxng -> scripts/verification/searxng-smoke-test.ts',
    'samples -> benchmarks/generate-live-samples.ts',
    'smoke:media -> scripts/smoke/test_media_modalities_smoke.ts',
  ]);
  const missingScriptTargets: string[] = [];
  for (const [scriptName, cmd] of Object.entries(pkg.scripts || {})) {
    const match = cmd.match(/\b(?:tsx|node)\s+(?:--[^\s]+\s+)*([A-Za-z0-9_./-]+\.(?:ts|js|mjs|cjs))\b/);
    if (!match) continue;
    const target = match[1];
    if (target.startsWith('dist/')) continue; // build output may not exist pre-build
    if (!fs.existsSync(path.join(mcpDir, target))) {
      const entry = `${scriptName} -> ${target}`;
      if (knownMissingScriptTargets.has(entry)) {
        console.warn(`⚠ Known missing package.json script target: ${entry}`);
      } else {
        missingScriptTargets.push(entry);
      }
    }
  }
  if (missingScriptTargets.length > 0) {
    console.error(`✗ package.json script targets missing on disk: ${missingScriptTargets.join(', ')}`);
    process.exit(1);
  }
  console.log('✓ No new missing package.json script targets.');

  // 9. Verify tool and subtool/action schema coverage in skill bundles and master references/
  console.log('\n9. Verifying tool and subtool schemas in skill bundles and master skill references/...');
  const mcpIndexContent = fs.readFileSync(path.join(mcpDir, 'src', 'mcp', 'index.ts'), 'utf-8');
  const skillRefsDir = path.join(mcpDir, 'docs', 'skill', 'references');
  const skillSchemaWarnings: string[] = [];
  for (const tool of registeredTools) {
    const bundlePath = path.join(bundlesDir, tool, 'SKILL.md');
    const refPath = path.join(skillRefsDir, `${tool}.md`);
    if (!fs.existsSync(bundlePath)) {
      skillSchemaWarnings.push(`Missing bundle: docs/skill/bundles/${tool}/SKILL.md`);
    }
    if (!fs.existsSync(refPath)) {
      skillSchemaWarnings.push(`Missing reference: docs/skill/references/${tool}.md`);
    }
    const blockStart = mcpIndexContent.indexOf(`name: '${tool}'`);
    if (blockStart === -1) continue;
    const nextToolStart = mcpIndexContent.indexOf(`name: '`, blockStart + 10);
    const block = mcpIndexContent.slice(blockStart, nextToolStart === -1 ? mcpIndexContent.length : nextToolStart);
    const actionEnumMatch = block.match(/action\s*:\s*\{[^}]*enum\s*:\s*\[([^\]]+)\]/s);
    if (!actionEnumMatch) continue;
    const actions = [...actionEnumMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
    if (actions.length === 0) continue;

    if (fs.existsSync(bundlePath)) {
      const bundleText = fs.readFileSync(bundlePath, 'utf-8');
      const missingInBundle = actions.filter((a) => !bundleText.includes(a));
      if (missingInBundle.length > 0) {
        skillSchemaWarnings.push(`[${tool}] bundle missing actions: ${missingInBundle.join(', ')}`);
      }
    }
    if (fs.existsSync(refPath)) {
      const refText = fs.readFileSync(refPath, 'utf-8');
      const missingInRef = actions.filter((a) => !refText.includes(a));
      if (missingInRef.length > 0) {
        skillSchemaWarnings.push(`[${tool}] reference missing actions: ${missingInRef.join(', ')}`);
      }
    }
  }
  if (skillSchemaWarnings.length > 0) {
    for (const w of skillSchemaWarnings) {
      console.warn(`⚠ Skill schema gap: ${w}`);
    }
  } else {
    console.log('✓ All tool and subtool/action schemas covered in bundles and master references/.');
  }

  console.log('\n=== All Pre-Commit Checks Passed Successfully ===');
}

main().catch(err => {
  console.error('Pre-commit verification script error:', err);
  process.exit(1);
});
