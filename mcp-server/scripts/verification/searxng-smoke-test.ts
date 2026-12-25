import { ensureSearxngRunningAsync, isSearxngHealthy } from '../../src/search/searxng-deploy.js';
import { SearxngSearchProvider } from '../../src/search/providers/searxng.js';

async function main() {
  const baseUrl = process.env.SEARXNG_BASE_URL || process.env.SEARXNG_URL || 'http://localhost:8080';
  console.log(`[searxng-smoke-test] Checking health at ${baseUrl}...`);
  const healthyBefore = await isSearxngHealthy(baseUrl);
  console.log(`[searxng-smoke-test] Healthy before autostart: ${healthyBefore}`);

  const ready = await ensureSearxngRunningAsync(baseUrl);
  if (!ready) {
    console.error('[searxng-smoke-test] SearXNG is not ready.');
    process.exit(1);
  }

  const provider = new SearxngSearchProvider();
  const results = await provider.search('typescript', 3);
  if (results.length === 0) {
    console.error('[searxng-smoke-test] No results returned.');
    process.exit(1);
  }
  console.log(`[searxng-smoke-test] Returned ${results.length} results.`);
  for (const r of results) {
    console.log(`- ${r.title}: ${r.url}`);
  }
}

main().catch((err) => {
  console.error('[searxng-smoke-test] Failed:', err?.message || err);
  process.exit(1);
});
