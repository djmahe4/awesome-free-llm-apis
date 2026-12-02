---
name: validate_provider
description: Health-check a specific LLM provider — reachability, credential validity, and latency before committing to it.
---

# validate_provider — Provider Health Check

## When to Use

- During environment setup or onboarding a new provider.
- When `use_free_llm` returns auth errors — confirm the key is valid.
- Before automated workflows that depend on one provider.

## Parameters

- `providerId` (required): e.g. `"groq"`, `"gemini"`, `"openrouter"`, `"cohere"`. Unknown IDs throw with the list of known providers.

## How it Works

Sends a minimal live test request to the provider and reports status + latency. Validates both connectivity and credential acceptance.

## Key Facts

- Returns `{ providerId, status, latencyMs, credentialsValid, message }`.
- `status`: `"healthy"` | `"degraded"` | `"unavailable"`.
- `degraded` = key valid but provider errors (rate limit, model unavailable).
- `unavailable` = API key missing or network unreachable.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference | [references/validate_provider.md](../../references/validate_provider.md) |

## Limitations

- Point-in-time check; does not guarantee sustained availability.
- Uses a minimal test call — does not measure real task quality.
- Unknown `providerId` fails with an error listing valid IDs.

## Output format

1. JSON object: `{ providerId, status, latencyMs, credentialsValid, message }`.
2. Error (thrown) for unknown `providerId`, listing known provider IDs.
