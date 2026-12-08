# Report format

At the end of a task, Claude Code can call the `record_run` MCP tool with a structured report.
ScribeRun validates the report and stores it as the agent's claim. It does not check whether the
report is true.

The format does not depend on who writes it. Operations, impacts, components and files refer to
each other by id and path, so each view of a run reuses the same facts instead of repeating them.

The tool's instructions ask Claude to spend words where a change matters most (logic, data,
security, API contracts, concurrency, caching and failure handling) rather than in proportion to
the lines changed, and to keep cosmetic changes to one line. The format is still evolving and may
change.

## Fields

Only `run_id`, `task_status` and `summary` are required. Every list has a maximum size, and
references between fields are checked.

| Field | What it holds |
| --- | --- |
| `title` | A short name for the task, like a pull request title (up to 100 characters). Reports without one are titled from their summary |
| `summary` | What was implemented or attempted |
| `task_status` | `completed`, `incomplete`, `failed` or `unknown` |
| `file_notes` | One for every changed file: what the file itself does (`role`, shown as "What this file does": one sentence for a small file, a few short lines naming real functions and classes for a larger one, up to 600 characters and independent of this run's edit), what changed and why, how significant the change is, and a group shared by related files. Minor files get a short note rather than none. The Overview lists every changed file with the one-line `change` of its note, and says so when a file has none |
| `file_notes[].logic_changes` | One per distinct mechanism (an access check, a query, a transaction, an error path), not one per file, each described as a mechanism (the condition, call, state change, transaction or check): how it worked before, how it works now, the effect on behavior (`consequences`), why, and the functions responsible and code snippets to find it in the diff. Files with a meaningful change get these whatever their type, tests included |
| `file_notes[].related` | Files this one calls, reads, writes or passes data to, or that call it, and what passes between them. Sharing an operation does not make files related |
| `file_notes[].review` | What to check, shown only when the logic changes do not already say it |
| `directory_notes` | What a folder is for and how it contributes |
| `context_files` | Unchanged files the agent read that help explain the change |
| `operations` | Application operations whose behavior changed: what changed and why, what starts them, how they worked before and now, and the flow between components. The most significant (about six) are explained in full and the rest in one line each. If a significant operation does not fit, a limitation starting "Analysis incomplete:" names it. `status` (`added` or `removed`) says an operation is new or gone; without it, an empty `before` means the earlier behavior was not reported |
| `operations[].before_summary`, `after_summary` | Optional one-line comparison of how the operation behaved before and now. Accepted and stored, but no longer requested from the agent or shown on the Overview |
| `operations[].flow` | Ordered steps between components: a call, response, asynchronous hand-off, data access or failure path, with the data passed and the condition for a branch, and whether the step exists before, after or both |
| `impacts` | Affected parts of the system, each linked to an operation, component or file. Only categories that are really affected appear (see below). `summary` says what changed, as short technical points one per line; optional `implication` says what it means for callers, operators or data. `high` is the risk to correctness, security or data. Optional `reach` (`local` or `broad`) and `checks` are accepted and stored but no longer requested or shown |
| `review_guide.items` | What to review first: a descriptive title, why it matters, what to check, where, and whether it is high priority |
| `review_guide.next_actions` | What is left for the developer to do |
| `nodes` | Components (functions, classes, modules, services) that operations, impacts and flows refer to, and whether the run added, changed or removed them |
| `decisions` | Choices made, why, and the alternatives actually considered |
| `verification` | Checks the agent ran, their outcome and what it saw |
| `invariants` | Rules the change relies on or must keep true |
| `incomplete_work`, `limitations` | `incomplete_work`: what this task asked for and was not finished (stages the developer deferred are not incomplete). `limitations`: what limits how far the result can be trusted. Required developer actions go in `next_actions`, and a failed check in `verification`, never here |

### Impact categories

| Category | Covers |
| --- | --- |
| `business_logic` | Rules, calculations and correctness |
| `api` | Contracts callers rely on: endpoints, request and response shapes, public functions, CLI |
| `security` | Input validation, secrets, data exposure |
| `auth` | Authentication and authorization: who may do what |
| `data` | Stored data: schema, migrations, queries, transactions |
| `reliability` | Error handling, retries, timeouts |
| `concurrency` | Parallel access and ordering |
| `caching` | Cached or stale state |
| `performance` | Speed and resource use |
| `observability` | Logs, metrics, traces |
| `configuration` | Settings, build and deployment |
| `architecture` | Module boundaries and dependencies |

## Reading the observed changes

Claude can also call the read-only `get_run_changes` tool. Without a file path it returns the files
ScribeRun observed for a run, with their change type, line counts and capture limits, but no diff.
With a path it returns that file's captured diff, split into parts of at most 40 KB. It reads only
runs of the repository Claude is working in.

Calling it is optional. It helps when Claude's own context is not enough, for example after a long
task or when commands changed files. While a run is active, the changes are those captured after
the last file-changing tool call.

## How explanations are linked to code

An explanation is linked to diff lines only through text that is really in the captured diff:
first a snippet the agent copied, then a function or class name. Changed lines are searched first;
only if nothing matches there are the unchanged lines shown around them searched, since a diff can
keep a line the agent moved as unchanged. If the text appears in more than one place, nothing is
highlighted. Line numbers from the report are never used.

## Compatibility

The format is versioned, and each version only adds optional fields. Reports stored in earlier
versions still validate and display. Fields that version 3 replaced (`behavior_changes`,
`review_guide.start_here` and the unlabelled `related_node_ids`) are still accepted but are no
longer offered to Claude. Claude does not send `schema_version`; new reports are version 3. After upgrading ScribeRun, restart Claude Code so the tools
offer the newer fields.

## What Claude is told

Claude learns how to fill the report from two places: the MCP server's instructions and the
description of each field in the tool schema. Claude Code cuts server instructions (and tool
descriptions) at 4,096 characters, from version 2.1.296 (2,048 before), and does not say so, so
anything past the cut never reaches Claude. ScribeRun therefore keeps its instructions to the
guidance that applies to the whole report, most important first, within a test-enforced budget of
3,500 characters, and puts guidance for one field in that field's description, which is not cut.
