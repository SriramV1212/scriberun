import { asDetail, event, file, fileList, logicOf, nodeOf, noteOf, reportOf } from "./test-fixtures";
import type { ActivityEvent, ChangedFile, FileDiff, RunBundle, RunDetail, RunReport } from "./types";

/** Run bundles as the API returns them, for the export tests. */
export const BUNDLE_RUN_ID = "33333333-3333-4333-8333-333333333333";

export const DIFF_GREETER =
  '--- a/greeter.py\n+++ b/greeter.py\n@@ -1,2 +1,4 @@ def greet(n):\n def greet(n):\n-    return n\n+    if not n:\n+        raise ValueError("empty")\n+    return n\n';

/** A diff that itself contains code fences and a closing-fence look-alike. */
export const DIFF_README =
  "--- a/README.md\n+++ b/README.md\n@@ -1 +1,6 @@\n # Greeter\n+\n+````\n+```python\n+greet('x')\n+```\n+````\n";

export const DIFF_TEST =
  "--- /dev/null\n+++ b/tests/test_greeter.py\n@@ -0,0 +1,2 @@\n+def test_empty():\n+    pass\n";

export const PROMPT = "Reject empty names in greet(). Then add a test.\n\nKeep ```fences``` as they are.";

export const diffOf = (path: string, diff: string | null, extra: Partial<FileDiff> = {}): FileDiff => ({
  path,
  change_type: "modified",
  content: "text",
  diff,
  additions: 2,
  deletions: 1,
  diff_truncated: false,
  updated_at: "2026-11-12T10:00:20Z",
  ...extra,
});

/** A report with every part filled in, so each can be checked in an export. */
export function fullReport(): RunReport {
  return reportOf(BUNDLE_RUN_ID, {
    schema_version: 3,
    title: "Reject empty names",
    summary: "greet() now rejects empty names. A test covers it.\n\n## Not a heading\nStill the agent's summary.",
    task_status: "completed",
    operations: [
      {
        id: "op-greet",
        title: "Greeting a user",
        status: "changed",
        summary: "The command line greets a user by name.",
        before_summary: "An empty name produced a greeting with no one in it.",
        after_summary: "An empty name is rejected with ValueError.",
        why: "An empty name produced a greeting with no one in it.",
        trigger: "greet <name> on the command line",
        before: ["greet('') returned 'Hello, !'"],
        after: ["greet('') raises ValueError"],
        flow: [{ source: "cli", target: "greeter", action: "calls greet", phase: "both", kind: "call", condition: "a name is given", data: "the name" }],
        node_ids: ["greeter"],
        paths: ["greeter.py"],
        uncertainties: ["Callers outside this repository are unknown."],
      },
    ],
    impacts: [
      {
        category: "api",
        summary: "greet() can now raise.",
        implication: "Callers that never validated names must now handle ValueError.",
        high: true,
        reach: "broad",
        checks: [{ path: "greeter.py", symbol: "greet", look_for: "The empty-name branch runs before any text is built." }],
        operation_ids: ["op-greet"],
        node_ids: [],
        paths: ["greeter.py"],
      },
    ],
    nodes: [
      nodeOf("cli", { name: "cli", kind: "module", responsibility: "Parses arguments.", behavior_change: "unchanged", status: "unchanged", paths: ["cli.py"] }),
      nodeOf("greeter", {
        name: "greeter",
        kind: "module",
        responsibility: "Builds greetings.",
        behavior_change: "Rejects empty names.",
        status: "changed",
        group: "Greeting",
        paths: ["greeter.py"],
        relations: [{ target: "cli", label: "is called by" }],
      }),
    ],
    review_guide: {
      items: [{ title: "New exception", why: "Callers may not expect it.", check: "Search for callers.", path: "greeter.py", symbol: "greet", high: true }],
      start_here: [],
      next_actions: ["Run the data migration.", "Commit the change."],
    },
    file_notes: [
      noteOf("greeter.py", {
        group: "Greeting",
        significance: "behavior",
        role: "Builds the greeting text.",
        change: "Rejects empty names.",
        why: "An empty name made a greeting with no one in it.",
        logic_changes: [
          logicOf("Reject empty names", {
            before: "An empty name returned a greeting.",
            after: "An empty name raises ValueError.",
            why: "Fail early.",
            consequences: "Callers must handle ValueError.",
            symbols: ["greet"],
            anchors: ["raise ValueError"],
          }),
        ],
        related: [{ path: "tests/test_greeter.py", how: "tests the new error" }],
        review: "Check the callers.",
      }),
      noteOf("tests/test_greeter.py", { group: "Greeting", significance: "supporting", role: "Tests greet().", change: "Adds a test for the empty name." }),
      noteOf("README.md", { significance: "cosmetic", role: "Project readme.", change: "Adds a usage example." }),
      noteOf("docs/notes.md", { role: "Design notes.", change: "Explained, but not changed in this run." }),
    ],
    decisions: [{ choice: "Raise instead of returning None", reason: "Callers cannot ignore it.", alternatives_recorded: ["Return None"] }],
    verification: [{ check: "pytest -q", outcome: "passed", evidence: "4 passed" }],
    limitations: ["Only the greeting path was exercised."],
    invariants: ["greet() still returns a string for a non-empty name."],
    incomplete_work: ["Document the new error."],
    directory_notes: [{ path: "tests", role: "Automated tests.", contribution: null }],
    context_files: [{ path: "cli.py", role: "Entry point.", relevance: "Calls greet()." }],
  });
}

