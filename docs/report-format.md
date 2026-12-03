# Report format

At the end of a task, Claude Code can call the `record_run` MCP tool with a structured report.
ScribeRun validates the report and stores it as the agent's claim. It does not check whether the
report is true.

The tool's instructions ask Claude to spend words where a change matters most (logic, data,
security, API contracts, concurrency, caching and failure handling) rather than in proportion to
the lines changed, and to keep cosmetic changes to one line. The format is still evolving and may
change.

## Fields

Only `run_id`, `task_status` and `summary` are required. Every list has a maximum size, and
references between fields are checked.

| Field | What it holds |
| --- | --- |
| `summary` | What was implemented or attempted |
| `task_status` | `completed`, `incomplete`, `failed` or `unknown` |
| `file_notes` | For each changed file: what it is for, why it changed, how significant the change is, and a group shared by related files |
| `file_notes[].logic_changes` | Each meaningful logic change: how it worked before, how it works now, why, what to watch for, and names or code snippets to find it in the diff |
| `file_notes[].related` | Other files it works with, and how |
| `directory_notes` | What a folder is for and how it contributes |
| `context_files` | Unchanged files the agent read that help explain the change |
| `review_guide.items` | What to review first: a descriptive title, why it matters, what to check, where, and whether it is high priority |
| `review_guide.next_actions` | What is left for the developer to do |
| `behavior_changes` | Before and after comparisons, as steps or as calls between components |
| `nodes` | Components (functions, classes, modules) that the comparisons refer to |
| `decisions` | Choices made, why, and the alternatives actually considered |
| `verification` | Checks the agent ran, their outcome and what it saw |
| `invariants` | Rules the change relies on or must keep true |
| `incomplete_work`, `limitations` | What was not finished or could not be confirmed |

## How explanations are linked to code

An explanation is linked to diff lines only through text that is really in the captured diff:
first a snippet the agent copied from a changed line, then a function or class name. If the text
appears in more than one place, nothing is highlighted. Line numbers from the report are never
used.

## Compatibility

All newer fields are optional. Reports stored in the first version of the format still validate
and display. After upgrading ScribeRun, restart Claude Code so the tool offers the newer fields.
