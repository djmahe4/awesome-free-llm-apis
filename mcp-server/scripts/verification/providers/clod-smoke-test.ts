/**
 * Smoke test for CLōD (https://api.clod.io/v1).
 * Requires CLOD_API_KEY in mcp-server/.env (free tier, no credit card: https://app.clod.io).
 * Run: npx tsx --env-file=.env scripts/verification/providers/clod-smoke-test.ts
 */
const apiKey = process.env.CLOD_API_KEY;
if (!apiKey) {
  console.error('Missing CLOD_API_KEY in environment (.env). Get free key at https://app.clod.io');
  process.exit(1);
}

const models = [
  'clod/gemma-4-31b-it',
  'clod/qwen3p5-9b',
  'clod/trinity-mini',
];

async function main() {
  for (const model of models) {
    const start = Date.now();
    try {
      const res = await fetch('https://api.clod.io/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Say "OK"' }],
          max_tokens: 16,
        }),
      });
      const ms = Date.now() - start;
      if (!res.ok) {
        const err = await res.text();
        console.log(`FAIL clod ${model} ${ms}ms HTTP ${res.status}: ${err.slice(0, 140)}`);
        continue;
      }
      const data: any = await res.json();
      const text = (data?.choices?.[0]?.message?.content ?? '').trim().slice(0, 40);
      console.log(`OK   clod ${model} ${ms}ms ${text ? `"${text}"` : '(empty reply)'}`);
    } catch (e: any) {
      console.log(`FAIL clod ${model} ${Date.now() - start}ms ${e?.message || e}`);
    }
  }
}

main();
