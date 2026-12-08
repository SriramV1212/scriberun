import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { buildTree, flattenTree } from "./Files";
import { listItems } from "./FileExplain";
import { embeddedBundle } from "./embed";
import { bundleOf } from "./test-bundles";
import {
  asDetail,
  changeOf,
  event,
  file,
  fileList,
  logicOf,
  mockApi,
  nodeOf,
  noteOf,
  reportOf,
  type RouteValue,
} from "./test-fixtures";
import type { ActivityEvent, ChangedFile, EventList, RunDetail, RunReport, RunSummary } from "./types";

const RUN_ID = "22222222-2222-4222-8222-222222222222";
const PROMPT = "Reject empty names in greet(). Then add a test.";

function summaryOf(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    run_id: RUN_ID,
    repository: { id: "r1", name: "sample-repo", path: "/work/sample-repo" },
    state: "running",
    report_status: "missing",
    task_status: null,
    summary: null,
    created_at: "2026-11-12T10:00:00Z",
    updated_at: "2026-11-12T10:00:30Z",
    session_id: "s1",
    code_changed: true,
    files_changed: 3,
    prompt_excerpt: PROMPT,
    ...overrides,
  };
}

function detailOf(overrides: Partial<RunDetail> = {}): RunDetail {
  return {
    ...asDetail(summaryOf(), null),
    prompt: PROMPT,
    prompt_id: "p1",
    claude_session_id: "claude-session-1",
    baseline: { status: "complete", tracked_files: 12, skipped: { binary: 0, oversize: 0, sensitive: 0, budget: 0 }, note: null },
    ...overrides,
  };
}

/** A stopped run that also has a report. */
function reported(report: Partial<RunReport> = {}, overrides: Partial<RunDetail> = {}): RunDetail {
  const full = reportOf(RUN_ID, report);
  return detailOf({
    state: "stopped",
    report: full,
    report_status: "received",
    task_status: full.task_status,
    summary: full.summary,
    ...overrides,
  });
}

const files: ChangedFile[] = [
  file("greeter.py", { additions: 2, deletions: 1 }),
  file("tests/test_greeter.py", { change_type: "added", additions: 5, deletions: 0 }),
  file("old/legacy.py", { change_type: "deleted", additions: 0, deletions: 8 }),
];

const eventList: EventList = {
  total: 3,
  events: [
    event(1, "Read greeter.py", { tool_name: "Read" }),
    event(2, "Edit greeter.py"),
    event(3, "$ uv run pytest -q", {
      tool_name: "Bash",
      status: "failed",
      detail: { exit_code: 1, duration_ms: 900, test_run: true, subagent: false },
    }),
  ],
};

const DIFF_GREETER =
  "--- a/greeter.py\n+++ b/greeter.py\n@@ -1,2 +1,3 @@ def greet(n):\n def greet(n):\n-    return n\n+    if not n:\n+        raise ValueError\n@@ -9,1 +10,2 @@\n tail\n+more\n";

const diffUrl = (path: string) => `/api/runs/${RUN_ID}/files/diff?path=${encodeURIComponent(path)}`;
const diffOf = (path: string, diff: string | null, extra: Record<string, unknown> = {}) => ({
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

function standardRoutes(detail: RunDetail = detailOf(), extra: Record<string, RouteValue> = {}): Record<string, RouteValue> {
  return {
    "/api/runs": [summaryOf({ state: detail.state, report_status: detail.report_status })],
    [`/api/runs/${RUN_ID}`]: detail,
    [`/api/runs/${RUN_ID}/events`]: eventList,
    [`/api/runs/${RUN_ID}/files`]: fileList(files),
    [diffUrl("greeter.py")]: diffOf("greeter.py", DIFF_GREETER),
    [diffUrl("tests/test_greeter.py")]: diffOf("tests/test_greeter.py", "--- /dev/null\n+++ b/tests/test_greeter.py\n@@ -0,0 +1 @@\n+def test_x(): pass\n", { change_type: "added" }),
    [diffUrl("old/legacy.py")]: diffOf("old/legacy.py", "--- a/old/legacy.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n", { change_type: "deleted" }),
    ...extra,
  };
}

/** What the developer has to do, and the caveats and limitations, on the Overview. */
const stepsList = () => screen.getByRole("list", { name: "Next steps" });
const caveatList = () => within(screen.getByRole("region", { name: "Caveats and limitations" })).getByRole("list", { name: "Caveats and limitations" });

/** "behavior" and "verification" are the former views, kept to test that old links still work. */
type ViewName = "overview" | "files" | "behavior" | "verification";

/** Open a run directly on a view (every view has its own link). */
async function openRun(routes: Record<string, RouteValue> = standardRoutes(), view: ViewName = "overview", query = "") {
  const fetchMock = mockApi(routes);
  window.location.hash = `#/runs/${RUN_ID}${view === "overview" ? "" : `/${view}`}${query}`;
  render(<App />);
  await screen.findByRole("heading", { level: 1 });
  // Wait for the activity and file lists to finish their first load.
  await waitFor(() => expect(screen.queryAllByText("Loading…")).toHaveLength(0));
  return fetchMock;
}

const tabs = () => screen.getByRole("navigation", { name: "Run views" });
const tab = (name: string) => within(tabs()).getByRole("link", { name: new RegExp(`^${name}`) });

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("run list for observed runs", () => {
  it("shows one live status, the changed-file count and a title from the prompt when there is no report", async () => {
    mockApi({ "/api/runs": [summaryOf()] });
    render(<App />);
    const link = await screen.findByRole("link", { name: /Reject empty names in greet\(\)/ });
    expect(within(link).getByText("Running")).toBeInTheDocument();
    expect(link).not.toHaveTextContent("Report pending");
    expect(within(link).getByText("3 files")).toHaveAttribute("title", "3 files changed");
    // Marked as the prompt, so it is never mistaken for the agent's description.
    expect(within(link).getByText("Prompt")).toBeInTheDocument();
    expect(within(link).getByText("Reject empty names in greet()")).toBeInTheDocument();
    expect(within(link).getByText("Then add a test.")).toBeInTheDocument();
  });

  it("calls a stopped run without a report 'Analysis unavailable', and never shows the normal stop", async () => {
    mockApi({ "/api/runs": [summaryOf({ state: "stopped" })] });
    render(<App />);
    const link = await screen.findByRole("link", { name: /Reject empty names/ });
    expect(link).not.toHaveTextContent("Stopped");
    expect(within(link).getByText("Analysis unavailable")).toBeInTheDocument();
  });

  it("labels each observed state in words", async () => {
    mockApi({
      "/api/runs": [
        summaryOf({ run_id: "a".repeat(8) + "-0000-4000-8000-000000000001", state: "interrupted", files_changed: 1 }),
        summaryOf({ run_id: "a".repeat(8) + "-0000-4000-8000-000000000002", state: "errored", files_changed: 0 }),
        summaryOf({ run_id: "a".repeat(8) + "-0000-4000-8000-000000000003", state: "stale", files_changed: 2 }),
      ],
    });
    render(<App />);
    expect(await screen.findByText("Interrupted")).toBeInTheDocument();
    expect(screen.getByText("Errored")).toBeInTheDocument();
    expect(screen.getByText("No recent activity")).toBeInTheDocument();
    // The reported outcome stays the status; the abnormal ending is a note beside it.
    expect(screen.getAllByText("Analysis unavailable")).toHaveLength(3);
    expect(screen.getByText("1 file")).toBeInTheDocument();
  });
});


/** Open the Details panel from the run header and return it. */
async function openDetails() {
  await userEvent.click(screen.getByRole("button", { name: "Details" }));
  return screen.getByRole("dialog", { name: "Run details" });
}

const testStatus = () => within(screen.getByLabelText("Run status")).getByRole("button", { name: /test|check/i });

describe("workspace shell", () => {
  it("gives one status line: the observed state while running, and no report status yet", async () => {
    await openRun();
    const meta = screen.getByLabelText("Run status");
    expect(within(meta).getByText("Running").closest(".run-status")).toHaveAttribute(
      "title",
      "Claude Code is working. This page updates live. The agent has not reported yet.",
    );
    expect(meta).not.toHaveTextContent("Analysis unavailable");
    expect(within(meta).getByRole("link", { name: "3 files changed" })).toHaveAttribute("href", `#/runs/${RUN_ID}/files`);
    expect(meta).toHaveTextContent("+7 −9");
    expect(meta).toHaveTextContent(/Started/);
    expect(screen.getByText(/has not reported yet/)).toBeInTheDocument();
    expect(screen.getByText(/The observed changes and diffs are in/)).toHaveTextContent("The observed changes and diffs are in Files.");
    expect(screen.getByRole("link", { name: "Files" })).toHaveAttribute("href", `#/runs/${RUN_ID}/files`);
  });

  it("does not spend a word on a normal stop, but names an abnormal one", async () => {
    await openRun(standardRoutes(detailOf({ state: "stopped", stopped_at: "2026-11-12T10:01:05Z" })));
    const meta = screen.getByLabelText("Run status");
    expect(meta).not.toHaveTextContent("Stopped");
    expect(meta).toHaveTextContent("Analysis unavailable");
    expect(meta).toHaveTextContent(/Finished/);
    cleanup();
    await openRun(standardRoutes(detailOf({ state: "interrupted" })));
    expect(screen.getByLabelText("Run status")).toHaveTextContent("Interrupted");
  });

  it("shows the changed-file count in the sidebar and names failed observed tests in the header", async () => {
    await openRun(standardRoutes(reported()));
    expect(tab("Files")).toHaveTextContent("Files3");
    await waitFor(() => expect(testStatus()).toHaveTextContent("1 of 1 test command failed"));
    expect(testStatus()).toHaveClass("test-status--bad");
  });

  it("opens the view named in the link, so views can be bookmarked", async () => {
    await openRun(standardRoutes(), "files");
    expect(tab("Files")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("navigation", { name: "Changed files" })).toBeInTheDocument();
  });

  it("sends links to the former Verification view to the overview", async () => {
    await openRun(standardRoutes(), "verification");
    expect(tab("Overview")).toHaveAttribute("aria-current", "page");
    expect(testStatus()).toBeInTheDocument();
  });

  it("switches views from the keyboard and from the sidebar", async () => {
    await openRun();
    await userEvent.keyboard("2");
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/files`));
    expect(await screen.findByRole("navigation", { name: "Changed files" })).toBeInTheDocument();
    await userEvent.keyboard("3"); // no third view any more
    expect(window.location.hash).toBe(`#/runs/${RUN_ID}/files`);
    await userEvent.click(tab("Overview"));
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}`));
    expect(screen.getByText(/has not reported yet/)).toBeInTheDocument();
  });

  it("does not treat typing in the filter as shortcuts", async () => {
    await openRun(standardRoutes(), "files");
    await userEvent.type(screen.getByRole("searchbox", { name: "Filter files" }), "12jksd");
    expect(tab("Files")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("searchbox", { name: "Filter files" })).toHaveValue("12jksd");
    expect(screen.queryByRole("dialog", { name: "Run details" })).toBeNull();
  });

  it("lists the keyboard shortcuts on request", async () => {
    await openRun();
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
    await userEvent.keyboard("?");
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(dialog).toHaveTextContent("Overview, Files");
    expect(dialog).toHaveTextContent("Run details");
    expect(dialog).toHaveTextContent("Show the next explained change in the diff");
    expect(dialog).toHaveTextContent("Side-by-side or inline diff");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
  });
});

describe("details panel", () => {
  it("opens from the header and the d key, lives in the address and closes with Escape", async () => {
    await openRun();
    const button = screen.getByRole("button", { name: "Details" });
    await userEvent.click(button);
    const panel = screen.getByRole("dialog", { name: "Run details" });
    expect(panel).toHaveAttribute("aria-modal", "true");
    expect(window.location.hash).toBe(`#/runs/${RUN_ID}?details=1`);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Run details" })).toBeNull();
    expect(window.location.hash).toBe(`#/runs/${RUN_ID}`);
    await userEvent.keyboard("d");
    expect(screen.getByRole("dialog", { name: "Run details" })).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog", { name: "Run details" })).getByRole("button", { name: /Close details/ }));
    expect(screen.queryByRole("dialog", { name: "Run details" })).toBeNull();
  });

  it("holds the prompt, tests, activity, run metadata and an explanation of what changed means", async () => {
    await openRun(standardRoutes(detailOf({ state: "stopped", stopped_at: "2026-11-12T10:01:05Z" })));
    expect(screen.queryByText("Verified")).toBeNull();
    const panel = await openDetails();
    const parts = within(panel).getAllByRole("region").map((r) => r.getAttribute("aria-label"));
    expect(parts.slice(0, 4)).toEqual(["Prompt", "Tests and checks", "Activity", "Run"]);
    expect(within(panel).getByText(PROMPT)).toBeVisible();
    expect(within(panel).getByText(/An exit code shows how a command ended, not that the code is correct/)).toBeVisible();
    const run = within(panel).getByRole("region", { name: "Run" });
    expect(within(run).getByText("1 min 5 s")).toBeVisible();
    expect(within(run).getByText("claude-session-1")).toBeInTheDocument();
    expect(within(run).getByText("12 files tracked")).toBeInTheDocument();
    expect(run).toHaveTextContent("ScribeRun records what changed, not who changed it.");
  });

  it("shortens a long prompt until asked for all of it", async () => {
    const long = `${"word ".repeat(150)}the very end`;
    await openRun(standardRoutes(detailOf({ prompt: long })));
    const prompt = within(await openDetails()).getByRole("region", { name: "Prompt" });
    expect(prompt).not.toHaveTextContent("the very end");
    await userEvent.click(within(prompt).getByRole("button", { name: "Show the full prompt" }));
    expect(prompt).toHaveTextContent("the very end");
  });

  it("lists every tool call in order, with filters", async () => {
    await openRun();
    const region = within(await openDetails()).getByRole("region", { name: "Activity" });
    expect(region).toHaveTextContent("3 tool calls, updating live.");
    const items = within(within(region).getByRole("list", { name: "Tool activity" })).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector(".activity__summary")?.textContent)).toEqual([
      "Read greeter.py",
      "Edit greeter.py",
      "$ uv run pytest -q",
    ]);
    expect(within(items[2]).getByText("Failed · exit 1")).toBeInTheDocument();
    expect(within(items[2]).getByText("Test run")).toBeInTheDocument();

    const filters = within(region).getByRole("group", { name: "Filter activity" });
    await userEvent.click(within(filters).getByRole("button", { name: /^Failed 1/ }));
    const list = () => within(region).getByRole("list", { name: "Tool activity" });
    expect(within(list()).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list()).getByText("$ uv run pytest -q")).toBeInTheDocument();
    await userEvent.click(within(filters).getByRole("button", { name: /^Edits 1/ }));
    expect(within(list()).getByText("Edit greeter.py")).toBeInTheDocument();
    expect(within(list()).queryByText("$ uv run pytest -q")).toBeNull();
  });

  it("says when only the latest events are shown", async () => {
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/events`]: { ...eventList, total: 900 } }));
    const panel = await openDetails();
    expect(within(panel).getByText(/Showing the latest 3 of 900 events/)).toBeVisible();
  });

  it("explains a failed events request instead of claiming no tests ran", async () => {
    const routes = standardRoutes();
    delete routes[`/api/runs/${RUN_ID}/events`];
    mockApi(routes);
    window.location.hash = `#/runs/${RUN_ID}`;
    render(<App />);
    await waitFor(() => expect(testStatus()).toHaveTextContent("Test status unavailable"));
    const panel = await openDetails();
    expect(within(panel).getAllByText(/Cannot load activity/).length).toBeGreaterThan(0);
  });

  it("keeps token usage out of sight unless development metrics are on", async () => {
    await openRun();
    await openDetails();
    expect(screen.queryByRole("button", { name: /Token usage/ })).toBeNull();
  });
});

