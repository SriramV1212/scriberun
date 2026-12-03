# ScribeRun

Understand what your coding agent built, how it works, and why.

> **Status: early development.** ScribeRun observes Claude Code coding runs through hooks (live
> activity, files changed, per-run diffs), stores the agent's own explanation of the task when it
> reports one, and presents both in a review workspace. It does not verify the agent's claims.

## How it works

```
Claude Code ──hooks──> python -m scriberun.hook ──┐  baseline + diffs computed on your machine
      │                                           │  HTTP, loopback only
      └──stdio──> scriberun.adapter (record_run) ─┤
                                                  ▼
                              FastAPI  ──>  PostgreSQL
                                 │
                                 └── serves the React dashboard at http://localhost:8000
```

- **Observed:** hooks record a baseline of the repository when you submit a prompt, then the tool
  activity and the files that differ from that baseline. This is independent of the agent.
- **Reported:** at the end of a task Claude Code can call the `record_run` MCP tool with its own
  explanation. ScribeRun stores it as a claim; it does not verify it.
- The hook process runs on your machine (only it can read your repository). The API and PostgreSQL
  run in Docker Compose and never read your filesystem.
- Everything binds to `127.0.0.1`. No telemetry, no cloud, no extra LLM or API key.

## Quickstart

Requirements: Docker (with Compose), [uv](https://docs.astral.sh/uv/), Claude Code.

```bash
docker compose up -d --build     # dashboard + API on http://localhost:8000, Postgres on 127.0.0.1:5433
uv sync --all-extras             # local environment for the MCP adapter and tests
```

Enable monitoring in a git repository you want to watch (use a throwaway repo while this is
under development). From the ScribeRun checkout:

```bash
uv run scriberun init --repo /path/to/your/repo
```

This merges ScribeRun's hooks into `/path/to/your/repo/.claude/settings.local.json` (the personal,
per-developer settings file) and prints the next steps. It changes nothing else in the repository.
That file contains a machine-specific path: do not commit it. Remove everything with
`uv run scriberun uninit --repo /path/to/your/repo`.

To also receive Claude's own explanation of each task, register the MCP tool once per repository
(run inside it; `init` prints the exact command):

```bash
claude mcp add --scope local scriberun -- /absolute/path/to/scriberun/.venv/bin/python -m scriberun.adapter
```

Restart Claude Code in that repository and use it normally. Open <http://localhost:8000>: a run
appears as soon as ScribeRun observes a file change (or receives a report), and updates while
Claude works. Claude is told each prompt's run id through the hook, so its report lands on the
same run.

To stop: `docker compose down` (add `-v` to also delete stored reports).

## Reviewing a run

A run has two views, listed in the sidebar: **Overview** (`1`) and **Changes** (`2`). Every view
and selection has its own link, and the bottom of the sidebar holds the keyboard shortcuts and a
light/dark theme switch (the choice is remembered in this browser only).

- **Overview:** one reading column. Under a single status line (status, repository, files changed,
  time) come the agent's summary, what to review first (ranked by consequence, each saying why it
  matters, what to check and where), numbered next steps, tests, and concerns and limitations.
  Lines ScribeRun recorded itself are marked *Observed*; the rest is the agent's report. Decisions,
  the prompt, the activity log, run details and the raw report are collapsed under Details.
- **Changes:** the file list moves into the sidebar. The files the agent asked to review first
  lead it, numbered as on the overview, and the view opens on the first of them (`r` moves to
  the next); the rest are grouped the way the agent grouped them or shown as folders. A file
  reads top to bottom under a header that stays in view: what to check, what the file is for
  and why it changed, one line per logic change (opened to show before, now, why and what to
  watch for), then the diff at full width, side by side (`s` switches to inline). Sections that
  only add or only remove lines, and new or removed files, are always inline; a removed file's
  lines stay hidden until asked for. "Show in the diff", or `n`, highlights the lines a change is
  about, and a numbered marker in the diff leads back to it. Related files say whether they
  changed in this run, unchanged files the agent read are listed as read but not changed, and a
  before/after comparison or interaction diagram appears only when the agent reported one that
  spans files.