export const TEST_EVENTS: ActivityEvent[] = [
  event(1, "Read greeter.py", { tool_name: "Read" }),
  event(2, "Edit greeter.py"),
  event(3, "$ cd /work/sample-repo && uv run pytest -q tests | tail -3", {
    tool_name: "Bash",
    detail: { exit_code: 0, duration_ms: 800, test_run: true, subagent: false },
  }),
  event(4, "$ uv run pytest -q", { tool_name: "Bash", status: "failed", detail: { exit_code: 1, duration_ms: 900, test_run: true, subagent: false } }),
  event(5, "$ uv run pytest -q", { tool_name: "Bash", detail: { exit_code: 0, duration_ms: 900, test_run: true, subagent: false } }),
];

export function runOf(overrides: Partial<RunDetail> = {}): RunDetail {
  const report = fullReport();
  return {
    ...asDetail(
      {
        run_id: BUNDLE_RUN_ID,
        repository: { id: "r1", name: "sample-repo", path: "/work/sample-repo" },
        state: "stopped",
        report_status: "received",
        task_status: report.task_status,
        title: report.title,
        summary: report.summary,
        created_at: "2026-11-12T10:00:00Z",
        updated_at: "2026-11-12T10:05:00Z",
        session_id: "s1",
        code_changed: true,
        files_changed: 5,
        prompt_excerpt: "Reject empty names",
      },
      report,
    ),
    prompt: PROMPT,
    prompt_id: "p1",
    claude_session_id: "claude-session-1",
    stopped_at: "2026-11-12T10:04:30Z",
    snapshot_at: "2026-11-12T10:04:29Z",
    event_count: TEST_EVENTS.length,
    baseline: { status: "complete", tracked_files: 12, skipped: { binary: 1, oversize: 0, sensitive: 0, budget: 0 }, note: null },
    ...overrides,
  };
}

export const CHANGED_FILES: ChangedFile[] = [
  file("README.md", { additions: 5, deletions: 0 }),
  file("assets/logo.png", { content: "binary", additions: 0, deletions: 0, has_diff: false }),
  file(".env", { content: "sensitive", additions: 0, deletions: 0, has_diff: false }),
  file("greeter.py", { additions: 3, deletions: 1 }),
  file("tests/test_greeter.py", { change_type: "added", additions: 2, deletions: 0 }),
];

export function bundleOf(overrides: Partial<RunBundle> = {}): RunBundle {
  return {
    bundle_version: 1,
    run: runOf(),
    events: { events: TEST_EVENTS, total: TEST_EVENTS.length },
    files: fileList(CHANGED_FILES),
    diffs: {
      "README.md": diffOf("README.md", DIFF_README, { additions: 5, deletions: 0 }),
      "greeter.py": diffOf("greeter.py", DIFF_GREETER, { additions: 3, deletions: 1 }),
      "tests/test_greeter.py": diffOf("tests/test_greeter.py", DIFF_TEST, { change_type: "added", additions: 2, deletions: 0 }),
    },
    ...overrides,
  };
}

const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

/** Text that would break or hijack a page if it were ever treated as markup or script. */
export const HOSTILE = `</script><script>window.__pwned = "script"</script><!--<img src=x onerror="window.__pwned = 'img'">-->${LS}${PS} &amp; <b>bold</b> ]]>`;

export const HOSTILE_PATH = "web/<img src=x onerror=1>.html";

/** A bundle whose every kind of text (prompt, report, file names, diffs, commands) is hostile. */
export function hostileBundle(): RunBundle {
  const bundle = structuredClone(bundleOf());
  const report = bundle.run.report!;
  bundle.run.prompt = `Prompt ${HOSTILE}`;
  bundle.run.title = `Title ${HOSTILE}`;
  bundle.run.summary = `Summary ${HOSTILE}`;
  report.title = `Title ${HOSTILE}`;
  report.summary = `Summary ${HOSTILE}`;
  report.operations[0].summary = `Operation ${HOSTILE}`;
  report.operations[0].title = `Operation title ${HOSTILE}`;
  report.file_notes[0].role = `Role ${HOSTILE}`;
  report.file_notes[0].logic_changes[0].after = `Now ${HOSTILE}`;
  report.decisions[0].reason = `Reason ${HOSTILE}`;
  report.limitations = [`Limit ${HOSTILE}`];
  bundle.run.repository.name = `repo-${HOSTILE}`;
  bundle.diffs["greeter.py"].diff = `--- a/greeter.py\n+++ b/greeter.py\n@@ -1 +1,2 @@\n x\n+print("${HOSTILE.replace(/\n/g, " ")}")\n`;
  bundle.files.files.push({ ...bundle.files.files[3], path: HOSTILE_PATH, additions: 1, deletions: 0, change_type: "added" });
  bundle.diffs[HOSTILE_PATH] = diffOf(HOSTILE_PATH, `--- /dev/null\n+++ b/${HOSTILE_PATH}\n@@ -0,0 +1,2 @@\n+<script>window.__pwned = "file"</script>\n+<!-- ${HOSTILE} -->\n`, {
    change_type: "added",
    additions: 2,
    deletions: 0,
  });
  bundle.events.events.push(event(6, `$ echo "${HOSTILE.replace(/\n/g, " ")}"`, { tool_name: "Bash" }));
  bundle.events.total += 1;
  return bundle;
}