describe("overview of an observed run", () => {
  it("lists every changed file, and says so when a file has no explanation of what changed", async () => {
    // Three files were observed. The report describes the change to one, gives another only its role, and explains a file that never changed.
    const run = reported({
      file_notes: [noteOf("greeter.py", { change: "Rejects an empty name." }), noteOf("tests/test_greeter.py"), noteOf("docs/never-changed.md", { change: "Not part of this run." })],
    });
    await openRun(standardRoutes(run));
    const region = screen.getByRole("region", { name: "Changed files" });
    expect(within(region).getAllByRole("link")).toHaveLength(3);
    const row = (name: RegExp) => within(region).getByRole("link", { name });
    expect(row(/^Modified.*greeter\.py/)).toHaveTextContent("Rejects an empty name.");
    expect(row(/^Modified.*greeter\.py/)).toHaveAttribute("href", `#/runs/${RUN_ID}/files?file=greeter.py`);
    // The role of a file is never put in the place of what changed in it.
    expect(row(/^Added.*test_greeter\.py/)).toHaveTextContent("No explanation of what changed");
    expect(row(/^Added.*test_greeter\.py/)).not.toHaveTextContent("What tests/test_greeter.py is for.");
    expect(row(/^Deleted.*legacy\.py/)).toHaveTextContent("No explanation of what changed");
    expect(row(/^Modified.*greeter\.py/)).toHaveTextContent("+2");
    // Coverage is a fact, not a warning: no alert, no coverage line.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/have no explanation/)).toBeNull();
  });

  it("titles a run without a report from its prompt", async () => {
    await openRun();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Reject empty names in greet()");
  });

  it("shows only actions the developer must take, never review priorities or routine steps", async () => {
    const run = reported({
      schema_version: 2,
      review_guide: {
        items: [
          { title: "Validation happens before formatting", why: "An empty name reached the formatter.", check: "Both cases.", path: "greeter.py", symbol: "greet", high: true },
        ],
        start_here: [{ path: "greeter.py", symbol: "greet", why: "The validation branch is the whole change.", priority: "high" }],
        next_actions: ["Commit the changes.", "Set GREETING_STRICT=1 in production.", "Review the diff.", "Run the migration."],
      },
    });
    await openRun(standardRoutes(run));
    // Next steps hold only what the developer has to do; routine steps are dropped.
    expect(within(stepsList()).getAllByRole("listitem").map((li) => li.textContent?.trim())).toEqual([
      "Set GREETING_STRICT=1 in production.",
      "Run the migration.",
    ]);
    // The observed failing test is a caveat, marked as observed.
    await waitFor(() =>
      expect(within(caveatList()).getAllByRole("listitem").map((li) => li.textContent?.trim())).toEqual([
        "Observed A test command failed and no later run is shown to cover it: uv run pytest -q (exit 1)",
      ]),
    );
    expect(screen.queryByRole("region", { name: "Review first" })).toBeNull();
    expect(screen.queryByText("Validation happens before formatting")).toBeNull();
    expect(screen.queryByRole("region", { name: "Key files" })).toBeNull();
  });

  it("shows the latest activity while the run is live", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Latest activity" });
    expect(within(region).getByText("$ uv run pytest -q")).toBeInTheDocument();
  });

  it("drops the live ticker once the run has stopped", async () => {
    await openRun(standardRoutes(detailOf({ state: "stopped" })));
    expect(screen.queryByRole("region", { name: "Latest activity" })).toBeNull();
  });

  it("never repeats the title as the summary, and lists the changed files", async () => {
    await openRun(standardRoutes(reported({ file_notes: [noteOf("greeter.py")] })));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Added validation to greet()");
    // A one-sentence summary is the title, so there is nothing to print again.
    expect(screen.queryByRole("region", { name: "Summary" })).toBeNull();
    expect(screen.getByRole("main")).not.toHaveTextContent(/Added validation to greet\(\)\..*Added validation to greet\(\)/);
    const changes = screen.getByRole("region", { name: "Changed files" });
    const rows = within(changes).getAllByRole("link");
    expect(rows).toHaveLength(3);
    expect(within(changes).getByRole("link", { name: /^Modified.*greeter\.py/ })).toHaveAttribute("href", `#/runs/${RUN_ID}/files?file=greeter.py`);
    expect(within(changes).getAllByText("No explanation of what changed")).toHaveLength(3);
  });

  it("shows the whole summary when the title had to be cut mid-sentence, never a fragment", async () => {
    const summary =
      "The Files tab section 'Responsibility' is now 'What this file does' ('What this file did' for deleted files). A role may be 600 characters long.";
    await openRun(standardRoutes(reported({ summary, file_notes: [noteOf("greeter.py")] })));
    const points = within(screen.getByRole("region", { name: "Summary" })).getAllByRole("listitem");
    expect(points[0]).toHaveTextContent(/^The Files tab section 'Responsibility' is now 'What this file does' \('What this file did' for deleted files\)\.$/);
    expect(points.map((li) => li.textContent).join("")).not.toContain("…");
  });
});