Explanations are linked to code only through text that is really in the captured diff: a snippet
the agent copied from a changed line, or a function name. A snippet that appears in more than one
place is not highlighted at all, and nothing ever uses a line number from the report.

What ScribeRun recorded through its hooks (diffs, tool calls, test commands and their exit codes)
is marked **Observed**; everything else is the agent's report, and a file's explanation is
headed as the agent's. The two are never merged: ScribeRun does not re-run checks or compare the
report with the code. Only observed results get a success or failure colour; the agent's own
"completed" or "passed" is shown in plain text, and its labels (such as "cosmetic") never hide
or dim a file. A run without a report still shows everything that was observed.

### What the agent can report

`record_run` takes a bounded, validated report. Its instructions ask Claude to spend words by
significance (logic, data, security, contracts, concurrency, caching, failures), not by lines
changed, and to keep cosmetic changes to a line. Besides the summary, behavior changes, components
(`nodes`), decisions, checks and limitations, schema version 2 adds optional fields:

| Field | Purpose |
| --- | --- |
| `file_notes` | Per changed file: responsibility, why it changed, significance, a functional group |
| `file_notes[].logic_changes` | Each meaningful logic change: before, now, why, consequences, names and snippets to find it |
| `file_notes[].related` | Other files it works with, and how |
| `directory_notes` | What a folder is for and how it contributes |
| `context_files` | Unchanged files the agent read that explain the change |
| `review_guide.items` | Review priorities: a descriptive title, why, what to check, where, and a high flag |
| `review_guide.next_actions` | What is left for the developer to do |
| `behavior_changes[].paths` | The files a cross-file before/after comparison involves |
| `behavior_changes[].interactions` | Calls between components, in order, each marked before, after or both |
| `verification[].evidence` | What the agent saw when it ran a check |
| `invariants` | Rules the change relies on or must keep true |

All of them are optional, references between them are validated, and older reports keep working:
their review guide (`start_here`) and components still show, and a comparison that names no file
appears on the overview. Restart Claude Code after upgrading so the tool offers the new fields.

## Development

```bash
docker compose up -d db          # PostgreSQL for tests
uv run ruff check . && uv run ruff format --check .
SCRIBERUN_REQUIRE_DB=1 uv run pytest
cd frontend && npm ci && npm run typecheck && npm test && npm run build
```

Frontend dev server: `cd frontend && npm run dev` (proxies `/api` to `127.0.0.1:8000`).

### Token usage metrics (development only)

Contributors can measure how many tokens a Claude Code run used, including what the `record_run`
report costs. This is **off by default**: with it off no transcript is ever opened, nothing extra
is stored and the dashboard shows no metrics.

```bash
echo "SCRIBERUN_DEV_METRICS=1" >> .env     # read by docker compose
docker compose up -d                        # restart the API with it enabled
```

When the API runs with the flag set, it asks the hook for usage at the end of each kept run. The
hook then reads only what Claude Code appended to its local transcript during that prompt and
sends **numbers only** (input, output, cache-creation and cache-read tokens, model turns, and the
size of the `record_run` call). No conversation content is stored or logged, no extra model calls
are made, and no dollar costs are calculated. Each run page then gets a "Token usage
(development)" section.

How to read it:

- Token totals are exact counts from the transcript, with repeated usage records deduplicated.
- The `record_run` figure is an **estimate** from the size of the call's arguments; the exact
  output of the message that made the call is shown beside it as an upper bound.
- A measurement marked "Partial" lists why (for example subagents were used, or a read limit was
  reached). Subagent and side-call usage (such as other models) is never in the main transcript.
- If collection fails the run is monitored exactly as before and shows "Not recorded".

To inspect any transcript by prompt from the command line:

