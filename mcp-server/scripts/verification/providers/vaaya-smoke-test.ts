/**
 * Smoke test for Vaaya (https://vaaya.ai/api/llm/v1).
 * Requires VAAYA_API_KEY in mcp-server/.env (free tier, no credit card; GitHub >= 90d old: https://vaaya.ai/free-llm-api/key).
 * Run: npx tsx --env-file=.env scripts/verification/providers/vaaya-smoke-test.ts
 */
const apiKey = process.env.VAAYA_API_KEY;
if (!apiKey) {
  console.error('Missing VAAYA_API_KEY in environment (.env). Get free key at https://vaaya.ai/free-llm-api/key');
  process.exit(1);
}

const chatModels = [
  'openai/gpt-oss-120b:free',
  'deepseek/deepseek-v4-flash:free',
  'google/gemma-4-26b-a4b-it:free',
  'openai/gpt-oss-20b:free',
];

async function main() {
  for (const model of chatModels) {
    const start = Date.now();
    try {
      const res = await fetch('https://vaaya.ai/api/llm/v1/chat/completions', {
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
        console.log(`FAIL vaaya ${model} ${ms}ms HTTP ${res.status}: ${err.slice(0, 140)}`);
        continue;
      }
      const data: any = await res.json();
      const text = (data?.choices?.[0]?.message?.content ?? '').trim().slice(0, 40);
      console.log(`OK   vaaya ${model} ${ms}ms ${text ? `"${text}"` : '(empty reply)'}`);
    } catch (e: any) {
      console.log(`FAIL vaaya ${model} ${Date.now() - start}ms ${e?.message || e}`);
    }
  }
}

main();