describe("tests and concerns", () => {
  it("leads with one test status and keeps the commands in Details", async () => {
    const run = reported({
      schema_version: 2,
      verification: [{ check: "uv run pytest -q", outcome: "passed", evidence: "12 passed" }],
      limitations: ["Only greet() was checked."],
      invariants: ["greet() never returns an empty greeting."],
    });
    await openRun(standardRoutes(run));
    await waitFor(() => expect(testStatus()).toHaveTextContent("1 of 1 test command failed"));
    // The commands are not on the dashboard.
    expect(screen.queryByLabelText("Observed test runs")).toBeNull();

    await userEvent.click(testStatus());
    const panel = screen.getByRole("dialog", { name: "Run details" });
    const outcome = within(panel).getByLabelText("Observed test runs");
    expect(outcome).toHaveTextContent("1 test run");
    expect(outcome).toHaveTextContent("1 failed");
    const tests = within(panel).getByRole("region", { name: "Tests and checks" });
    expect(within(tests).getByText("$ uv run pytest -q")).toBeVisible();
    // The agent's claim is shown as reported, even though it differs from what was observed,
    // and in plain text: only what ScribeRun recorded gets colour.
    const claimed = within(panel).getByRole("region", { name: "Checks reported by the agent" });
    const result = within(claimed).getByText(/^Passed/);
    expect(result).toHaveTextContent("Passed · 12 passed");
    expect(claimed.querySelector(".text-ok, .text-bad")).toBeNull();
    await userEvent.keyboard("{Escape}");

    const concerns = caveatList();
    expect(concerns).toHaveTextContent("Only greet() was checked.");
    // What the change relies on is background for Details, not something to know before trusting it.
    expect(concerns).not.toHaveTextContent("never returns an empty greeting");
    const reliance = within(await openDetails()).getByRole("region", { name: "What the change relies on" });
    expect(reliance).toHaveTextContent("greet() never returns an empty greeting.");
  });

  it("counts passing and failing test runs, and never claims a suite passed", async () => {
    const events: EventList = {
      total: 3,
      events: [
        event(1, "$ pytest -q", { tool_name: "Bash", status: "failed", detail: { exit_code: 1, test_run: true } }),
        event(2, "$ pytest -q", { tool_name: "Bash", detail: { exit_code: 0, test_run: true } }),
        event(3, "$ npm test", { tool_name: "Bash", detail: { exit_code: 0, test_run: true } }),
      ],
    };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/events`]: events }));
    // pytest failed, then passed on its next run: judged by that last run, not as a failure.
    expect(testStatus()).toHaveTextContent("2 test commands succeeded");
    const outcome = within(await openDetails()).getByLabelText("Observed test runs");
    expect(outcome).toHaveTextContent("3 test runs of 2 commands. Last run of each: 2 succeeded.");
    cleanup();
    const failing: EventList = { total: 1, events: [event(1, "$ pytest -q", { tool_name: "Bash", status: "failed", detail: { exit_code: 1, test_run: true } })] };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/events`]: failing }));
    expect(testStatus()).toHaveTextContent("1 of 1 test command failed");
    cleanup();
    const passing: EventList = { total: 1, events: [event(1, "$ pytest tests/orders -q", { tool_name: "Bash", detail: { exit_code: 0, test_run: true } })] };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/events`]: passing }));
    expect(testStatus()).toHaveTextContent("1 test command succeeded");
    expect(testStatus()).toHaveAttribute("title", expect.stringContaining("does not prove the code is correct"));
  });

  describe("failures a later run may or may not cover", () => {
    const cmd = (id: number, command: string, exit = 0) =>
      event(id, `$ ${command}`, { tool_name: "Bash", status: exit === 0 ? "ok" : "failed", detail: { exit_code: exit, test_run: true } });
    const withEvents = (...events: ActivityEvent[]) => standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/events`]: { total: events.length, events } });

    it("shows a command that could not start as that, not as a failed test", async () => {
      await openRun(withEvents(cmd(1, "timeout 240 npx vitest run e2e/a.test.js", 127)));
      expect(testStatus()).toHaveTextContent("1 of 1 test command could not run");
      expect(testStatus()).toHaveClass("test-status--warn");
      expect(testStatus()).not.toHaveTextContent("failed");
      const actions = caveatList();
      expect(actions).toHaveTextContent("A test command could not run, so its tests did not execute: timeout 240 npx vitest run e2e/a.test.js (exit 127)");
      const tests = within(await openDetails()).getByRole("region", { name: "Tests and checks" });
      expect(within(tests).getByText("Could not run · exit 127")).toBeInTheDocument();
      expect(tests).toHaveTextContent(/the shell could not start the command/);
    });

    it("does not ask for action when a later run demonstrably covers the failure, and says so in Details", async () => {
      await openRun(withEvents(cmd(1, "pytest tests/a.py", 1), cmd(2, "pytest tests")));
      expect(testStatus()).toHaveTextContent("1 test command succeeded, 1 failed earlier");
      expect(testStatus()).not.toHaveClass("test-status--bad");
      expect(screen.queryByRole("region", { name: "Caveats and limitations" })).toBeNull();
      const covered = within(await openDetails()).getByLabelText("Failures covered by a later run");
      expect(covered).toHaveTextContent("pytest tests/a.py failed; a later passing run of pytest tests runs the same tests under the same conditions.");
    });

    it("keeps a failure visible, without telling the developer what to do, when recovery is not established", async () => {
      await openRun(withEvents(cmd(1, "pytest tests/a.py", 1), cmd(2, "pytest tests/b.py")));
      expect(testStatus()).toHaveTextContent("1 of 2 test commands failed");
      expect(testStatus()).toHaveClass("test-status--bad");
      const actions = caveatList();
      expect(actions).toHaveTextContent("A test command failed and no later run is shown to cover it: pytest tests/a.py (exit 1)");
      expect(actions).not.toHaveTextContent(/Fix /);
    });

    it("does not treat a later run under other conditions as recovery", async () => {
      await openRun(
        withEvents(cmd(1, "npx vitest run e2e/viewer.browser.test.js", 1), cmd(2, "SCRIBERUN_REQUIRE_BROWSER=1 npx vitest run")),
      );
      expect(testStatus()).toHaveTextContent("1 of 2 test commands failed");
      expect(caveatList()).toHaveTextContent("no later run is shown to cover it");
    });
  });

  it("does not take a piped test command's exit 0 as passing tests", async () => {
    const piped: EventList = {
      total: 1,
      events: [event(1, "$ uv run pytest -q 2>&1 | tail -2", { tool_name: "Bash", detail: { exit_code: 0, test_run: true } })],
    };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/events`]: piped }));
    expect(testStatus()).toHaveTextContent("Test result unclear");
    expect(testStatus()).not.toHaveClass("test-status--ok");
    const tests = within(await openDetails()).getByRole("region", { name: "Tests and checks" });
    expect(within(tests).getByText("Result unclear · exit 0")).toBeInTheDocument();
    expect(tests).toHaveTextContent(/a pipe into tail or grep/);
    cleanup();
    // With the agent's claim, the claim is shown as a claim, never as observed.
    await openRun(
      standardRoutes(reported({ verification: [{ check: "uv run pytest -q", outcome: "passed", evidence: "40 passed" }] }), {
        [`/api/runs/${RUN_ID}/events`]: piped,
      }),
    );
    expect(testStatus()).toHaveTextContent("1 check reported passed");
    expect(testStatus()).toHaveAttribute("title", expect.stringContaining("not confirmed"));
  });

  it("separates a claim from an observation when no test command was seen", async () => {
    const quiet: EventList = { total: 1, events: [event(1, "Edit greeter.py")] };
    await openRun(standardRoutes(reported({ verification: [{ check: "pytest", outcome: "passed", evidence: null }] }), { [`/api/runs/${RUN_ID}/events`]: quiet }));
    expect(testStatus()).toHaveTextContent("1 check reported passed");
    expect(testStatus()).not.toHaveClass("test-status--ok");
    cleanup();
    await openRun(standardRoutes(reported({ verification: [{ check: "browser check", outcome: "unknown", evidence: null }] }), { [`/api/runs/${RUN_ID}/events`]: quiet }));
    expect(testStatus()).toHaveTextContent("Test outcome unknown");
    cleanup();
    await openRun(standardRoutes(reported(), { [`/api/runs/${RUN_ID}/events`]: quiet }));
    expect(testStatus()).toHaveTextContent("No tests run");
  });

  it("states failures and unfinished work as caveats, each labelled with its source", async () => {
    const events: EventList = {
      total: 3,
      events: [
        event(1, "$ ls missing", { tool_name: "Bash", status: "failed", detail: { exit_code: 2 } }),
        event(2, "$ uv run pytest -q", { tool_name: "Bash", status: "failed", detail: { exit_code: 1, test_run: true } }),
        event(3, "Edit greeter.py"),
      ],
    };
    const run = reported({
      task_status: "incomplete",
      verification: [
        { check: "ruff check .", outcome: "passed", evidence: null },
        { check: "npm test", outcome: "failed", evidence: "2 failed" },
        { check: "manual check in a browser", outcome: "unknown", evidence: null },
      ],
      incomplete_work: ["Docs not updated."],
    });
    await openRun(standardRoutes(run, { [`/api/runs/${RUN_ID}/events`]: events }));
    const items = within(caveatList()).getAllByRole("listitem");
    // Only what ScribeRun recorded carries a mark; the rest is the agent's report. Statements, not orders.
    expect(items.map((li) => [li.querySelector(".observed-mark")?.textContent ?? null, li.textContent?.trim()])).toEqual([
      ["Observed", "Observed A test command failed and no later run is shown to cover it: uv run pytest -q (exit 1)"],
      [null, "The agent reports the task as incomplete."],
      [null, "The agent reports this check as failed: npm test (2 failed)"],
      [null, "Not finished: Docs not updated."],
    ]);
    // None of it is a next step.
    expect(screen.queryByRole("list", { name: "Next steps" })).toBeNull();
    // A passing check is not a concern, and a failed search is routine, not a risk.
    expect(screen.getByRole("main")).not.toHaveTextContent("ruff check");
    expect(screen.getByRole("main")).not.toHaveTextContent("ls missing");
  });

  it("shows a failure the agent reports and ScribeRun saw as one concern, the agent's words after the observed fact", async () => {
    const events: EventList = {
      total: 1,
      events: [event(1, "$ /venv/bin/python -m pytest tests/integration -q -rfE", { tool_name: "Bash", status: "failed", detail: { exit_code: 1, test_run: true } })],
    };
    const run = reported({
      verification: [
        { check: "python -m pytest tests/integration -q", outcome: "failed", evidence: "1 failed: needs DB_PASSWORD" },
        { check: "npm test", outcome: "failed", evidence: "2 failed" },
      ],
    });
    await openRun(standardRoutes(run, { [`/api/runs/${RUN_ID}/events`]: events }));
    const items = within(caveatList()).getAllByRole("listitem");
    expect(items.map((li) => [li.querySelector(".observed-mark")?.textContent ?? null, li.textContent?.trim()])).toEqual([
      [
        "Observed",
        "Observed A test command failed and no later run is shown to cover it: /venv/bin/python -m pytest tests/integration -q -rfE (exit 1) The agent's report says the same: 1 failed: needs DB_PASSWORD",
      ],
      // A different check the agent reports as failed stays its own, unmarked line.
      [null, "The agent reports this check as failed: npm test (2 failed)"],
    ]);
  });

  it("shows no concerns section when there is nothing to say", async () => {
    const quiet: EventList = { total: 1, events: [event(1, "Edit greeter.py")] };
    await openRun(standardRoutes(reported(), { [`/api/runs/${RUN_ID}/events`]: quiet }));
    // With nothing to say, neither section is there at all, not even its heading.
    expect(screen.queryByRole("region", { name: "Caveats and limitations" })).toBeNull();
    expect(screen.queryByText("Caveats and limitations")).toBeNull();
    expect(screen.queryByText("Next steps")).toBeNull();
  });

  it("treats an errored run as a concern and gives the reason", async () => {
    await openRun(standardRoutes(detailOf({ state: "errored", stop_reason: "rate_limit" })));
    const concerns = caveatList();
    expect(within(concerns).getByText(/stopped because of an error \(rate_limit\)/).closest("li")).toHaveTextContent("Observed");
  });
});

// -------------------------------------------------------------------------------------------------
// Files: explanations above the diff
// -------------------------------------------------------------------------------------------------

/** Rows of the diff that are highlighted for the chosen explanation. */
const focused = (diff: HTMLElement) => [...diff.querySelectorAll(".line--focus")].map((row) => row.textContent);

describe("files view with the agent's explanations", () => {
  const run = reported({
    schema_version: 2,
    directory_notes: [{ path: "tests", role: "Unit tests.", contribution: "Covers empty names." }],
    file_notes: [
      noteOf("greeter.py", {
        role: "Builds greeting strings.",
        group: "Core",
        significance: "behavior",
        why: "Empty names produced a broken greeting.",
        logic_changes: [
          logicOf("Empty names are rejected", {
            before: "Any string was formatted into the greeting.",
            after: "An empty name raises ValueError before formatting.",
            why: "Callers could not tell bad input from a greeting.",
            consequences: "Callers that passed '' now get an exception.",
            symbols: ["greet"],
            anchors: ["raise ValueError"],
          }),
          logicOf("A trailing line is added", { significance: "supporting", anchors: ["more"] }),
          logicOf("Something the diff does not contain", { anchors: ["nothing like this"] }),
        ],
        related: [
          { path: "cli.py", how: "Calls greet() with user input." },
          { path: "tests/test_greeter.py", how: "Tests the new branch." },
          { path: "docs/usage.md", how: "Documents greet()." },
        ],
        review: "Check every caller handles ValueError.",
      }),
      noteOf("tests/test_greeter.py", {
        role: "Unit tests for greeter.",
        group: "Tests",
        significance: "supporting",
        related: [{ path: "greeter.py", how: "Exercises greet('')." }],
      }),
      noteOf("old/legacy.py", { role: "Old formatter.", group: "Core", significance: "cosmetic", change: "Removed dead code." }),
      noteOf("docs/usage.md", { role: "Usage guide.", group: "Docs" }),
    ],
    context_files: [{ path: "cli.py", role: "Command-line entry point.", relevance: "Calls greet() with user input." }],
    review_guide: {
      items: [
        { title: "Callers now get an exception", why: "Behavior change.", check: "Callers handle ValueError.", path: "greeter.py", symbol: "greet", high: true },
      ],
      start_here: [],
      next_actions: [],
    },
  });

  const explanation = () => screen.getByRole("region", { name: "Agent's explanation of this file" });
  const logicList = () => screen.getByRole("list", { name: "Logic changes" });
  const toggleOf = (title: string) => within(logicList()).getByRole("button", { name: new RegExp(`^${title}`) });
  const item = (title: string) => toggleOf(title).closest("li")!;
  const activeTitles = () => [...logicList().querySelectorAll(".logic__item--active .logic__title")].map((e) => e.textContent);
  /** The diff, once every linked explanation has its marker in it. */
  async function linkedDiff(markers = 2) {
    const diff = await screen.findByRole("group", { name: "Diff of greeter.py" });
    await waitFor(() => expect(within(diff).getAllByRole("button", { name: /Show explanation/ })).toHaveLength(markers));
    return diff;
  }

  it("lists every file as a folder tree, with the agent's groups on request", async () => {
    await openRun(standardRoutes(run), "files");
    const explorer = screen.getByRole("navigation", { name: "Changed files" });
    const regions = () => within(explorer).getAllByRole("region").map((g) => g.getAttribute("aria-label"));
    // The observed changes come first; report-only and context files are kept apart.
    expect(regions()).toEqual(["Changed in this run", "Not changed in this run", "Read for context"]);
    // The view opens on the first file that changes behavior, by the agent's account.
    const all = within(explorer).getByRole("region", { name: "Changed in this run" });
    expect(all).toHaveTextContent(/^Changed in this run 3/);
    expect(within(all).getByTitle("greeter.py")).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("article", { name: "File greeter.py" })).toBeInTheDocument();
    // The folder tree, as observed, with the agent's note on a folder.
    expect(within(all).getByRole("button", { name: /^tests\// })).toHaveTextContent("tests/Unit tests.");
    // A file the agent explains but ScribeRun saw no change to is not mixed into the changed files.
    expect(within(all).queryByRole("button", { name: /usage\.md/ })).toBeNull();
    const reportOnly = within(explorer).getByRole("region", { name: "Not changed in this run" });
    const fold = within(reportOnly).getByRole("button", { name: /^Not changed in this run/ });
    expect(fold).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(fold);
    expect(within(reportOnly).getByRole("button", { name: /usage\.md/ })).toHaveAccessibleName(/^Not changed in this run/);
    // The agent calling a file cosmetic does not quieten it: that is the agent's judgement.
    expect(within(all).getByRole("button", { name: /legacy\.py/ }).className).toBe("tree__file");

    // Folders or the agent's functional groups, chosen with a two-way switch.
    const arrange = within(explorer).getByRole("group", { name: "Arrange files" });
    expect(within(arrange).getByRole("button", { name: "Folders" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(arrange).getByRole("button", { name: "By function" }));
    expect(within(arrange).getByRole("button", { name: "By function" })).toHaveAttribute("aria-pressed", "true");
    expect(regions()).toEqual(["Core", "Tests", "Not changed in this run", "Read for context"]);
    expect(within(within(explorer).getByRole("region", { name: "Core" })).getByTitle("greeter.py")).toBeInTheDocument();
    await userEvent.click(within(arrange).getByRole("button", { name: "Folders" }));
    expect(within(explorer).queryByRole("region", { name: "Core" })).toBeNull();
  });

  it("keeps every changed file in both views, listing the ones the agent did not group", async () => {
    const partly = structuredClone(run);
    partly.report!.file_notes = partly.report!.file_notes.filter((note) => note.path !== "tests/test_greeter.py");
    await openRun(standardRoutes(partly), "files");
    const explorer = screen.getByRole("navigation", { name: "Changed files" });
    const changedFiles = () => [...explorer.querySelectorAll(".tree__file:not(.tree__file--context)")].map((b) => b.getAttribute("title"));
    const inFolders = changedFiles();
    await userEvent.click(within(explorer).getByRole("button", { name: "By function" }));
    expect(within(explorer).getByRole("region", { name: "Not grouped" })).toHaveTextContent("test_greeter.py");
    expect(changedFiles().sort()).toEqual(inFolders.sort());
    expect(within(explorer).getByRole("button", { name: "About these groups" })).toBeInTheDocument();
  });

  it("puts the file list in the sidebar, under the run's views", async () => {
    await openRun(standardRoutes(run), "files");
    const explorer = screen.getByRole("navigation", { name: "Changed files" });
    expect(explorer.closest(".sidebar")).not.toBeNull();
    expect(explorer.closest("main")).toBeNull();
  });

  it("hides and shows the whole explanation with one control, and remembers the choice", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    const toggle = () => screen.getByRole("button", { name: /^Explanation/ });
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("region", { name: "Agent's explanation of this file" })).toBeInTheDocument();
    await userEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Agent's explanation of this file" })).toBeNull();
    // The file's header and its diff stay.
    expect(screen.getByRole("heading", { level: 2, name: "greeter.py" })).toBeInTheDocument();
    expect(await screen.findByRole("group", { name: "Diff of greeter.py" })).toBeInTheDocument();
    expect(window.localStorage.getItem("scriberun:explanation")).toBe("hidden");
    // Moving to another file keeps it hidden; e brings it back.
    await userEvent.keyboard("{ArrowLeft}");
    await screen.findByRole("article", { name: "File tests/test_greeter.py" });
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    await userEvent.keyboard("e");
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    window.localStorage.clear();
  });

  it("offers a way back to the explanation once the reader is well into the diff", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    const diffSection = screen.getByRole("region", { name: "Observed diff" });
    expect(screen.queryByRole("button", { name: "Back to explanation" })).toBeNull();
    vi.spyOn(diffSection, "getBoundingClientRect").mockReturnValue({ top: -2000 } as DOMRect);
    window.dispatchEvent(new Event("scroll"));
    const back = await screen.findByRole("button", { name: "Back to explanation" });
    const explain = screen.getByRole("region", { name: "Explanation" });
    const scroll = vi.fn();
    explain.scrollIntoView = scroll;
    await userEvent.click(back);
    expect(scroll).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Explanation/ })).toHaveFocus();
  });

  it("explains every file in the same order, the essentials visible without a click", async () => {
    const withChange = structuredClone(run);
    withChange.report!.file_notes[0].change = "greet() rejects empty names.";
    await openRun(standardRoutes(withChange), "files", "?file=greeter.py");
    const pane = screen.getByRole("article", { name: "File greeter.py" });
    // The header: the name, then the full path and what ScribeRun observed.
    expect(within(pane).getByRole("heading", { level: 2, name: "greeter.py" })).toBeInTheDocument();
    expect(pane.querySelector(".file__meta")).toHaveTextContent("greeter.pyModified+2 −1");
    const region = explanation();
    // No extra labels: the sections speak for themselves (the region still says whose explanation it is).
    expect(within(region).queryByText("Agent")).toBeNull();
    expect(within(region).queryByRole("heading", { name: "Explanation" })).toBeNull();
    // Full-width sections under their headings, always in this order. Concerns are not repeated here.
    const headings = within(region).getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(["What this file does", "What changed", "Why", "Logic changes", "What to check", "Related files"]);
    expect(region).not.toHaveTextContent("Watch for");
    expect(region).not.toHaveTextContent("Callers now get an exception");
    const part = (name: string) => within(region).getByRole("region", { name });
    expect(part("What this file does")).toHaveTextContent("Builds greeting strings.");
    expect(part("What changed")).toHaveTextContent("greet() rejects empty names.");
    expect(part("Why")).toHaveTextContent("Empty names produced a broken greeting.");
    expect(part("What to check")).toHaveTextContent("Check every caller handles ValueError.");

    // A change to behavior is open on arrival: before and after side by side.
    const first = item("Empty names are rejected");
    expect(toggleOf("Empty names are rejected")).toHaveAttribute("aria-expanded", "true");
    expect(within(first).getByText("Any string was formatted into the greeting.")).toBeVisible();
    expect(first.querySelector(".logic__compare")).toHaveTextContent(
      "BeforeAny string was formatted into the greeting.AfterAn empty name raises ValueError before formatting.",
    );
    expect(first).toHaveTextContent("Why: Callers could not tell bad input from a greeting.");
    // The header holds the title and its one action; no line number or function name.
    const head = first.querySelector(".logic__head")!;
    expect(head.querySelector("code")).toBeNull();
    expect(head).not.toHaveTextContent(/Line \d/);
    // A supporting change says so and stays one line until opened, with its chevron.
    const supporting = toggleOf("A trailing line is added");
    expect(supporting).toHaveTextContent("Supporting");
    expect(supporting).toHaveAttribute("aria-expanded", "false");
    expect(supporting.querySelector(".chevron")).not.toBeNull();
    await userEvent.click(supporting);
    expect(supporting).toHaveAttribute("aria-expanded", "true");

    // The diff under its own heading, without a source label.
    const observed = within(pane).getByRole("region", { name: "Observed diff" });
    expect(within(observed).getByRole("heading", { name: "Code diff" })).toBeInTheDocument();
    expect(within(observed).queryByText("Observed")).toBeNull();
    expect(await within(observed).findByRole("group", { name: "Diff of greeter.py" })).toBeInTheDocument();
  });

  it("shows the effect on behavior and the code responsible in each logic change", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    const first = item("Empty names are rejected");
    expect(first).toHaveTextContent("Effect: Callers that passed '' now get an exception.");
    expect(first).toHaveTextContent("Code: greet");
    expect(first.querySelector(".logic__meta code")).toHaveTextContent("greet");
    // A change that says nothing about effect or code shows neither label.
    await userEvent.click(toggleOf("A trailing line is added"));
    expect(item("A trailing line is added")).not.toHaveTextContent("Effect:");
    expect(item("A trailing line is added")).not.toHaveTextContent("Code:");
  });

  it("lists a larger file's main responsibilities as bullets, with the code names as code", async () => {
    const listed = structuredClone(run);
    listed.report!.file_notes[0].role = "Reads events from the topic (`consume_events()`)\nSkips events it already handled (`is_duplicate()`)";
    await openRun(standardRoutes(listed), "files", "?file=greeter.py");
    const part = within(explanation()).getByRole("region", { name: "What this file does" });
    const bullets = part.querySelectorAll("li");
    expect(bullets).toHaveLength(2);
    expect(bullets[0]).toHaveTextContent("Reads events from the topic (consume_events())");
    expect(bullets[0].querySelector("code")).toHaveTextContent("consume_events()");
  });

  it("says each thing once: a part that repeats an earlier one is left out", async () => {
    const repeated = structuredClone(run);
    const note = repeated.report!.file_notes[0];
    note.role = "Builds greeting strings.";
    note.change = "Builds greeting strings.";
    note.why = "Builds greeting strings";
    note.review = "Callers that passed '' now get an exception.";
    await openRun(standardRoutes(repeated), "files", "?file=greeter.py");
    const headings = within(explanation()).getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    // Neither the change nor the reason adds anything to the responsibility, and the check is already the effect.
    expect(headings).toEqual(["What this file does", "Logic changes", "Related files"]);
    // The effect itself is still shown where it belongs.
    expect(item("Empty names are rejected")).toHaveTextContent("Effect: Callers that passed '' now get an exception.");
  });

  it("relates a file only to files it really works with, never to files that merely share an operation", async () => {
    const shared = structuredClone(run);
    shared.report!.operations = [
      { id: "op-1", title: "Greet a user", summary: "s", why: null, trigger: null, before: [], after: [], flow: [], node_ids: [], paths: ["greeter.py", "old/legacy.py"], uncertainties: [] },
    ];
    await openRun(standardRoutes(shared), "files", "?file=greeter.py");
    const related = within(explanation()).getByRole("list", { name: "Related files" });
    expect(within(related).getAllByRole("button").map((b) => b.textContent)).toEqual(["cli.py", "test_greeter.py", "usage.md"]);
    expect(related).not.toHaveTextContent("legacy.py");
  });

  it("collapses and expands every logic change from the heading, its label following the state", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    const changes = within(explanation()).getByRole("region", { name: "Logic changes" });
    const toggles = () => within(logicList()).getAllByRole("button", { name: /^(?!Show in diff)/ });
    const states = () => toggles().map((b) => b.getAttribute("aria-expanded"));
    // Behavior changes open on arrival, so the control offers to collapse.
    expect(states()).toEqual(["true", "false", "true"]);
    const control = within(changes).getByRole("button", { name: "Collapse all" });
    await userEvent.click(control);
    expect(states()).toEqual(["false", "false", "false"]);
    expect(control).toHaveTextContent("Expand all");
    await userEvent.click(control);
    expect(states()).toEqual(["true", "true", "true"]);
    expect(control).toHaveTextContent("Collapse all");
    // Opening one change after collapsing all makes the control offer to collapse again.
    await userEvent.click(control);
    await userEvent.click(toggleOf("A trailing line is added"));
    expect(control).toHaveTextContent("Collapse all");
  });

  it("splits a list at semicolons, but not inside parentheses or backticks", () => {
    expect(listItems("Creates the tables (`payments`, `outbox`; `users` is legacy) and their indexes; applied by hand")).toEqual([
      "Creates the tables (`payments`, `outbox`; `users` is legacy) and their indexes",
      "Applied by hand",
    ]);
    expect(listItems("Runs `a; b` once")).toEqual(["Runs `a; b` once"]);
    expect(listItems("Adds a check (and a test; see below)")).toEqual(["Adds a check (and a test; see below)"]);
  });

  it("lists several changes as bullets and shows backticked names as code", async () => {
    const listed = structuredClone(run);
    listed.report!.file_notes[0].change = "Rejects empty names in `greet()`; adds a test; updates the docs.";
    await openRun(standardRoutes(listed), "files", "?file=greeter.py");
    const changed = within(explanation()).getByRole("region", { name: "What changed" });
    const bullets = within(changed).getAllByRole("listitem").map((li) => li.textContent);
    expect(bullets).toEqual(["Rejects empty names in greet()", "Adds a test", "Updates the docs"]);
    const code = within(changed).getByText("greet()");
    expect(code.tagName).toBe("CODE");
    // One statement stays a sentence.
    expect(within(within(explanation()).getByRole("region", { name: "Why" })).queryByRole("list")).toBeNull();
  });

  it("labels a new file's change as what it does, and a removed file's role in the past", async () => {
    const added = structuredClone(run);
    added.report!.file_notes[1].logic_changes = [logicOf("Covers empty names", { before: "n/a", after: "Asserts greet('') raises." })];
    await openRun(standardRoutes(added), "files", "?file=tests%2Ftest_greeter.py");
    expect(item("Covers empty names")).toHaveTextContent("Asserts greet('') raises.");
    expect(item("Covers empty names")).not.toHaveTextContent("Before");
    await userEvent.click(screen.getByRole("button", { name: /legacy\.py/ }));
    await screen.findByRole("article", { name: "File old/legacy.py" });
    expect(within(explanation()).getByRole("region", { name: "What this file did" })).toHaveTextContent("Old formatter.");
  });

  it("highlights exactly the lines an explanation's snippet matches, and only when asked", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    const diff = await linkedDiff();
    expect(focused(diff)).toEqual([]);

    // Closing and opening an explanation moves nothing.
    const toggle = toggleOf("Empty names are rejected");
    await userEvent.click(toggle);
    await userEvent.click(toggle);
    expect(focused(diff)).toEqual([]);
    // "Show in diff" is the one action; the line it starts at is in its accessible name only.
    const first = item("Empty names are rejected");
    const show = within(first).getByRole("button", { name: /^Show in diff: Empty names are rejected, line \d+$/ });
    expect(show).toHaveTextContent("Show in diff");
    await userEvent.click(show);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(activeTitles()).toEqual(["Empty names are rejected"]);
    expect(focused(diff)).toHaveLength(1);
    expect(focused(diff)[0]).toContain("raise ValueError");
    expect(focused(diff)[0]).not.toContain("more");

    // The gutter marker of the second explanation leads back to it, opened.
    await userEvent.click(within(diff).getByRole("button", { name: "Show explanation 2" }));
    expect(activeTitles()).toEqual(["A trailing line is added"]);
    expect(toggleOf("A trailing line is added")).toHaveAttribute("aria-expanded", "true");
    expect(focused(diff)).toHaveLength(1);
    expect(focused(diff)[0]).toContain("more");
  });

  it("moves through the linked explanations with n, skipping the ones it cannot place", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    await linkedDiff();
    await userEvent.keyboard("n");
    expect(activeTitles()).toEqual(["Empty names are rejected"]);
    await userEvent.keyboard("n");
    expect(activeTitles()).toEqual(["A trailing line is added"]);
    await userEvent.keyboard("n");
    expect(activeTitles()).toEqual(["Empty names are rejected"]);
  });

  it("keeps an explanation it cannot find in the diff, says so and highlights nothing", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    const diff = await linkedDiff();
    const missing = item("Something the diff does not contain");
    expect(within(missing).getByText("Not found in the diff")).toBeVisible();
    expect(within(missing).queryByRole("button", { name: /Show in diff/ })).toBeNull();
    expect(diff.textContent).toContain("raise ValueError"); // the diff itself is still there
  });

  it("does not highlight an arbitrary place when a snippet matches several sections", async () => {
    const twice =
      "--- a/greeter.py\n+++ b/greeter.py\n@@ -1,1 +1,2 @@ def a():\n def a():\n+    retry(send)\n@@ -20,1 +21,2 @@ def b():\n def b():\n+    retry(send)\n";
    const ambiguous = structuredClone(run);
    ambiguous.report!.file_notes[0].logic_changes = [logicOf("Retries are added", { anchors: ["retry(send)"] })];
    await openRun(standardRoutes(ambiguous, { [diffUrl("greeter.py")]: diffOf("greeter.py", twice) }), "files", "?file=greeter.py");
    const diff = await screen.findByRole("group", { name: "Diff of greeter.py" });
    const retries = item("Retries are added");
    expect(await within(retries).findByText("In 2 places in the diff")).toBeVisible();
    expect(within(retries).queryByRole("button", { name: /Show in diff/ })).toBeNull();
    await userEvent.keyboard("n");
    expect(focused(diff)).toEqual([]);
    expect(within(diff).queryByRole("button", { name: /Show explanation/ })).toBeNull();
  });

  it("shows the diff side by side by default, inline on request, and remembers the choice", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    const diff = await screen.findByRole("group", { name: "Diff of greeter.py" });
    const layout = screen.getByRole("group", { name: "Diff layout (s)" });
    expect(within(layout).getByRole("button", { name: "Side by side" })).toHaveAttribute("aria-pressed", "true");
    // The removed line sits opposite the line that replaced it.
    const paired = [...diff.querySelectorAll(".line--split")].find((row) => row.textContent!.includes("return n"))!;
    expect(paired.querySelector(".line__text.cell--del")).toHaveTextContent("return n");
    expect(paired.querySelector(".line__text.cell--add")!.textContent).toBe("    if not n:");
    // A section that only adds lines stays inline: one side would be empty.
    const tables = [...diff.querySelectorAll("table")].map((table) => table.className);
    expect(tables).toEqual(["lines lines--split", "lines lines--unified"]);

    await userEvent.click(within(layout).getByRole("button", { name: "Inline" }));
    expect(diff.querySelector(".line--add")!.textContent).toBe("2+    if not n:"); // new line number, marker, text
    expect(diff.querySelector(".line--del")!.textContent).toBe("2-    return n");
    expect(window.localStorage.getItem("scriberun:diff-layout")).toBe("unified");
    await userEvent.keyboard("s");
    expect(within(layout).getByRole("button", { name: "Side by side" })).toHaveAttribute("aria-pressed", "true");
    window.localStorage.clear();
  });

  it("shows new files inline, since one side would be empty", async () => {
    await openRun(standardRoutes(run), "files", "?file=tests%2Ftest_greeter.py");
    const diff = await screen.findByRole("group", { name: "Diff of tests/test_greeter.py" });
    expect(screen.getByText("New file, shown inline")).toBeInTheDocument();
    expect(diff.querySelector(".line--split")).toBeNull();
  });

  it("says which related files changed in this run and opens them", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    // Visible without a click; only a file that did not change in this run says so.
    const list = screen.getByRole("list", { name: "Related files" });
    expect(within(list).getAllByRole("listitem").map((row) => row.textContent)).toEqual([
      "Usescli.pyCalls greet() with user input. (read, not changed)",
      "Usestest_greeter.pyTests the new branch.",
      // Explained by the agent, but ScribeRun saw no change to it.
      "Usesusage.mdDocuments greet(). (not changed in this run)",
    ]);
    // The file name is the link; the relationship is plain text beside it.
    await userEvent.click(within(list).getByRole("button", { name: "test_greeter.py" }));
    const tests = await screen.findByRole("article", { name: "File tests/test_greeter.py" });
    expect(within(tests).getByRole("list", { name: "Related files" })).toHaveTextContent("Usesgreeter.pyExercises greet('').");
  });

  it("describes an unchanged context file without showing or implying its contents", async () => {
    const fetchMock = await openRun(standardRoutes(run), "files", "?file=cli.py");
    const pane = screen.getByRole("article", { name: "Context file cli.py" });
    expect(pane).toHaveTextContent("Not changed in this run");
    expect(pane).toHaveTextContent("Command-line entry point.");
    expect(within(pane).getByRole("region", { name: "Why it matters here" })).toHaveTextContent("Calls greet() with user input.");
    expect(pane).toHaveTextContent("as Claude read it during the task");
    expect(pane).toHaveTextContent("it may have changed since");
    expect(within(pane).getByRole("list", { name: "Related files" })).toHaveTextContent("Used bygreeter.py");
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("path=cli.py"))).toBe(false);
  });

  it("treats a file the agent calls cosmetic like any other, and keeps a removed file's lines until asked", async () => {
    const cosmetic = structuredClone(run);
    cosmetic.report!.file_notes[2].logic_changes = [logicOf("Rename a variable", { significance: "cosmetic" })];
    await openRun(standardRoutes(cosmetic), "files", "?file=old%2Flegacy.py");
    const pane = screen.getByRole("article", { name: "File old/legacy.py" });
    expect(explanation()).toHaveTextContent("Old formatter.");
    // Its logic change is listed like any other, labelled with the agent's word for it, one line until opened.
    const rename = toggleOf("Rename a variable");
    expect(rename).toHaveTextContent("Cosmetic");
    expect(rename).toHaveAttribute("aria-expanded", "false");

    // A removed file is a wall of red: it is summarised until asked for.
    expect(await within(pane).findByText(/8 lines removed\./)).toBeInTheDocument();
    expect(within(pane).queryByRole("group", { name: "Diff of old/legacy.py" })).toBeNull();
    await userEvent.click(within(pane).getByRole("button", { name: "Show them" }));
    expect(within(pane).getByRole("group", { name: "Diff of old/legacy.py" })).toHaveTextContent("gone");
  });

  it("counts and steps through only the files this run changed", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    const pane = screen.getByRole("article", { name: "File greeter.py" });
    // Three observed files, although the report also explains docs/usage.md.
    expect(within(pane).getByText(/of 3$/)).toBeInTheDocument();
    expect(tab("Files")).toHaveTextContent("Files3");
  });

  it("links a file explained but not changed here to the earlier run of the session that captured it", async () => {
    const EARLIER = "44444444-4444-4444-8444-444444444444";
    const resumed = { ...run, created_at: "2026-11-12T10:00:00Z", session_id: "s1" };
    await openRun(
      standardRoutes(resumed, {
        "/api/runs": [
          summaryOf({ state: "stopped", report_status: "received" }),
          summaryOf({
            run_id: EARLIER,
            state: "interrupted",
            created_at: "2026-11-12T09:00:00Z",
            files_changed: 2,
            prompt_excerpt: "Write the usage guide",
          }),
          // Another session's run never counts, even when it changed the same file.
          summaryOf({ run_id: "33333333-3333-4333-8333-333333333333", session_id: "other", created_at: "2026-11-12T09:30:00Z" }),
        ],
        [`/api/runs/${EARLIER}/files`]: fileList([file("docs/usage.md"), file("greeter.py")]),
      }),
      "files",
      "?file=docs%2Fusage.md",
    );
    const pane = screen.getByRole("article", { name: "File docs/usage.md" });
    const link = await within(pane).findByRole("link", { name: "Write the usage guide" });
    expect(link).toHaveAttribute("href", `#/runs/${EARLIER}/files?file=docs%2Fusage.md`);
    expect(pane).toHaveTextContent("This run did not change this file. Its captured diff is in an earlier run of this session, which was interrupted");
    // The open file sits in the report-only group, which opens to show it.
    const group = screen.getByRole("region", { name: "Not changed in this run" });
    expect(within(group).getByTitle("docs/usage.md")).toHaveAttribute("aria-current", "true");
  });

  it("does not credit an earlier run without stored capture data for the file", async () => {
    const EARLIER = "44444444-4444-4444-8444-444444444444";
    await openRun(
      standardRoutes(run, {
        "/api/runs": [
          summaryOf({ state: "stopped", report_status: "received" }),
          summaryOf({ run_id: EARLIER, state: "interrupted", created_at: "2026-11-12T09:00:00Z", files_changed: 1 }),
        ],
        [`/api/runs/${EARLIER}/files`]: fileList([file("greeter.py")]),
      }),
      "files",
      "?file=docs%2Fusage.md",
    );
    const pane = screen.getByRole("article", { name: "File docs/usage.md" });
    await waitFor(() =>
      expect(pane).toHaveTextContent("The agent's report explains this file, but no change to it was captured in this run"),
    );
    expect(within(pane).queryByRole("link", { name: /usage/ })).toBeNull();
  });

  it("says so when a file has no explanation or no observed change", async () => {
    const bare = structuredClone(run);
    bare.report!.file_notes = bare.report!.file_notes.filter((note) => note.path !== "old/legacy.py");
    await openRun(standardRoutes(bare), "files", "?file=old%2Flegacy.py");
    expect(screen.getByRole("article", { name: "File old/legacy.py" })).toHaveTextContent(
      "The agent's report does not explain this file.",
    );
    await userEvent.click(screen.getByRole("button", { name: /^Not changed in this run/ }));
    await userEvent.click(screen.getByRole("button", { name: /usage\.md/ }));
    const pane = await screen.findByRole("article", { name: "File docs/usage.md" });
    expect(pane).toHaveTextContent("Usage guide.");
    expect(pane).toHaveTextContent("Not changed in this run");
    expect(pane).toHaveTextContent(
      "The agent's report explains this file, but no change to it was captured in this run, so there is no diff.",
    );
  });

  it("explains a file from an older report through its components, found by name", async () => {
    const older = reported({
      nodes: [
        nodeOf("node-greet", { name: "greet", behavior_change: "Rejects empty names.", paths: ["greeter.py"], symbol: "greet" }),
        nodeOf("node-mod", { name: "greeter", kind: "module", behavior_change: "unchanged", paths: ["greeter.py"] }),
      ],
    });
    await openRun(standardRoutes(older), "files", "?file=greeter.py");
    expect(within(logicList()).getAllByRole("listitem")).toHaveLength(1);
    expect(logicList()).toHaveTextContent("Rejects empty names.");
    await linkedDiff(1);
    expect(within(logicList()).getByRole("button", { name: /^Show in diff: greet, line \d+$/ })).toBeVisible();
    expect(screen.getByText("From the components this older report describes.")).toBeInTheDocument();
  });
});