```bash
uv run python -m scriberun.monitor.usage ~/.claude/projects/<project>/<session>.jsonl
```

## What is observed, and what is not

- **Runs:** one prompt is one potential run. A run appears in the history once a file change is
  observed or a report arrives. A prompt that changes nothing and gets no report is deleted when
  Claude stops; its prompt and activity are not kept.
- **Changes:** files that differ from the repository as it was when the prompt was submitted. Your
  own uncommitted edits made before the prompt are part of the baseline and are never attributed to
  the run (a plain `git diff HEAD` would get this wrong). Added, modified and deleted files get a
  unified text diff.
- **Activity:** a one-line summary per tool call (repo-relative path, or the first line of a command
  with obvious secrets masked) and the outcome (e.g. exit code). File contents and command output
  are never stored.
- **States:** `Running`, `Stopped` (Claude stopped responding; this does not mean the work is
  correct), `Interrupted`, `Errored`, and `No recent activity` after 30 minutes without events.
  Claude Code does not fire its stop hook when you press Esc, so an interrupted run is closed by
  your next prompt or when the session ends.
- **Not verified:** ScribeRun does not run tests or check behavior. Command exit codes show that a
  command ran, not that the code is correct.

### Limitations

- Only files git considers tracked or untracked-and-not-ignored are tracked. Edits to ignored files
  (build output, `node_modules`) are not seen. Symlinks are skipped.
- Binary, very large (over 1 MiB) and likely-sensitive files (`.env`, keys, `*.pem`, ...) are
  recorded as changed by path only, with no content or diff. Baseline and diff sizes are capped;
  when a cap is hit the run is marked as partial.
- Changes are detected by size and modification time, then content hash. A same-size edit that
  keeps the same timestamp is not detected.
- If you or another process edit files during a run, those changes appear in the run's diff.
  ScribeRun does not attribute authorship. Two Claude sessions in one repository see each other's
  edits.
- If the API is down while Claude works, activity entries from that period are lost; the next
  event restores the run and sends the complete list of changed files.
- Secret masking in commands is best-effort pattern matching.
- Test commands are recognised from the first line of a shell command only, so a test run that
  starts on a later line is listed as ordinary activity.
- Before/after steps are matched by their wording. A step the agent reworded shows as changed even
  if it means the same, and the steps are a description, not a recorded execution trace.
- File explanations, relations and interactions are the agent's description of the code. ScribeRun
  checks only that they are well formed and refer to things the report defines, not that they are
  true.
- An explanation is linked to the diff only when its snippet or name matches exactly one place. A
  snippet the agent paraphrased is not found; the explanation and the diff are both still shown.
- Diffs keep 3 lines of context, so the side-by-side view shows the changed sections, not whole
  files. Context files are described, never shown: ScribeRun keeps no copy of unchanged files.
- Hooks run synchronously and add a small delay (a process start plus a file scan) to each tool
  call. Large repositories take longer at prompt time while the baseline is taken.

## Privacy and security notes

- Prompts, diffs and reports contain text derived from your code. They are stored only in your
  local PostgreSQL volume. Baseline copies of text files are kept under `~/.scriberun`
  (override with `SCRIBERUN_HOME`, mode `0700`) only while a run is active, then deleted; stale
  ones are pruned after `SCRIBERUN_RETENTION_DAYS` (default 7).
- Hooks never block or fail Claude Code: every error path exits successfully and prints nothing.
  The hook refuses any non-loopback `SCRIBERUN_API_URL`.
- The API accepts only loopback `Host` headers, requires JSON bodies, and limits request size
  (larger for the hook endpoints, which carry diffs). It has no authentication: any local process
  can post to it.
- The adapter refuses to send reports to any non-loopback URL.
- The database password in `docker-compose.yml` is a local-only default; the port is published on
  loopback only. Override values via `.env` (see `.env.example`).

## License

See [LICENSE](LICENSE).
