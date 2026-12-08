# ScribeRun

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-blue.svg)
![Claude Code](https://img.shields.io/badge/integration-Claude%20Code-orange.svg)
![Local First](https://img.shields.io/badge/local--first-yes-green.svg)

**Understand what your coding agent built, how it works, and why.**

ScribeRun is an open-source, local-first developer tool for understanding code changes made by AI coding agents.

Coding agents can implement features across an entire codebase in minutes. But understanding what changed, why it changed, and how those changes affect the system often requires navigating multiple files, reviewing Git diffs and revisiting lengthy conversations.

ScribeRun brings this information into an interactive dashboard, combining captured code changes with structured technical explanations to help developers understand and stay in control of the software they build.

Currently integrates with Claude Code.

![ScribeRun File Explorer](docs/assets/files.png)

## Demo

[▶ Watch the product demo (2:40)](https://www.youtube.com/watch?v=rFqKG1EUvE0)

The demo follows the implementation of a payment refund feature across an event-driven payment processing system, from live change tracking to reviewing its API, database, event processing and ledger changes.

## Features

### System Impact Analysis

Understand how a coding task affects different parts of your application.

- Identify changes affecting APIs, databases, security, concurrency, data flow and reliability.
- Understand the technical implications of each significant change.
- Identify required next steps, caveats and limitations.
- Navigate directly to the relevant changed files.

![System Impact Analysis](docs/assets/overview.png)

### Interactive File Explorer

Explore added, modified and deleted files through a directory tree or functional groups.

- Understand each file's responsibility within the application.
- See what changed and why.
- Review how the logic worked before, how it works now, and the resulting behavioral changes.
- Explore related files when identified by the agent.

### Code Diffs with Context

Review actual code changes alongside technical explanations.

- Syntax-highlighted side-by-side and inline diffs.
- Navigate directly from a logic explanation to its corresponding code.
- Review changes relative to the beginning of each coding task, even when the repository already contains uncommitted changes.

![Code Diff](docs/assets/diff.png)

### Live Tracking and Persistent Run History

Follow file changes and activity as the coding agent works. ScribeRun focuses on coding tasks rather than conversations: a run becomes visible when file changes are detected, and questions, code explanations and general conversations that do not modify files or produce a report are left out of the run history.

- Automatically capture changes through Claude Code lifecycle hooks.
- Maintain separate run histories across multiple repositories.
- Search, filter and sort previous runs.
- Revisit earlier implementations without searching through terminal conversations.

![Run History](docs/assets/runs.png)

### Shareable Reports

Export individual runs in two formats:

- **Interactive HTML:** A self-contained, read-only dashboard that another developer can open without installing ScribeRun.
- **Markdown:** Captured diffs, technical explanations and run context that can be shared with another coding agent for further analysis or review.

Both formats are generated locally without additional model calls.

## How It Works

```mermaid
flowchart TD
    A[Claude Code]

    A -->|Lifecycle hooks| B[Change and activity capture]
    A -->|MCP server| C[Structured technical report]

    B --> D[ScribeRun API]
    C --> D

    D <--> E[(PostgreSQL)]
    D --> F[Interactive dashboard]

    F --> G[Overview]
    F --> H[File explorer and diffs]
    F --> I[HTML and Markdown exports]
```

1. **Capture:** When a prompt is submitted, ScribeRun captures the repository's starting state. A run becomes visible once file changes are detected, keeping ordinary conversations out of the dashboard.
2. **Track:** As Claude works, lifecycle hooks record file changes and tool activity.
3. **Explain:** At the end of the task, Claude can submit a structured technical report through ScribeRun's MCP server.
4. **Explore:** ScribeRun presents the captured changes and technical explanations in an interactive dashboard.

ScribeRun distinguishes directly observed changes from agent-generated explanations. The explanations are not independently verified.

Captured changes remain available even when the agent does not submit a report.

## Getting Started

### Requirements

- [Docker](https://docs.docker.com/get-docker/) with Docker Compose
- [uv](https://docs.astral.sh/uv/)
- [Claude Code](https://code.claude.com/docs/en/overview) v2.1.296 or later

### 1. Clone and start ScribeRun

```bash
git clone https://github.com/SriramV1212/scriberun.git
cd scriberun

docker compose up -d --build
uv sync --all-extras
```

### 2. Enable ScribeRun in your project

```bash
uv run scriberun init --repo /path/to/your/project
```

This registers ScribeRun's lifecycle hooks in your project's local Claude Code configuration, `.claude/settings.local.json`. The file contains a path specific to your machine, so do not commit it.

### 3. Register the MCP server

Inside the project you want to monitor, run the MCP registration command printed during initialization.

It will look similar to:

```bash
claude mcp add --scope local scriberun -- /absolute/path/to/scriberun/.venv/bin/python -m scriberun.adapter
```

The MCP server enables Claude to submit structured technical explanations.

### 4. Start working

Restart Claude Code in your project and open:

**http://localhost:8000**

Continue using Claude Code as usual. A run becomes visible when file changes are captured and updates as Claude works.

### Stop ScribeRun

From the ScribeRun repository:

```bash
docker compose down
```

To remove ScribeRun's hooks from a monitored project:

```bash
uv run scriberun uninit --repo /path/to/your/project
```

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `1` / `2` | Overview / Files |
| `d` | Run details |
| `j` / `k` | Next / previous run |
| `←` / `→` | Previous / next file |
| `e` | Toggle file explanation |
| `n` | Next explained change in diff |
| `s` | Side-by-side / inline diff |
| `/` | Search runs or filter files |
| `?` | All shortcuts |

## Technology Stack

| Component | Technology |
| --- | --- |
| Agent integration | Claude Code Hooks, MCP |
| Capture and reporting | Python |
| Backend | FastAPI |
| Database | PostgreSQL |
| Frontend | React, TypeScript |
| Infrastructure | Docker Compose |

## Privacy

ScribeRun is designed to run locally.

- Prompts, captured diffs and reports are stored in a local PostgreSQL database.
- No ScribeRun cloud service or telemetry.
- No additional API key required.
- The API is bound to localhost.
- Reports and exports are generated and stored locally.
- Temporary copies of text files are kept in `~/.scriberun` only while a run is active, and leftovers are deleted after 7 days. `SCRIBERUN_HOME` and `SCRIBERUN_RETENTION_DAYS` change these defaults.
- The database password in `docker-compose.yml` is a local default. Override it in `.env`, as shown in [.env.example](.env.example).
- Recognized sensitive files are excluded from content capture.

Exported reports may still contain sensitive code, prompts or commands. Review them before sharing.

## Current Limitations

ScribeRun is under active development.

- Currently supports Claude Code.
- Technical explanations are generated by the coding agent and are not independently verified.
- Concurrent edits within the same repository can appear in the same run.
- Only Git-tracked and non-ignored untracked files are monitored.
- Binary files, oversized files and recognized sensitive files are excluded from content capture.
- Diffs contain surrounding context rather than complete file contents.
- Activity capture and sensitive information filtering are best effort.
- The local API does not implement authentication.

## Documentation

- [Report Format](docs/report-format.md)
- [Development Guide](docs/development.md)

## Contributing

ScribeRun is an open-source project. Feedback, bug reports, feature suggestions and contributions are welcome.

If you encounter an issue or have an idea for improving the developer experience, feel free to [open an issue](https://github.com/SriramV1212/scriberun/issues).

## License

Released under the [MIT License](LICENSE).