describe("before and after across files", () => {
  const run = reported({
    schema_version: 2,
    nodes: [
      nodeOf("cli", { name: "main", paths: ["cli.py"] }),
      nodeOf("greet", { name: "greet", paths: ["greeter.py"] }),
      nodeOf("check", { name: "check_name", paths: ["greeter.py"] }),
    ],
    behavior_changes: [
      changeOf("change-1", {
        title: "Empty names are rejected",
        interactions: [
          { source: "cli", target: "greet", action: "calls greet(name)", phase: "both" },
          { source: "greet", target: "greet", action: "formats the name unchecked", phase: "before" },
          { source: "greet", target: "check", action: "passes the name", phase: "after" },
          { source: "check", target: "greet", action: "raises ValueError", phase: "after" },
        ],
      }),
      changeOf("change-2", { title: "Steps only", before_steps: ["a"], after_steps: ["a", "b"] }),
    ],
  });

  it("opens a former Behavior link on the change's file", async () => {
    await openRun(standardRoutes(run), "behavior", "?change=change-1");
    expect(tab("Files")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("article", { name: "File greeter.py" })).toBeInTheDocument();
  });

  it("shows no link to a behavioral change in the file's explanation", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    expect(screen.queryByRole("region", { name: "Part of a behavioral change" })).toBeNull();
    expect(screen.queryByText(/behavioral change/i)).toBeNull();
  });
});

