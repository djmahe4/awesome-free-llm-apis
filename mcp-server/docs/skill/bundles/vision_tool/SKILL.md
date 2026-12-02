---
name: vision_tool
description: Analyze local images or selected PDF pages with a vision-capable model — one-pass or multi-pass analysis with task polling.
---

# vision_tool — Vision Analysis

## When to Use

- Understand architecture diagrams, wireframes, flowcharts, or screenshots.
- Extract structured observations from a single PDF page.
- Feed visual context into docs/ADR work (`wiki_write`) or DAG notes (`node_add`).

## Parameters

- `action` (required): `"run"` | `"status"` | `"continue"` | `"abort"`.
- `image_path` (required for `run`): `file:///` URI to an image or PDF; append `:<page>` to select a PDF page.
- `prompt` (optional): Analysis instructions.
- `model` (optional): Vision model id.
- `taskId` (required for `status`/`continue`/`abort`): Returned by a timed-out `run`.
- `sessionId` (optional): Alias for `taskId`.
- `workspace_root` (optional): Absolute workspace path for scoped follow-up writes.

## How it Works

- One-pass analysis finishes within ~25s and returns the final result directly.
- Multi-pass / PDF rendering runs as a background task: returns `taskId`; poll with `action: "status"`, retry with `"continue"`, cancel with `"abort"`.
- Shared 60-second task deadline covers PDF rendering and provider fallback.
- Responses include validation errors plus PDF extraction / visual-page metadata when relevant.

## Reference

| Task / Capability | Reference Path |
|---|---|
| Full action reference | [references/vision_tool.md](../../references/vision_tool.md) |

## Limitations

- Point-in-time analysis; no persistent visual memory across tasks.
- PDF page rendering and provider fallback share a single 60s deadline — long pages may time out (poll/retry).
- `file://` URIs only; remote URLs are not fetched.

## Output format

1. `run` (one-pass) → final analysis text + PDF/visual metadata when applicable.
2. `run` (background) → `{ taskId }`; `status` → progress/result; `continue` retries; `abort` cancels.
