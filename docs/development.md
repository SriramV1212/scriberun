# Development

## Setup

Requirements: Docker with Compose, [uv](https://docs.astral.sh/uv/) and Node.js.

```bash
uv sync --all-extras             # Python environment
docker compose up -d db          # PostgreSQL, needed by the tests
cd frontend && npm ci            # frontend dependencies
```

## Checks

Run these before opening a pull request:

```bash
uv run ruff check . && uv run ruff format --check .
SCRIBERUN_REQUIRE_DB=1 uv run pytest
cd frontend && npm run typecheck && npm test && npm run build
```

The frontend tests include one that opens the built export viewer from a file in headless Chrome
with the network blocked. It needs Chrome or Chromium (set `CHROME_PATH`, or have Google Chrome, a
Chromium or a Playwright browser installed) and is skipped without one. Set
`SCRIBERUN_REQUIRE_BROWSER=1` to make a missing browser a failure, as in CI.

## Running the frontend

`cd frontend && npm run dev` starts a development server with hot reload. It forwards `/api`
requests to the API at `127.0.0.1:8000`, so keep `docker compose up -d` running alongside it.

`npm run build` makes two files in `frontend/dist`: the dashboard, and `viewer.html`, the same
application as one HTML file with its code and styles inlined. The Export dialog fetches
`viewer.html`, puts the run into its data element and downloads the result. At startup the
application reads that element: when it holds a run it answers from it (`RunSource` in
`src/source.ts`) and makes no request, otherwise it uses the local API as usual.

After frontend changes, rebuild the image to see them at <http://localhost:8000>:

```bash
docker compose build api && docker compose up -d
```

## Checking that Claude Code receives the reporting guidance

Claude Code cuts MCP server instructions at 4,096 characters without a warning (see
[the report format](report-format.md#what-claude-is-told)). After changing `INSTRUCTIONS` or a field
description, start a fresh Claude Code session in a monitored repository, send any prompt (the
guidance is delivered at the start of the session, so the session must have begun after the
change), then run this in the ScribeRun checkout, giving the monitored repository (or a transcript
file):

```bash
uv run python scripts/check_instruction_delivery.py ~/path/to/monitored-repository
```

It reads the newest transcript Claude Code saved for that repository, makes no model call, and reports whether the instructions arrived complete and every `record_run`
field description arrived. It exits 0 only when both did. The transcript format belongs to Claude
Code, so the script says so when it cannot find the guidance instead of guessing.

## Token usage metrics

Contributors can measure how many tokens a Claude Code run used, including what the `record_run`
report costs. This is for working on ScribeRun itself and is **off by default**. While it is off,
no transcript is opened, nothing extra is stored and the dashboard shows no metrics.

To turn it on:

```bash
echo "SCRIBERUN_DEV_METRICS=1" >> .env
docker compose up -d            # restart the API with the setting
```

At the end of each kept run, the hook then reads only what Claude Code added to its local
transcript during that prompt and sends **numbers only**: input, output, cache-creation and
cache-read tokens, model turns, the size of the `record_run` call, and the size of the answers
`get_run_changes` returned. No conversation content is
stored or logged, no extra model calls are made and no costs are calculated. Each run page then
shows a "Token usage (development only)" section.

How to read the numbers:

- Token totals are exact counts from the transcript, with repeated usage records counted once.
- The `record_run` figure is an **estimate** based on the size of the call. The full output of the
  message that made the call is shown next to it as an upper bound.
- The `get_run_changes` figure is an **estimate** of the input tokens its answers added. Each answer
  stays in the context, so later turns re-read it from the prompt cache.
- A measurement marked "Partial" says why, for example because subagents were used. Usage by
  subagents and other models is not in the main transcript.
- If collection fails, the run is still monitored and shows "Not recorded".

To inspect any transcript from the command line:

```bash
uv run python -m scriberun.monitor.usage ~/.claude/projects/<project>/<session>.jsonl
```
