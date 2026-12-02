---
name: browser_tool
description: Owns a real live chrome-devtools-mcp browser session per sessionId with navigate, snapshot, click, extract, deep_scrape, network inspection, and checkpoint actions.
---

# browser_tool — Live Browser Session

## When to Use

- Scraping or extracting structured data from live web pages.
- Automating multi-step flows (navigate, click, fill, wait) against a real browser.
- Inspecting network requests/responses or replaying private API endpoints.
- Screenshotting pages or elements; persisting pausable crawl checkpoints.

## Actions

`navigate` | `snapshot` | `click` | `scroll` | `wait` | `evaluate` | `network` | `api_replay` | `extract` | `deep_scrape` | `screenshot` | `checkpoint` | `session` | `site_memory` | `scrape` (legacy one-call macro).

## Parameters

- `action` (required): One of the actions above.
- `url` (required for `navigate`/`scrape`; optional elsewhere): Target website URL.
- `sessionId` (optional): Reuses a live pooled browser session + checkpoint across calls.
- `params` (optional): Action-specific object — see [browser_tool.md](../../references/browser_tool.md) for the per-action schema.
- `userInstructions` (optional): Prompt/instructions for extraction actions.
- `outputDir` (optional): Directory for exported datasets/checkpoints/network dumps.
- `strict` (optional, default `true`): Extraction failures return `data: null` + errors instead of a best-effort guess.

## How it Works

`BrowserSessionPool` spawns/reuses a real `chrome-devtools-mcp` child process per session. Discovers interactive nodes purely by ARIA role/text, captures network response bodies via an injected interceptor, ranks/replays private API endpoints, detects Cloudflare/CAPTCHA block pages, persists pausable checkpoints, and flattens structured datasets.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Per-action schemas & extraction examples | [references/browser_tool.md](../../references/browser_tool.md) |
| Architecture & routing context | [references/architecture.md](../../references/architecture.md) |

## Limitations

- Runs against a real browser session; blocked pages (Cloudflare/CAPTCHA) fail extraction rather than guessing when `strict: true`.
- `url` is required for `navigate`/`scrape` and optional elsewhere; session state dies with the pooled child process.
- Best-effort extraction is opt-in (`strict: false`); default is strict failure.

## Output format

1. Action-specific JSON (`snapshot`, `network`, `extract`, `screenshot` path, `checkpoint` state).
2. On strict failure: `{ data: null, errors: [...] }`.
