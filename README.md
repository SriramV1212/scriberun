# ScribeRun

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-blue.svg)
![Status: in development](https://img.shields.io/badge/status-in%20development-orange.svg)

Understand what your coding agent built, how it works, and why.

ScribeRun is a local companion for [Claude Code](https://code.claude.com/docs/en/overview). While
Claude works, ScribeRun records the files it changes and the actions it takes. When the task is
done, it shows the exact diff next to the agent's own explanation, so you can review the work
without guessing or asking the agent again.

ScribeRun is in development, so expect changes.

## Features

- **Live activity:** follow each action and changed file while Claude is still working.
- **Accurate diffs per task:** changes are measured from the moment you send the prompt, so your
  own earlier uncommitted edits are never mixed in.
- **The agent's explanation:** what each file is for, what logic changed and why, and what to
  review first.
- **Evidence kept apart from claims:** what ScribeRun recorded and what the agent says are always
  labelled separately. The agent's claims are never presented as verified.
- **Local and private:** everything runs on your machine and only listens on `127.0.0.1`. No
  cloud, no telemetry, no extra API key.

## How it works

```text
Claude Code ──hooks───────> ScribeRun hook ─────┐   records activity and diffs on your machine
     │                                          │
     └──record_run (MCP)──> ScribeRun adapter ──┤   sends the agent's explanation
                                                ▼
                                  API + PostgreSQL (Docker)
                                                │
                                                └──> dashboard at http://localhost:8000
```

1. When you send a prompt, a hook notes the state of your repository. As Claude works, hooks
   record each action and every file that differs from that starting point.
2. At the end of the task, Claude can call the `record_run` tool with a structured explanation.
   ScribeRun stores it as the agent's claim and does not check it. If Claude needs to, it can
   first read the recorded changes with the read-only `get_run_changes` tool.
3. The dashboard shows both for each prompt.

Only the hook reads your repository. The API and the database run in Docker and never access your
files.

## Requirements

- [Docker](https://docs.docker.com/get-docker/) with Compose
- [uv](https://docs.astral.sh/uv/)
- [Claude Code](https://code.claude.com/docs/en/overview)

## Quick start

1. Start ScribeRun from a clone of this repository:

   ```bash
   docker compose up -d --build   # dashboard and API on http://localhost:8000
   uv sync --all-extras           # environment for the hook and the MCP tool
   ```

2. Enable it in the repository you want to watch. Since ScribeRun is still in development, try it
   on a throwaway repository first.

   ```bash
   uv run scriberun init --repo /path/to/your/repo
   ```

   This adds ScribeRun's hooks to `.claude/settings.local.json`, your personal Claude Code
   settings file, and changes nothing else. The file contains a path specific to your machine, so
   do not commit it.

3. Optionally, let Claude send its explanation. Inside the watched repository, run the command
   that `init` printed. It looks like this:

   ```bash
   claude mcp add --scope local scriberun -- /absolute/path/to/scriberun/.venv/bin/python -m scriberun.adapter
   ```

4. Restart Claude Code in that repository, use it as usual and open <http://localhost:8000>. A
   run appears as soon as a file changes, and it updates live while Claude works.

To remove ScribeRun from a repository, run `uv run scriberun uninit --repo /path/to/your/repo`.
To stop it, run `docker compose down`, adding `-v` to also delete the stored runs.

## Reviewing a run

Each prompt that changes code becomes a run. A run has three views:

- **Overview:** the agent's summary and how many changed files it explains, the affected
  operations, the system impact (each linked to its operation, component or file), what to review
  first, next steps, test results and concerns.
- **Review:** one affected operation at a time: what changed and why, then the flow between
  components as a diagram, with each step numbered on its arrow. New steps, steps that only
  happened before and failure paths are marked, and Before or After shows only that side.
  Choosing a component shows its responsibility, its logic changes (each opening in Files at its
  lines in the diff) and its files; choosing a step shows the data passed and when it happens.
  The diagram is the agent's reading of the source code, not a recorded trace. A simple change gets
  a short before and after comparison instead of a diagram.
- **Files:** every changed file in a folder tree. Each file shows what it is responsible for, what
  changed and why, then each logic change with how it worked before and after, and the files it
  works with. "Show in diff" opens the lines a logic change describes when its
  code can be found in the diff.

Content recorded by ScribeRun is marked "Observed", and everything else comes from the agent's
report. Only recorded results are shown in success or failure colours. A run without a report
still shows everything that was recorded, marked "Analysis unavailable".

| Key | Action |
| --- | --- |
| `1` / `2` / `3` | Overview / Review / Files |
| `j` / `k` | Next / previous file or operation |
| `r` | Next file to review first |
| `n` | Next explained change in the diff |
| `s` | Side-by-side or inline diff |
| `/` | Filter files |
| `Esc` | Clear the selection in a flow |
| `?` | All shortcuts |

The agent's report is described in [docs/report-format.md](docs/report-format.md).

## What ScribeRun records

| | Recorded | Not recorded |
| --- | --- | --- |
| Runs | One run per prompt that changes code or receives a report | Prompts that change nothing, which are deleted when Claude stops |
| Changes | A text diff of every added, modified or deleted file | The contents of binary, very large (over 1 MiB) or likely secret files, which are listed by path only |
| Activity | A one-line summary and the result of each action | File contents and command output |
| Checks | Which test commands ran and their exit codes | Whether the code is correct, since ScribeRun runs nothing itself |

A stopped run means Claude stopped responding, not that the work is correct.

## Limitations

- Only files that git tracks, or that are untracked and not ignored, are watched. Symlinks are
  skipped.
- Edits made by you or another process during a run appear in that run. ScribeRun does not
  attribute authorship, and two Claude sessions in one repository see each other's edits.
- An edit that leaves a file's size and modification time unchanged is not detected.
- If the API is down while Claude works, activity from that time is lost. The list of changed
  files is restored by the next event.
- Secrets in commands are masked by pattern matching, which is best effort.
- Explanations are the agent's description. ScribeRun checks that a report is well formed, not
  that it is true, and a code snippet the agent paraphrased cannot be linked to the diff.
- Diffs keep 3 lines of context, so they show the changed sections, not whole files.
- Hooks add a short delay to each action, and large repositories take longer when a prompt starts.

## Privacy and security

- Prompts, diffs and reports stay in your local PostgreSQL volume. Temporary copies of text files
  are kept in `~/.scriberun` only while a run is active, and leftovers are deleted after 7 days.
  `SCRIBERUN_HOME` and `SCRIBERUN_RETENTION_DAYS` change these defaults.
- The hook, the MCP tool and the API only connect to `127.0.0.1`. The API has no authentication,
  so any process on your machine can send data to it.
- Hooks never block or break Claude Code. On any error they exit quietly.
- The database password in `docker-compose.yml` is a local default. Override it in `.env`, as
  shown in [.env.example](.env.example).

## Development

Setup, tests and the development-only token usage metrics are described in
[docs/development.md](docs/development.md).

## License

ScribeRun is released under the [MIT License](LICENSE).
