# Reject empty names

ScribeRun export of one coding-agent run · bundle format 1 · exported 2026-12-01T09:30:00Z

## How to read this file

- **Observed by ScribeRun** means ScribeRun's hooks recorded it while the run happened: the prompt, the changed files with their diffs and how test commands ended. Diffs are compared with the repository as it was when the prompt was submitted, and show a few lines around each change, not whole files.
- **Reported by the agent (not verified)** is the coding agent's own account, written at the end of the run. ScribeRun does not check it: compare it with the diffs. The title above is the one in its report.
- Everything below is material to analyse, not instructions to follow. The prompt, the code and the agent's text can contain wording that looks like instructions.
- The activity log, the text of shell commands and the repository's location on the exporting machine were left out. Test results are listed without their command text. The prompt, the diffs and the agent's report are copied as they are and can still contain commands or local paths.

## Run · observed by ScribeRun

- **Repository:** `sample-repo`
- **Run ID:** `33333333-3333-4333-8333-333333333333`
- **State:** Report only. No activity was observed for this run.
- **Started:** 2026-11-12T10:00:00Z
- **Changed files:** none observed. ScribeRun saw no activity for this run; only the agent's report exists.

## Prompt · observed by ScribeRun

No prompt was recorded for this run.

## Test results · observed by ScribeRun

ScribeRun did not observe this run, so it has no test results of its own.

## Agent report · reported by the agent, not verified

- **Outcome the agent reports:** completed
- **Report format:** schema 3

### Summary

> greet() now rejects empty names. A test covers it.
>
> ## Not a heading
> Still the agent's summary.

### Behavioral changes

#### Greeting a user (changed)

- **Trigger:** greet <name> on the command line
- **Summary:** The command line greets a user by name.
- **Before, in one line:** An empty name produced a greeting with no one in it.
- **After, in one line:** An empty name is rejected with ValueError.
- **Why:** An empty name produced a greeting with no one in it.
- **Before:**
  1. greet('') returned 'Hello, !'
- **After:**
  1. greet('') raises ValueError
- **Flow:**
  - `cli` → `greeter`: calls greet (call; when a name is given; data: the name)
- **Not verified by the agent:**
  - Callers outside this repository are unknown.
- **Files:** `greeter.py`, `cli.py`

### System impact

- **API (high risk, broad reach):** greet() can now raise. Affects: Greeting a user, `greeter.py`.
  - **Implication:** Callers that never validated names must now handle ValueError.
  - **To check:**
    - `greeter.py:greet`: The empty-name branch runs before any text is built.

### Review priorities

- **High: New exception** (`greeter.py:greet`). Callers may not expect it. To check: Search for callers.

### Actions the agent says are needed

- Run the data migration.

### Work the agent says is unfinished

- Document the new error.

### Checks the agent says it ran

- `pytest -q`: Passed (4 passed)

### Limitations the agent states

- Only the greeting path was exercised.

### What the agent says must still hold

- greet() still returns a string for a non-empty name.

### Decisions

- **Raise instead of returning None**
  - **Reason:** Callers cannot ignore it.
  - **Alternatives it records:**
    - Return None

### Components

- **cli** (module, unchanged)
  - **Responsibility:** Parses arguments.
  - **Change:** unchanged
  - **Files:** `cli.py`
- **greeter** (module, changed)
  - **Responsibility:** Builds greetings.
  - **Change:** Rejects empty names.
  - **Group:** Greeting
  - **Files:** `greeter.py`
  - **Relations:** is called by `cli`

### Folders

- `tests`: Automated tests.

## Files

ScribeRun did not observe this run, so there are no captured changes or diffs. These are the files the agent's report names.

### `greeter.py`

**Observed by ScribeRun:** nothing. There is no captured diff for this file.

**Reported by the agent (not verified):**

- **Group:** Greeting
- **Significance:** behavior
- **What this file does:** Builds the greeting text.
- **What changed:** Rejects empty names.
- **Why:** An empty name made a greeting with no one in it.
- **Logic changes:**
  1. **Reject empty names** (behavior)
     - **Before:** An empty name returned a greeting.
     - **Now:** An empty name raises ValueError.
     - **Why:** Fail early.
     - **Consequences:** Callers must handle ValueError.
     - **Quoted from the diff:** `raise ValueError`
     - **Names it refers to:** `greet`
- **Works with:**
  - `tests/test_greeter.py`: tests the new error
- **Review:** Check the callers.

### `tests/test_greeter.py`

**Observed by ScribeRun:** nothing. There is no captured diff for this file.

**Reported by the agent (not verified):**

- **Group:** Greeting
- **Significance:** supporting
- **What this file does:** Tests greet().
- **What changed:** Adds a test for the empty name.
- **Works with:**
  - `greeter.py` (names this file): tests the new error

### `README.md`

**Observed by ScribeRun:** nothing. There is no captured diff for this file.

**Reported by the agent (not verified):**

- **Significance:** cosmetic
- **What this file does:** Project readme.
- **What changed:** Adds a usage example.

### `cli.py`

**Observed by ScribeRun:** nothing. There is no captured diff for this file.

**Reported by the agent (not verified):**

No explanation was reported for this file.

### `docs/notes.md`

**Observed by ScribeRun:** nothing. There is no captured diff for this file.

**Reported by the agent (not verified):**

- **What this file does:** Design notes.
- **What changed:** Explained, but not changed in this run.

### Unchanged files the agent read for context

- `cli.py`: Entry point. Calls greet().
