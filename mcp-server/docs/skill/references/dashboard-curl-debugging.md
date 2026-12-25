# Dashboard HTTP & Curl Debugging

Use this reference when inspecting the live `free-llm-apis` dashboard server over HTTP instead of stdio MCP.

## 1. Resolve `PORT` from `.env`

The dashboard server reads `PORT` from `mcp-server/.env` (default `3000` if unset). Read it dynamically so curl commands work on custom ports.

**Bash / zsh:**

```bash
PORT=$(grep -E '^PORT=' mcp-server/.env 2>/dev/null | cut -d= -f2 | tr -d '[:space:]')
PORT=${PORT:-3000}
echo "Using dashboard at http://localhost:$PORT"
```

**PowerShell:**

```powershell
$portLine = Select-String -Path 'mcp-server\.env' -Pattern '^PORT=' -ErrorAction SilentlyContinue | Select-Object -First 1
$PORT = if ($portLine) { ($portLine.Line -split '=', 2)[1].Trim() } else { '3000' }
Write-Host "Using dashboard at http://localhost:$PORT"
```

## 2. Invoking Tools via `POST /api/tool`

`POST /api/tool` expects `{"tool": "<name>", "params": { ... }}`. Do **not** use `"name"` / `"args"` — the handler reads `tool` and `params`.

**Bash:**

```bash
curl -s -X POST "http://localhost:$PORT/api/tool" \
  -H "Content-Type: application/json" \
  -d '{"tool":"manage_memory","params":{"action":"audit_documentation","workspace_root":"/abs/path","filePaths":["docs/skill/SKILL.md"]}}'
```

**PowerShell:**

```powershell
$body = @{
  tool   = 'manage_memory'
  params = @{
    action         = 'audit_documentation'
    workspace_root = '/abs/path'
    filePaths      = @('docs/skill/SKILL.md')
  }
} | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "http://localhost:$PORT/api/tool" -ContentType 'application/json' -Body $body
```

## 3. Diagnostic & Read-Only Routes

| Method & Route | Purpose |
| --- | --- |
| `GET /api/token-stats` | Token and request usage across providers |
| `GET /api/provider-stats` | Provider health, latency, and circuit-breaker stats |
| `GET /api/search-provider-stats` | Search provider quota and cooldown status |
| `GET /api/search-logs` | Recent search routing logs |
| `POST /api/validate-provider` | Live connectivity/credential check for a provider |
| `GET /api/harness/runs` | List `agent_harness` runs (use this instead of `POST /api/tool`) |
| `GET /api/steering_eval` | Keyword steering evaluation report |
| `GET /api/tool-docs/:name` | Rendered documentation for a registered MCP tool |
| `GET /api/wiki/*` | Workspace wiki endpoints (note: write/protected operations require a valid PQC lease header/token when enabled) |

### Examples (Bash)

```bash
curl -s "http://localhost:$PORT/api/token-stats"
curl -s "http://localhost:$PORT/api/provider-stats"
curl -s "http://localhost:$PORT/api/search-provider-stats"
curl -s "http://localhost:$PORT/api/search-logs"
curl -s "http://localhost:$PORT/api/harness/runs"
curl -s "http://localhost:$PORT/api/steering_eval"
curl -s "http://localhost:$PORT/api/tool-docs/manage_memory"
```

### PQC Lease Note (`/api/wiki/*`)

When PQC lease enforcement is active on the server, `/api/wiki/*` mutations require an active post-quantum lease obtained from the dashboard session before posting updates. Unauthenticated direct `curl` writes will be rejected.
