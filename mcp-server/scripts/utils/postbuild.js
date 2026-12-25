/**
 * @file postbuild.js
 * @description Handles post-build cleanup, script synchronization, and directory preparation for the production distribution.
 * Usage: node scripts/utils/postbuild.js
 */
import fs, { mkdirSync, copyFileSync, existsSync, cpSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { torchInstallPlan, opencvInstallPlan } from './optional-deps.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '../..');

const copies = [
  { from: 'src/providers/gemini_client.py', to: 'dist/providers/gemini_client.py' },
  { from: 'scripts/utils/update_prompt_json.py', to: 'dist/scripts/update_prompt_json.py' },
  { from: 'scripts/utils/pdf_screenshot.py', to: 'dist/scripts/pdf_screenshot.py' },
  { from: 'scripts/model_inspector.py', to: 'dist/scripts/model_inspector.py' },
  { from: 'scripts/quant_engine.py', to: 'dist/scripts/quant_engine.py' },
  { from: 'scripts/moe_engine.py', to: 'dist/scripts/moe_engine.py' },
  { from: 'scripts/reasoning_engine.py', to: 'dist/scripts/reasoning_engine.py' },
  { from: 'scripts/yolo_nn_engine.py', to: 'dist/scripts/yolo_nn_engine.py' },
  { from: 'scripts/torch_nn_engine.py', to: 'dist/scripts/torch_nn_engine.py' },
  { from: 'scripts/weight_space_programmer.py', to: 'dist/scripts/weight_space_programmer.py' },
  { from: 'scripts/scene_augmentation.py', to: 'dist/scripts/scene_augmentation.py' },
  { from: 'scripts/vlm_reverse_generator.py', to: 'dist/scripts/vlm_reverse_generator.py' },
  { from: 'scripts/audio_separator.py', to: 'dist/scripts/audio_separator.py' },
  { from: 'scripts/depth_parallax_engine.py', to: 'dist/scripts/depth_parallax_engine.py' },
  { from: 'scripts/headless_media_compiler.py', to: 'dist/scripts/headless_media_compiler.py' },
  { from: 'scripts/sandboxes/python-sandbox-runner.py', to: 'dist/scripts/sandboxes/python-sandbox-runner.py' },
  { from: 'scripts/utils/generate_model_fixtures.py', to: 'dist/scripts/utils/generate_model_fixtures.py' },
];

console.log('Running post-build tasks...');

// Step 1: Ensure Python virtual environment and dependencies exist
try {
  console.log('Setting up Python virtual environment...');
  const venvDir = resolve(root, 'venv');
  const isWin = process.platform === 'win32';
  const pythonPath = isWin
    ? resolve(venvDir, 'Scripts', 'python.exe')
    : resolve(venvDir, 'bin', 'python');

  if (!existsSync(venvDir)) {
    console.log('Creating virtual environment...');
    const sysPython = isWin ? 'python' : 'python3';
    execSync(`"${sysPython}" -m venv "${venvDir}"`, { stdio: 'inherit' });
  }

  console.log('Installing/upgrading Python dependencies (pymupdf, google-genai, duckduckgo-mcp-server, kokoro-onnx, soundfile, llmfit, numpy, RestrictedPython)...');
  execSync(`"${pythonPath}" -m pip install pymupdf google-genai duckduckgo-mcp-server kokoro-onnx soundfile llmfit numpy RestrictedPython`, { stdio: 'inherit' });
  console.log('Python virtual environment setup complete.');
} catch (err) {
  console.error('Warning: Python virtual environment setup failed. Details:', err.message);
}

// Step 1b (optional): Optional heavy Python deps (PyTorch for .pt inspection, headless OpenCV for parallax/OCR).
const venvPython = process.platform === 'win32'
  ? resolve(root, 'venv', 'Scripts', 'python.exe')
  : resolve(root, 'venv', 'bin', 'python');

const optionalDeps = [
  {
    label: 'PyTorch',
    importName: 'torch',
    skipEnv: 'SKIP_TORCH',
    fallbackNote: '.pt checkpoints will not be readable',
    getPlan: (present) => torchInstallPlan({ env: process.env, platform: process.platform, torchPresent: present }),
  },
  {
    label: 'OpenCV',
    importName: 'cv2',
    skipEnv: 'SKIP_OPENCV',
    fallbackNote: 'depth parallax & OCR will use pure-NumPy fallbacks',
    getPlan: (present) => opencvInstallPlan({ env: process.env, opencvPresent: present }),
  },
];

for (const dep of optionalDeps) {
  try {
    let present = false;
    try { execSync(`"${venvPython}" -c "import ${dep.importName}"`, { stdio: 'ignore' }); present = true; } catch { /* not installed */ }
    const plan = dep.getPlan(present);
    if (plan.install) {
      console.log(`Installing optional ${dep.label} (${plan.reason}); set ${dep.skipEnv}=1 to skip...`);
      execSync(`"${venvPython}" -m pip ${plan.args.join(' ')}`, { stdio: 'inherit' });
    } else {
      console.log(`Skipping optional ${dep.label}: ${plan.reason}.`);
    }
  } catch (err) {
    console.warn(`Warning: optional ${dep.label} install failed; ${dep.fallbackNote}. Details:`, err.message);
  }
}

for (const { from, to } of copies) {
  const src = resolve(root, from);
  const dest = resolve(root, to);
  mkdirSync(dirname(dest), { recursive: true });
  if (fs.existsSync(src)) {
    copyFileSync(src, dest);
    console.log(`  copied ${from} → ${to}`);

  } else {
    console.warn(`Warning: source file missing, skipping copy: ${src}`);
  }

}

// Step 1.5: Pre-download embedding models
try {
    console.log('Pre-downloading embedding models...');
    const downloadScript = resolve(root, 'scripts/utils/download-models.js');
    execSync(`node "${downloadScript}"`, { stdio: 'inherit' });
} catch (err) {
    console.warn('Warning: Model download failed. Details:', err.message);
}

// Step 2: Run Python prompt extraction
try {
    console.log('Synchronizing system prompt via Python...');
    const pythonPath = process.platform === 'win32' ? 'python' : 'python3';
    const scriptPath = resolve(root, 'scripts/utils/update_prompt_json.py');

    // Resolve agent prompt path deterministically for monorepo and standalone layouts.
    const localPromptDir = resolve(root, 'external/agent-prompt');
    const repoPromptDir = resolve(root, '../external/agent-prompt');
    const candidates = [process.env.AGENT_PROMPT_PATH, localPromptDir, repoPromptDir]
      .filter(Boolean);

    const resolvedPromptDir = candidates.find((dir) => existsSync(resolve(dir, 'README.md')));
    if (resolvedPromptDir) {
      console.log(`Using AGENT_PROMPT_PATH=${resolvedPromptDir}`);
    } else {
      console.warn('Warning: Could not auto-resolve AGENT_PROMPT_PATH from expected locations.');
    }

    execSync(`${pythonPath} "${scriptPath}"`, {
      stdio: 'inherit',
      env: {
        ...process.env,
        ...(resolvedPromptDir ? { AGENT_PROMPT_PATH: resolvedPromptDir } : {}),
      },
    });
} catch (err) {
    console.error('Warning: Prompt synchronization failed. Details:', err.message);
}

// Step 3: Deploy SearXNG Docker container if docker --version is available
try {
  console.log('Checking Docker availability for SearXNG deployment...');
  const { ensureSearxngContainer } = await import('../../dist/search/searxng-deploy.js');
  ensureSearxngContainer();
} catch (err) {
  console.warn('Warning: SearXNG Docker deployment check skipped. Details:', err.message);
}

// Step 3b: Check optional local accelerators (Ollama Laya model & grep-ast)
try {
  const { checkOptionalLocalTools } = await import('../../dist/utils/env-health-check.js');
  checkOptionalLocalTools((msg) => console.warn(msg));
} catch (err) {
  console.warn('Warning: Optional local tool check skipped. Details:', err.message);
}

// Step 4: Ensure cyber tools index is synchronized
try {
  const cyberToolsPath = resolve(root, 'external/cyber-tools-index/tools_config.json');
  if (!existsSync(cyberToolsPath)) {
    console.log('Synchronizing cyber-tools-index from remote repository...');
    const { fetchCyberToolsIndex } = await import('../fetch-cyber-tools.js');
    await fetchCyberToolsIndex();
  }
} catch (err) {
  console.warn('Warning: Cyber tools index sync skipped. Details:', err.message);
}

// Step 5: Sync root skill + independent tool bundles into detected agent skill directories
try {
  const home = homedir();
  const repoRoot = resolve(root, '..');
  const candidateSkillRoots = [
    resolve(home, '.gemini', 'config', 'skills'),
    resolve(home, '.gemini', 'antigravity', 'skills'),
    resolve(home, '.config', 'opencode', 'skills'),
    resolve(home, '.claude', 'skills'),
    resolve(home, '.codex', 'skills'),
    resolve(repoRoot, '.agent', 'skills'),
    resolve(repoRoot, '.agents', 'skills'),
    resolve(repoRoot, '.claude', 'skills'),
    resolve(repoRoot, '.cursor', 'skills'),
  ].filter(dir => existsSync(dir));

  const skillSrc = resolve(root, 'docs', 'skill');
  const bundlesSrc = resolve(skillSrc, 'bundles');

  if (candidateSkillRoots.length > 0 && existsSync(skillSrc)) {
    const bundleDirs = existsSync(bundlesSrc)
      ? readdirSync(bundlesSrc, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)
      : [];

    for (const targetRoot of candidateSkillRoots) {
      const mainDest = resolve(targetRoot, 'free-llms');
      mkdirSync(mainDest, { recursive: true });
      if (existsSync(resolve(skillSrc, 'SKILL.md'))) {
        copyFileSync(resolve(skillSrc, 'SKILL.md'), resolve(mainDest, 'SKILL.md'));
      }
      if (existsSync(resolve(skillSrc, 'references'))) {
        cpSync(resolve(skillSrc, 'references'), resolve(mainDest, 'references'), { recursive: true, force: true });
      }

      // Each bundle is installed as an independent top-level skill alongside free-llms/
      for (const bundle of bundleDirs) {
        cpSync(resolve(bundlesSrc, bundle), resolve(targetRoot, bundle), { recursive: true, force: true });
      }
    }
    console.log(`Synced free-llms skill + ${bundleDirs.length} bundle(s) to ${candidateSkillRoots.length} detected agent skill dir(s).`);
  }
} catch (err) {
  console.warn('Warning: Agent skill sync skipped. Details:', err.message);
}