describe("system impact on the overview", () => {
  const op = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    title: `Operation ${id}`,
    summary: `What changed in ${id}.`,
    why: null,
    trigger: null,
    before: [],
    after: [],
    flow: [],
    node_ids: [],
    paths: [],
    uncertainties: [],
    ...extra,
  });
  const run = reported({
    schema_version: 3,
    nodes: [nodeOf("check", { name: "check_name", paths: ["greeter.py"] })],
    operations: [op("greet", { before: ["formats any name"], after: ["checks the name"], paths: ["greeter.py"] }), op("cleanup", { status: "removed", paths: ["old/legacy.py"] })],
    impacts: [
      { category: "api", summary: "greet() can raise ValueError.\nIt rejects an empty name.", implication: "Callers must handle it.", high: false, operation_ids: [], node_ids: ["check"], paths: ["greeter.py"] },
      { category: "business_logic", summary: "No greeting for empty names.", high: true, operation_ids: ["greet"], node_ids: [], paths: [] },
    ],
  });

  const areaOf = (name: string) => screen.getByRole("heading", { name, level: 3 }).closest("li")!;

  it("shows no behavioral changes: no section, no steps, no before and after", async () => {
    await openRun(standardRoutes(run));
    expect(screen.queryByRole("region", { name: "Behavioral changes" })).toBeNull();
    expect(screen.queryByText("Operation greet")).toBeNull();
    expect(screen.queryByText("formats any name")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Before" })).toBeNull();
  });

  it("lists each area in the agent's order, as short points with the implication, and no risk labels", async () => {
    await openRun(standardRoutes(run));
    const region = screen.getByRole("region", { name: "System impact" });
    expect(within(region).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["API", "Business logic"]);
    const points = within(within(areaOf("API")).getByRole("list", { name: "API: what changed" })).getAllByRole("listitem");
    expect(points.map((li) => li.textContent)).toEqual(["greet() can raise ValueError", "It rejects an empty name", "Callers must handle it"]);
    expect(region).not.toHaveTextContent(/risk|reach/i);
    expect(within(region).queryByRole("button")).toBeNull();
  });

  it("links the files each area touches, from its paths, components and operations", async () => {
    await openRun(standardRoutes(run));
    expect(within(areaOf("API")).getByRole("link", { name: "greeter.py" })).toHaveAttribute("href", `#/runs/${RUN_ID}/files?file=greeter.py`);
    // Through its operation.
    expect(within(areaOf("Business logic")).getByRole("link", { name: "greeter.py" })).toHaveAttribute("href", `#/runs/${RUN_ID}/files?file=greeter.py`);
    await userEvent.click(within(areaOf("API")).getByRole("link", { name: "greeter.py" }));
    expect(await screen.findByRole("article", { name: "File greeter.py" })).toBeInTheDocument();
  });

  it("marks a linked file this run did not change", async () => {
    const elsewhere = reported({
      ...run.report!,
      impacts: [{ category: "api", summary: "s", high: false, operation_ids: [], node_ids: [], paths: ["greeter.py", "lib/other.py"] }],
    });
    await openRun(standardRoutes(elsewhere));
    const link = within(screen.getByRole("list", { name: "Files for API" })).getByRole("link", { name: /other\.py/ });
    expect(link).toHaveClass("file-link--elsewhere");
    expect(link).toHaveAccessibleName(/other\.py\s*, not changed in this run/);
  });

  it("leaves the section out for a report without impacts", async () => {
    await openRun(standardRoutes(reported()));
    expect(screen.queryByRole("region", { name: "System impact" })).toBeNull();
  });
});

