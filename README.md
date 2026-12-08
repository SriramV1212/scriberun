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
- **The agent's explanation:** what each file is for, what its logic changes do and why, shown
  next to the captured diff with syntax highlighting.
- **Evidence kept apart from claims:** what ScribeRun recorded and what the agent says are always
  labeled separately. The agent's claims are never presented as verified.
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
- [Claude Code](https://code.claude.com/docs/en/overview) 2.1.296 or later. Earlier versions cut the
  reporting instructions ScribeRun sends to Claude at 2,048 characters, so reports come out incomplete.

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

Each prompt that changes code becomes a run. The run list can be searched, filtered by
repository and sorted by update time or files changed. A run has two views:

- **Overview:** a short entry point to the run: a summary, the parts of the system it affects
  with links to their files, the steps you need to take (commands can be copied), caveats and
  limitations, and every changed file with its status, line counts and a one-line explanation.
  The header shows the run's status and one test status. The prompt, test commands, activity log,
  run details and raw report are in the Details panel.
- **Files:** the changed files in a folder tree, or grouped by function when the report groups
  them. Each file shows what it is responsible for, what changed and why. Each logic change shows
  how the code worked before and after, the effect on behavior, why, and the code responsible,
  with "Show in diff" to highlight those lines in the captured diff. Review guidance and related
  files follow when the report has them. Files the report explains but this run did not change
  (for example, work done before an interruption) are listed separately, never as captured
  changes.

Content recorded by ScribeRun is marked "Observed"; everything else comes from the agent's
report. Only recorded results use success or failure colors.

A test command counts as passed or failed only when its exit code belongs to the tests. If its
output is piped into another command (for example `pytest | tail`), the result is shown as
unclear. A command the shell could not start (exit 126 or 127) is shown as "could not run". A
failure counts as resolved only when a later passing run clearly covers it (same runner,
directory and environment, the same or a wider target, nothing that narrows the run); otherwise
it is listed under caveats. A run without a report still shows everything that was recorded,
marked "Analysis unavailable".

| Key | Action |
| --- | --- |
| `1` / `2` | Overview / Files |
| `d` | Run details |
| `j` / `k` | Next / previous run (run list) |
| `←` / `→` | Previous / next file |
| `e` | Show or hide the file's explanation |
| `n` | Next explained change in the diff |
| `s` | Side-by-side or inline diff |
| `/` | Search runs or filter files |
| `?` | All shortcuts |

The agent's report is described in [docs/report-format.md](docs/report-format.md).

## Exporting a run

The Export button in a run's header saves the run as a file you can hand to someone else. The file
is made on your machine from the stored run: no model is called and nothing is uploaded. Choose a
format:

- **Markdown** is for another model or coding agent, for example to review the change independently
  or to continue the work. It holds the prompt, the run's context, the observed test results and
  every captured diff, copied unchanged, with the agent's report and explanations in their own
  labeled sections, so what ScribeRun observed and what the agent claims stay apart.
- **Interactive HTML** is for another developer. It is one self-contained file that opens in any
  browser without ScribeRun, Docker, a database or a network. It is read-only and shows the same
  Overview and Files as the dashboard: folder and function groupings, explanations, side-by-side
  and inline diffs with syntax highlighting, Show in diff, related files and both themes. A banner
  says it is a saved copy, when it was made and what was left out. It does not update and holds
  only that run. The file never makes a request, because its Content-Security-Policy blocks them
  all, and prompts, diffs and reports are only ever shown as text.

Missing reports, files without a diff and capture limits are stated in both, not hidden. Two
options change what is included, and what is left out is absent from the file, not just hidden:

- **Include the agent's analysis** (on by default). Turn it off to export only what ScribeRun
  observed, for a review that does not start from the agent's account. Its summary, explanations,
  groupings, impacts and priorities are then absent from the file.
- **Include the activity log, shell commands and local paths** (off by default). When on, the file
  lists every recorded tool call, oldest first. Test results are listed either way, without the
  command text unless this is on.

The prompt, the captured diffs and the agent's analysis are copied as they are, so they can contain
sensitive code, credentials, commands or local paths whichever options you choose. ScribeRun leaves
out only the files it recognizes as sensitive (such as `.env`), so review the file before sharing
it.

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
