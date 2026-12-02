---
name: get_token_stats
description: Live token and request usage per LLM provider — quotas, rate limits, and remaining capacity for planning.
---

# get_token_stats — Provider Usage Stats

## When to Use

- Before a batch of requests: find which providers still have quota.
- After a batch: audit consumption and rate-limit headroom.
- When a provider returns rate-limit errors — switch to another model/provider.

## Parameters

None. Takes no inputs; returns stats for all loaded providers.

## How it Works

Reads live counters from the provider registry (reset on server restart). Same underlying data as `GET /api/token-stats`. `usage.tokens`/`requests` increment after each `use_free_llm` call.

## Key Facts

- Per-provider entry: `{ id, name, isAvailable, rateLimits: {rpm, rpd, tpm}, usage: {tokens, requests} }`.
- `isAvailable: false` means no API key / provider disabled — skip it when choosing a model.
- Empty array ⇒ no providers registered (check server configuration).
- Use before long planning or multi-turn sessions to verify quotas.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference | [references/get_token_stats.md](../../references/get_token_stats.md) |

## Limitations

- Counters are in-memory and reset on server restart.
- Shows registered-provider usage only; not a billing ledger.
- No historical time series — point-in-time snapshot.

## Output format

1. JSON array of provider stat objects (see Key Facts).
2. Empty array when no providers are registered.