describe("sidebar", () => {
  afterEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
  });

  it("stays in place on the run list, offering the way back to all runs", async () => {
    mockApi({ "/api/runs": [summaryOf()] });
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Runs" });
    const primary = screen.getByRole("navigation", { name: "Primary" });
    expect(within(primary).getByRole("link", { name: "Runs" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("navigation", { name: "Run views" })).toBeNull();
    expect(screen.getByRole("button", { name: /Keyboard shortcuts/ })).toBeInTheDocument();
  });

  it("lists the two views of a run in the sidebar, without repeating the repository", async () => {
    await openRun();
    const views = screen.getByRole("navigation", { name: "Run views" });
    expect(screen.getByRole("banner")).toContainElement(views);
    expect(views).not.toHaveTextContent("sample-repo");
    expect(within(views).getAllByRole("link").map((a) => a.querySelector(".sidenav__text")?.textContent)).toEqual([
      "Overview",
      "Files",
    ]);
    await userEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("link", { name: "Runs" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Runs" })).toBeInTheDocument();
  });

  it("opens the shortcuts from the keyboard icon in the content's top-right corner too", async () => {
    await openRun();
    const button = screen.getByRole("button", { name: "Keyboard shortcuts" });
    // In the workspace, not the sidebar; an icon with a tooltip that names the key.
    expect(screen.getByRole("main")).toContainElement(button);
    expect(screen.getByRole("banner")).not.toContainElement(button);
    expect(button).toHaveAttribute("title", "Keyboard shortcuts (?)");
    expect(button.querySelector("svg")).not.toBeNull();
    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
  });

  it("switches between light and dark and remembers the choice", async () => {
    await openRun();
    const theme = screen.getByRole("group", { name: "Theme" });
    // Still at the bottom of the sidebar, each option with its icon.
    expect(screen.getByRole("banner")).toContainElement(theme);
    for (const name of ["Light", "Dark"]) expect(within(theme).getByRole("button", { name }).querySelector("svg")).not.toBeNull();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(within(theme).getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(within(theme).getByRole("button", { name: "Light" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("scriberun:theme")).toBe("light");
    cleanup();
    await openRun();
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("can be widened on wide screens, from the keyboard too, and remembers the width", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("min-width") }));
    await openRun();
    const handle = screen.getByRole("separator", { name: "Resize sidebar" });
    expect(handle).toHaveAttribute("aria-valuenow", "288");
    handle.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(handle).toHaveAttribute("aria-valuenow", "320");
    expect(document.querySelector<HTMLElement>(".app")!.style.getPropertyValue("--sidebar-w")).toBe("320px");
    expect(window.localStorage.getItem("scriberun:sidebar-width")).toBe("320");
    await userEvent.dblClick(handle);
    expect(handle).toHaveAttribute("aria-valuenow", "288");
    expect(window.localStorage.getItem("scriberun:sidebar-width")).toBeNull();
  });

  it("follows the system preference until a choice is made", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("light") }));
    await openRun();
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem("scriberun:theme")).toBeNull();
  });
});

