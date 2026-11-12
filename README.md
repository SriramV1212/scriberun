# ScribeRun

Understand what your coding agent built, how it works, and why.

> **Status: early development (Phase 1 vertical slice).** Today ScribeRun records a structured,
> agent-written report of a Claude Code task and shows it in a local dashboard. Live monitoring,
> per-run diffs and richer visualizations are not implemented yet.

## How it works

```
Claude Code ──stdio──> scriberun.adapter (MCP tool: record_run)
                              │ HTTP, loopback only
                              ▼
                    FastAPI  ──>  PostgreSQL (JSONB reports)
                       │
                       └── serves the React dashboard at http://localhost:8000
```

- Claude Code launches the MCP adapter; the API and PostgreSQL run in Docker Compose.
- Everything binds to `127.0.0.1`. No telemetry, no cloud, no extra LLM or API key.
- Reports are the agent's own explanation. ScribeRun stores them as claims; it does not verify them.

## Quickstart

Requirements: Docker (with Compose), [uv](https://docs.astral.sh/uv/), Claude Code.

```bash
docker compose up -d --build     # dashboard + API on http://localhost:8000, Postgres on 127.0.0.1:5433
uv sync --all-extras             # local environment for the MCP adapter and tests
```

Register the adapter in a repository you want to monitor (a project-scoped `.mcp.json`; use a
throwaway repo while this is under development):

```json
{
  "mcpServers": {
    "scriberun": {
      "command": "/absolute/path/to/scriberun/.venv/bin/python",
      "args": ["-m", "scriberun.adapter"]
    }
  }
}
```

Then ask Claude Code to call the `record_run` tool with a run id (a UUID) when it finishes a task.
Open <http://localhost:8000> to see the report.

To stop: `docker compose down` (add `-v` to also delete stored reports).

## Development

```bash
docker compose up -d db          # PostgreSQL for tests
uv run ruff check . && uv run ruff format --check .
SCRIBERUN_REQUIRE_DB=1 uv run pytest
cd frontend && npm ci && npm run typecheck && npm test && npm run build
```

Frontend dev server: `cd frontend && npm run dev` (proxies `/api` to `127.0.0.1:8000`).

## Privacy and security notes

- Reports contain text derived from your prompts and code. They are stored only in your local
  PostgreSQL volume.
- The API accepts only loopback `Host` headers, requires JSON bodies, and limits request size.
- The adapter refuses to send reports to any non-loopback URL.
- The database password in `docker-compose.yml` is a local-only default; the port is published on
  loopback only. Override values via `.env` (see `.env.example`).

## License

See [LICENSE](LICENSE).