describe("live updates", () => {
  it("shows new activity without a reload while the run is running", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let calls = 0;
    const growing = () => {
      calls += 1;
      return calls === 1
        ? { total: 1, events: [event(1, "Read greeter.py", { tool_name: "Read" })] }
        : { total: 2, events: [event(1, "Read greeter.py", { tool_name: "Read" }), event(2, "Edit greeter.py")] };
    };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/events`]: growing }));
    const latest = screen.getByRole("region", { name: "Latest activity" });
    expect(await within(latest).findByText("Read greeter.py")).toBeInTheDocument();
    expect(within(latest).queryByText("Edit greeter.py")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await within(latest).findByText("Edit greeter.py")).toBeInTheDocument();
  });

  it("shows newly changed files without a reload while the run is running", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let calls = 0;
    const growing = () => {
      calls += 1;
      return fileList(calls === 1 ? [file("greeter.py")] : [file("greeter.py"), file("new_module.py", { change_type: "added" })]);
    };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/files`]: growing }), "files");
    expect(screen.queryByRole("button", { name: /new_module\.py/ })).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByRole("button", { name: /new_module\.py/ })).toBeInTheDocument();
    // The file being read stays selected while the list grows.
    expect(screen.getByRole("button", { name: /^Modified greeter\.py/ })).toHaveAttribute("aria-current", "true");
  });

  it("stops polling activity and files once the run is no longer running", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = await openRun(standardRoutes(detailOf({ state: "stopped" })));
    const countOf = (suffix: string) => fetchMock.mock.calls.filter(([u]) => String(u).endsWith(suffix)).length;
    await waitFor(() => expect(countOf("/events")).toBeGreaterThan(0));
    const before = { events: countOf("/events"), files: countOf("/files") };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    expect(countOf("/events")).toBe(before.events);
    expect(countOf("/files")).toBe(before.files);
  });

  it("picks up the final state and a late report when a running run stops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let polls = 0;
    const run = () => {
      polls += 1;
      return polls < 2 ? detailOf() : reported();
    };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}`]: run }));
    const meta = screen.getByLabelText("Run status");
    expect(within(meta).getByText("Running")).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    await waitFor(() => expect(within(meta).getByText("Completed")).toBeInTheDocument());
    expect(within(meta).queryByText("Running")).toBeNull();
    expect(screen.getByRole("region", { name: "Changed files" })).toBeInTheDocument();
  });
});

describe("changes view", () => {
  it("shows changed files as a tree with change types and line counts", async () => {
    await openRun(standardRoutes(), "files");
    const tree = screen.getByRole("navigation", { name: "Changed files" });
    // The count is already in the run's status line and the sidebar, so the list does not repeat it.
    expect(within(tree).queryByText(/files changed/)).toBeNull();
    // What "changed" means is one click away, not printed under every file.
    expect(screen.queryByText(/not who changed it/)).toBeNull();
    await userEvent.click(within(tree).getByRole("button", { name: "About these changes" }));
    expect(within(tree).getByRole("note")).toHaveTextContent("ScribeRun records what changed, not who changed it.");
    expect(within(tree).getByRole("button", { name: /tests\// })).toHaveAttribute("aria-expanded", "true");
    const added = within(tree).getByRole("button", { name: /test_greeter\.py/ });
    expect(within(added).getByText("Added")).toBeInTheDocument();
    expect(within(added).getByText("+5")).toBeInTheDocument();
    expect(within(within(tree).getByRole("button", { name: /legacy\.py/ })).getByText("Deleted")).toBeInTheDocument();
  });

  it("gives each file a readable accessible name (status, name and counts separated)", async () => {
    await openRun(standardRoutes(), "files");
    expect(screen.getByRole("button", { name: /^Modified greeter\.py/ })).toHaveAccessibleName(
      "Modified greeter.py +2 −1",
    );
  });

  it("opens the first file in tree order that has a diff, skipping uncaptured files", async () => {
    // Display order is .env, a.png, b.py, z.py: the first two have no diff to show.
    const list = fileList([
      file("z.py"),
      file(".env", { content: "sensitive", has_diff: false }),
      file("a.png", { content: "binary", has_diff: false }),
      file("b.py"),
    ]);
    await openRun(
      standardRoutes(detailOf(), {
        [`/api/runs/${RUN_ID}/files`]: list,
        [diffUrl("b.py")]: diffOf("b.py", "--- a/b.py\n+++ b/b.py\n@@ -1 +1 @@\n+first with a diff\n"),
      }),
      "files",
    );
    expect((await screen.findByRole("group", { name: "Diff of b.py" })).textContent).toContain("first with a diff");
    expect(screen.getByRole("button", { name: /b\.py/ })).toHaveAttribute("aria-current", "true");
  });

  it("shows a file's diff with line numbers and switches when another file is chosen", async () => {
    window.localStorage.setItem("scriberun:diff-layout", "unified");
    await openRun(standardRoutes(), "files");
    await userEvent.click(screen.getByRole("button", { name: /^Modified greeter\.py/ }));
    const diff = await screen.findByRole("group", { name: "Diff of greeter.py" });
    expect(diff.textContent).toContain("    if not n:");
    const added = diff.querySelector(".line--add")!;
    expect(added.textContent).toBe("2+    if not n:"); // new line number, marker, text
    expect(diff.querySelector(".line--del")!.textContent).toBe("2-    return n");
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/files?file=greeter.py`));

    await userEvent.click(screen.getByRole("button", { name: /test_greeter\.py/ }));
    expect((await screen.findByRole("group", { name: "Diff of tests/test_greeter.py" })).textContent).toContain(
      "def test_x",
    );
    expect(screen.getByRole("button", { name: /test_greeter\.py/ })).toHaveAttribute("aria-current", "true");
    window.localStorage.clear();
  });

  it("collapses a section of a diff and all of them at once", async () => {
    await openRun(standardRoutes(), "files", "?file=greeter.py");
    const diff = await screen.findByRole("group", { name: "Diff of greeter.py" });
    // A section is named by the line it starts at, with the enclosing function from its header.
    const first = within(diff).getByRole("button", { name: /^From line 1 def greet\(n\):/ });
    expect(within(diff).getByRole("button", { name: /^From line 10 / })).toBeInTheDocument();
    await userEvent.click(first);
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(diff.textContent).not.toContain("raise ValueError");
    expect(diff.textContent).toContain("more");
    await userEvent.click(screen.getByRole("button", { name: "Collapse all" }));
    expect(diff.textContent).not.toContain("more");
    await userEvent.click(screen.getByRole("button", { name: "Expand all" }));
    expect(diff.textContent).toContain("raise ValueError");
  });

  it("collapses and expands directories", async () => {
    await openRun(standardRoutes(), "files");
    const dir = screen.getByRole("button", { name: /^tests\// });
    await userEvent.click(dir);
    expect(dir).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /test_greeter\.py/ })).toBeNull();
    await userEvent.click(dir);
    expect(screen.getByRole("button", { name: /test_greeter\.py/ })).toBeInTheDocument();
  });

  it("filters the file list and moves through it with the left and right arrows", async () => {
    await openRun(standardRoutes(), "files");
    const tree = screen.getByRole("navigation", { name: "Changed files" });
    // Display order: old/legacy.py, tests/test_greeter.py, greeter.py. The first has a diff.
    expect(within(tree).getByRole("button", { name: /legacy\.py/ })).toHaveAttribute("aria-current", "true");
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(within(tree).getByRole("button", { name: /test_greeter\.py/ })).toHaveAttribute("aria-current", "true"),
    );
    await userEvent.keyboard("{ArrowLeft}");
    await waitFor(() =>
      expect(within(tree).getByRole("button", { name: /legacy\.py/ })).toHaveAttribute("aria-current", "true"),
    );
    // j and k no longer move between files.
    await userEvent.keyboard("j");
    expect(within(tree).getByRole("button", { name: /legacy\.py/ })).toHaveAttribute("aria-current", "true");
    // Arrows that scroll a diff section stay with it.
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await waitFor(() => expect(within(tree).getByRole("button", { name: /^Modified greeter\.py/ })).toHaveAttribute("aria-current", "true"));
    const section = await screen.findByRole("group", { name: "Lines of section 1" });
    section.focus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(within(tree).getByRole("button", { name: /^Modified greeter\.py/ })).toHaveAttribute("aria-current", "true");
    section.blur();

    await userEvent.keyboard("/");
    const filter = screen.getByRole("searchbox", { name: "Filter files" });
    expect(filter).toHaveFocus();
    await userEvent.type(filter, "TEST");
    expect(within(tree).getByText("1 of 3 files match")).toBeInTheDocument();
    expect(within(tree).queryByRole("button", { name: /legacy\.py/ })).toBeNull();
    expect(within(tree).getByRole("button", { name: /test_greeter\.py/ })).toBeInTheDocument();
    await userEvent.clear(filter);
    await userEvent.type(filter, "zzz");
    expect(within(tree).getByText("No file matches the filter.")).toBeInTheDocument();
  });

  it("renders file contents as text, never as HTML", async () => {
    const hostile = "--- a/greeter.py\n+++ b/greeter.py\n@@ -1 +1 @@\n+<img src=x onerror=alert(1)><script>boom()</script>\n";
    await openRun(standardRoutes(detailOf(), { [diffUrl("greeter.py")]: diffOf("greeter.py", hostile) }), "files", "?file=greeter.py");
    const diff = await screen.findByRole("group", { name: "Diff of greeter.py" });
    expect(diff.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
  });

  it("colours code by its language without changing the text", async () => {
    const code = "--- a/greeter.py\n+++ b/greeter.py\n@@ -1 +1 @@\n-def greet(name):  # old\n+def greet(name: str) -> str:\n";
    await openRun(standardRoutes(detailOf(), { [diffUrl("greeter.py")]: diffOf("greeter.py", code) }), "files", "?file=greeter.py");
    const diff = await screen.findByRole("group", { name: "Diff of greeter.py" });
    const kinds = (kind: string) => [...diff.querySelectorAll(`.tok--${kind}`)].map((el) => el.textContent);
    expect(kinds("kw")).toEqual(["def", "def"]);
    expect(kinds("fn")).toEqual(["greet", "greet"]);
    expect(kinds("com")).toEqual(["# old"]);
    expect(diff.textContent).toContain("def greet(name: str) -> str:");
    // Removed and added lines keep their colours underneath.
    expect(diff.querySelector(".tok--kw")!.closest("td")).toHaveClass("cell--del");
  });

  it("explains files whose content is not captured, without fetching a diff", async () => {
    const list = fileList([
      file(".env", { content: "sensitive", has_diff: false, additions: 0, deletions: 0 }),
      file("logo.png", { content: "binary", has_diff: false }),
    ]);
    const fetchMock = await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/files`]: list }), "files");
    expect(await screen.findByText(/never stores its content/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /logo\.png/ }));
    expect(await screen.findByText(/Binary file/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/files/diff"))).toBe(false);
  });

  it("flags truncated change lists and truncated diffs", async () => {
    const list = { ...fileList([file("greeter.py", { diff_truncated: true })]), total_changed: 900, truncated: true };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/files`]: list }), "files");
    expect(await screen.findByText("Listing 1 of 900 changed files")).toBeInTheDocument();
    expect(await screen.findByText("Diff truncated")).toBeInTheDocument();
  });

  it("is honest about an incomplete starting-state capture", async () => {
    const baseline = { status: "partial" as const, tracked_files: 3, skipped: { binary: 0, oversize: 0, sensitive: 0, budget: 4 }, note: "Baseline size budget reached." };
    await openRun(standardRoutes(detailOf({ baseline })), "files");
    expect(await screen.findByText(/starting-state capture is partial/)).toBeInTheDocument();
    expect(screen.getByText(/Baseline size budget reached/)).toBeInTheDocument();
  });

  it("explains an empty change list differently when changes were reverted", async () => {
    await openRun(
      standardRoutes(detailOf({ state: "stopped", code_changed: true }), { [`/api/runs/${RUN_ID}/files`]: fileList([]) }),
      "files",
    );
    expect(await screen.findByText(/none remain compared with the starting state/)).toBeInTheDocument();
  });

  it("explains a failed files request instead of showing an empty list", async () => {
    const routes = standardRoutes();
    delete routes[`/api/runs/${RUN_ID}/files`];
    mockApi(routes);
    window.location.hash = `#/runs/${RUN_ID}/files`;
    render(<App />);
    expect(await screen.findByText(/Cannot load changed files/)).toBeInTheDocument();
  });
});

describe("export", () => {
  const bundleUrl = `/api/runs/${RUN_ID}/bundle`;
  const exportButton = () => screen.getByRole("button", { name: "Export" });

  /** Capture what a download would save: its file name and its text. */
  function captureDownload() {
    const saved: { name: string; blob: Blob }[] = [];
    Object.assign(URL, { createObjectURL: (blob: Blob) => (saved.push({ name: "", blob }), "blob:test"), revokeObjectURL: () => {} });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved[saved.length - 1].name = this.download;
    });
    return { saved, restore: () => click.mockRestore() };
  }
  const textOf = (blob: Blob) =>
    new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });

  it("is not fetched while the run is open: the live view never asks for a bundle", async () => {
    const fetchMock = await openRun(standardRoutes(reported(), { [bundleUrl]: bundleOf() }));
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/bundle"))).toBe(false);
  });

  it("reads the run once, offers the options with the agent's analysis on and the activity off, and warns", async () => {
    const user = userEvent.setup();
    const fetchMock = await openRun(standardRoutes(reported(), { [bundleUrl]: bundleOf() }));
    await user.click(exportButton());
    const dialog = await screen.findByRole("dialog", { name: "Export this run" });
    expect(within(dialog).getByRole("checkbox", { name: /Include the agent's analysis/ })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /Include the activity log, shell commands and local paths/ })).not.toBeChecked();
    expect(within(dialog).getByText(/captured diffs of the changed files/)).toBeInTheDocument();
    expect(within(dialog).getByText(/whichever options you choose/)).toBeInTheDocument();
    expect(await within(dialog).findByText(/About .* tokens/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/bundle"))).toHaveLength(1);
  });

  it("changes the size with the options without another request", async () => {
    const user = userEvent.setup();
    const fetchMock = await openRun(standardRoutes(reported(), { [bundleUrl]: bundleOf() }));
    await user.click(exportButton());
    const dialog = await screen.findByRole("dialog");
    const size = await within(dialog).findByRole("status");
    await waitFor(() => expect(size).toHaveTextContent(/About/));
    const withAnalysis = size.textContent;
    await user.click(within(dialog).getByRole("checkbox", { name: /Include the agent's analysis/ }));
    await waitFor(() => expect(size.textContent).not.toBe(withAnalysis));
    await user.click(within(dialog).getByRole("checkbox", { name: /Include the activity log/ }));
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/bundle"))).toHaveLength(1);
  });

  it("downloads a Markdown file named for the run, leaving the activity out by default", async () => {
    const user = userEvent.setup();
    await openRun(standardRoutes(reported(), { [bundleUrl]: bundleOf() }));
    const { saved, restore } = captureDownload();
    await user.click(exportButton());
    const dialog = await screen.findByRole("dialog");
    const download = within(dialog).getByRole("button", { name: "Download Markdown" });
    await waitFor(() => expect(download).toBeEnabled());
    await user.click(download);
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe("scriberun-sample-repo-reject-empty-names-33333333.md");
    const text = await textOf(saved[0].blob);
    expect(text).toContain("## Prompt · observed by ScribeRun");
    expect(text).toContain("## Agent report · reported by the agent, not verified");
    expect(text).not.toContain("/work/sample-repo");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    restore();
  });

  it("exports for an independent review without the analysis when asked", async () => {
    const user = userEvent.setup();
    await openRun(standardRoutes(reported(), { [bundleUrl]: bundleOf() }));
    const { saved, restore } = captureDownload();
    await user.click(exportButton());
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("checkbox", { name: /Include the agent's analysis/ }));
    const download = within(dialog).getByRole("button", { name: "Download Markdown" });
    await waitFor(() => expect(download).toBeEnabled());
    await user.click(download);
    const text = await textOf(saved[0].blob);
    expect(text).not.toContain("Agent report");
    expect(text).not.toContain("Reported by the agent");
    expect(text).toContain("```diff");
    restore();
  });

  it("closes with Escape or Cancel and returns to the Export button", async () => {
    const user = userEvent.setup();
    await openRun(standardRoutes(reported(), { [bundleUrl]: bundleOf() }));
    await user.click(exportButton());
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(exportButton()).toHaveFocus();
    await user.click(exportButton());
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  describe("as interactive HTML", () => {
    const TEMPLATE = '<!doctype html><html><head><script id="scriberun-data" type="application/json"></script></head><body></body></html>';
    const viewerUrl = "viewer.html";
    const withViewer = () => standardRoutes(reported(), { [bundleUrl]: bundleOf(), [viewerUrl]: TEMPLATE });
    const chooseHtml = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(exportButton());
      const dialog = await screen.findByRole("dialog");
      await user.click(within(dialog).getByRole("button", { name: "Interactive HTML" }));
      return dialog;
    };
    const savedBundle = async (blob: Blob) => embeddedBundle(new DOMParser().parseFromString(await textOf(blob), "text/html"));

    it("fetches the viewer page only when HTML is chosen, and only once", async () => {
      const user = userEvent.setup();
      const fetchMock = await openRun(withViewer());
      const viewerCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) === viewerUrl).length;
      await user.click(exportButton());
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByText(/About .* tokens/);
      expect(within(dialog).getByRole("button", { name: "Markdown" })).toHaveAttribute("aria-pressed", "true");
      expect(viewerCalls()).toBe(0);
      await user.click(within(dialog).getByRole("button", { name: "Interactive HTML" }));
      await waitFor(() => expect(within(dialog).getByRole("button", { name: "Download HTML" })).toBeEnabled());
      await user.click(within(dialog).getByRole("button", { name: "Markdown" }));
      await user.click(within(dialog).getByRole("button", { name: "Interactive HTML" }));
      expect(viewerCalls()).toBe(1);
      expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/bundle"))).toHaveLength(1);
      // The request must not be cancelled by the dialog's own state changes (a real browser would obey).
      const [, init] = fetchMock.mock.calls.find(([url]) => String(url) === viewerUrl) as unknown as [string, RequestInit];
      expect(init.signal?.aborted).toBe(false);
    });

    it("downloads one HTML file named for the run, holding the run with the default options", async () => {
      const user = userEvent.setup();
      await openRun(withViewer());
      const { saved, restore } = captureDownload();
      const dialog = await chooseHtml(user);
      const download = within(dialog).getByRole("button", { name: "Download HTML" });
      await waitFor(() => expect(download).toBeEnabled());
      expect(within(dialog).getByRole("status")).toHaveTextContent(/^About \d+ B$|^About \d+ KB$/);
      await user.click(download);
      expect(saved).toHaveLength(1);
      expect(saved[0].name).toBe("scriberun-sample-repo-reject-empty-names-33333333.html");
      expect(saved[0].blob.type).toBe("text/html;charset=utf-8");
      const embedded = await savedBundle(saved[0].blob);
      expect(embedded?.run.report?.title).toBe("Reject empty names");
      // The activity is left out by default, from the data itself.
      expect(embedded?.run.repository.path).toBe("");
      expect(embedded?.export?.options).toEqual({ analysis: true, activity: false });
      expect(embedded?.events.events.every((event) => event.summary.startsWith("(command not included"))).toBe(true);
      expect(Object.keys(embedded?.diffs ?? {})).toContain("greeter.py");
      restore();
    });

    it("leaves out what the options say, from the embedded data", async () => {
      const user = userEvent.setup();
      await openRun(withViewer());
      const { saved, restore } = captureDownload();
      const dialog = await chooseHtml(user);
      await user.click(within(dialog).getByRole("checkbox", { name: /Include the agent's analysis/ }));
      await user.click(within(dialog).getByRole("checkbox", { name: /Include the activity log/ }));
      const download = within(dialog).getByRole("button", { name: "Download HTML" });
      await waitFor(() => expect(download).toBeEnabled());
      await user.click(download);
      const embedded = await savedBundle(saved[0].blob);
      expect(embedded?.run.report).toBeNull();
      expect(embedded?.run.summary).toBeNull();
      expect(embedded?.run.repository.path).toBe("/work/sample-repo");
      expect(embedded?.events.events.some((event) => event.summary === "Edit greeter.py")).toBe(true);
      expect(embedded?.export?.options).toEqual({ analysis: false, activity: true });
      restore();
    });

    it("says when the viewer page is not available, and still offers Markdown", async () => {
      const user = userEvent.setup();
      await openRun(standardRoutes(reported(), { [bundleUrl]: bundleOf() }));
      const dialog = await chooseHtml(user);
      expect(await within(dialog).findByText(/Cannot prepare the export: viewer\.html returned HTTP 404/)).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "Download HTML" })).toBeDisabled();
      await user.click(within(dialog).getByRole("button", { name: "Markdown" }));
      expect(await within(dialog).findByRole("button", { name: "Download Markdown" })).toBeEnabled();
      expect(within(dialog).queryByText(/Cannot prepare/)).toBeNull();
    });

    it("refuses a page that is not the built viewer", async () => {
      const user = userEvent.setup();
      await openRun(standardRoutes(reported(), { [bundleUrl]: bundleOf(), [viewerUrl]: "<html><body>the dashboard</body></html>" }));
      const dialog = await chooseHtml(user);
      expect(await within(dialog).findByText(/not the built export viewer/)).toBeInTheDocument();
      expect(within(dialog).getByRole("button", { name: "Download HTML" })).toBeDisabled();
    });
  });

  it("says when the run cannot be read and offers no download", async () => {
    const user = userEvent.setup();
    await openRun(standardRoutes(reported()));
    await user.click(exportButton());
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/Cannot prepare the export/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Download Markdown" })).toBeDisabled();
  });
});

describe("flattenTree", () => {
  it("matches the display order: directories first, then files", () => {
    const order = flattenTree(buildTree([file("b.py"), file("src/z.py"), file("a/x.py"), file("a.py")]));
    expect(order.map((f) => f.path)).toEqual(["a/x.py", "src/z.py", "a.py", "b.py"]);
  });
});

describe("buildTree", () => {
  it("nests files under directories, directories first, sorted", () => {
    const tree = buildTree([file("src/b.py"), file("README.md"), file("src/pkg/a.py"), file("src/a.py")]);
    expect(tree.files.map((f) => f.path)).toEqual(["README.md"]);
    expect(tree.dirs.map((d) => d.name)).toEqual(["src"]);
    const src = tree.dirs[0];
    expect(src.files.map((f) => f.path)).toEqual(["src/a.py", "src/b.py"]);
    expect(src.dirs[0].path).toBe("src/pkg");
    expect(src.dirs[0].files.map((f) => f.path)).toEqual(["src/pkg/a.py"]);
  });
});

// -------------------------------------------------------------------------------------------------
// Overview: summary, next steps and caveats
// -------------------------------------------------------------------------------------------------

describe("summary, next steps and caveats on the overview", () => {
  const steps = (...next_actions: string[]) => reported({ review_guide: { items: [], start_here: [], next_actions } });
  // No test command ran, so nothing observed adds to the caveats.
  const quiet = { [`/api/runs/${RUN_ID}/events`]: { total: 1, events: [event(1, "Edit greeter.py")] } satisfies EventList };

  it("shows every summary point in full, as bullets", async () => {
    await openRun(standardRoutes(reported({ title: "Greeter checks names", summary: "It works. It is fast. It is safe. It is small. It is done." })));
    const points = within(screen.getByRole("region", { name: "Summary" })).getAllByRole("listitem");
    expect(points.map((li) => li.textContent)).toEqual(["It works.", "It is fast.", "It is safe.", "It is small.", "It is done."]);
    expect(screen.queryByRole("button", { name: /Show/ })).toBeNull();
  });

  it("lists next steps as a numbered list without checkboxes, and copies a command", async () => {
    const user = userEvent.setup();
    await openRun(standardRoutes(steps("Rebuild the container: `docker compose up -d --build`", "Set `STRIPE_KEY` in `.env`.", "Check the checkout page by hand.")));
    const list = stepsList();
    expect(list.tagName).toBe("OL");
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(within(list).queryByRole("checkbox")).toBeNull();
    // Only a command gets Copy; a name or a file is plain code.
    const copy = within(list).getByRole("button", { name: "Copy command: docker compose up -d --build" });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    expect(within(list).getByText("STRIPE_KEY").tagName).toBe("CODE");
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe("docker compose up -d --build");
    expect(copy).toHaveTextContent("Copied");
  });

  it("keeps next steps and caveats apart, and hides each when it has nothing", async () => {
    await openRun(standardRoutes(reported({ limitations: ["Only greet() was checked."] }), quiet));
    expect(screen.queryByRole("region", { name: "Next steps" })).toBeNull();
    expect(caveatList()).toHaveTextContent("Only greet() was checked.");
    cleanup();
    await openRun(standardRoutes(steps("Run the migration."), quiet));
    expect(stepsList()).toHaveTextContent("Run the migration.");
    expect(screen.queryByRole("region", { name: "Caveats and limitations" })).toBeNull();
  });

  it("shows the first six caveats whole and keeps the rest one click away", async () => {
    const many = ["One.", "Two.", "Three.", "Four.", "Five.", "Six.", "Seven.", "Eight."];
    await openRun(standardRoutes(reported({ limitations: many }), quiet));
    expect(within(caveatList()).getAllByRole("listitem").map((li) => li.textContent)).toEqual(many.slice(0, 6));
    await userEvent.click(screen.getByRole("button", { name: "Show 2 more" }));
    expect(within(caveatList()).getAllByRole("listitem")).toHaveLength(8);
    await userEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(within(caveatList()).getAllByRole("listitem")).toHaveLength(6);
    cleanup();
    await openRun(standardRoutes(reported({ limitations: many.slice(0, 6) }), quiet));
    expect(screen.queryByRole("button", { name: /Show/ })).toBeNull();
  });
});
