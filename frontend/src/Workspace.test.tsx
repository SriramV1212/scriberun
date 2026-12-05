import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { buildTree, flattenTree } from "./Files";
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
import type { ChangedFile, EventList, RunDetail, RunReport, RunSummary } from "./types";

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

/** "behavior" and "verification" are the former views, kept to test that old links still work. */
type ViewName = "overview" | "review" | "files" | "behavior" | "verification";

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
  it("shows the live state, changed-file count and the prompt when there is no report", async () => {
    mockApi({ "/api/runs": [summaryOf()] });
    render(<App />);
    const link = await screen.findByRole("link", { name: /sample-repo/ });
    expect(within(link).getByText("Running")).toBeInTheDocument();
    expect(within(link).getByText("Report pending")).toBeInTheDocument();
    expect(within(link).getByText("3 files changed")).toBeInTheDocument();
    expect(within(link).getByText("Prompt:")).toBeInTheDocument();
    expect(within(link).getByText(PROMPT)).toBeInTheDocument();
  });

  it("calls a stopped run without a report 'Analysis unavailable', not a failure", async () => {
    mockApi({ "/api/runs": [summaryOf({ state: "stopped" })] });
    render(<App />);
    const link = await screen.findByRole("link", { name: /sample-repo/ });
    expect(within(link).getByText("Stopped")).toBeInTheDocument();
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
    expect(screen.getByText("1 file changed")).toBeInTheDocument();
  });
});


/** Open a collapsed section by its toggle and return its panel. */
async function expand(name: RegExp | string, scope: HTMLElement = document.body) {
  const toggle = within(scope).getByRole("button", { name });
  await userEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  return document.getElementById(toggle.getAttribute("aria-controls")!)!;
}

describe("workspace shell", () => {
  it("gives one status line: the observed state while running, and no report status yet", async () => {
    await openRun();
    const meta = screen.getByLabelText("Run status");
    expect(within(meta).getByText("Running")).toHaveAttribute("title", "Claude Code is working. This page updates live.");
    expect(meta).not.toHaveTextContent("Analysis unavailable");
    expect(within(meta).getByRole("link", { name: "3 files changed" })).toHaveAttribute("href", `#/runs/${RUN_ID}/files`);
    expect(meta).toHaveTextContent("+7 −9");
    expect(screen.getByText(/has not reported yet/)).toBeInTheDocument();
    expect(screen.getByText(/The observed changes and diffs are under Files/)).toBeInTheDocument();
  });

  it("does not spend a word on a normal stop, but names an abnormal one", async () => {
    await openRun(standardRoutes(detailOf({ state: "stopped" })));
    const meta = screen.getByLabelText("Run status");
    expect(meta).not.toHaveTextContent("Stopped");
    expect(meta).toHaveTextContent("Analysis unavailable");
    cleanup();
    await openRun(standardRoutes(detailOf({ state: "interrupted" })));
    expect(screen.getByLabelText("Run status")).toHaveTextContent("Interrupted");
  });

  it("shows the changed-file count in the sidebar and says when observed tests failed", async () => {
    await openRun(standardRoutes(reported()));
    expect(tab("Files")).toHaveTextContent("Files3");
    await waitFor(() =>
      expect(within(screen.getByLabelText("Run status")).getByText("1 observed test run failed")).toBeInTheDocument(),
    );
  });

  it("opens the view named in the link, so views can be bookmarked", async () => {
    await openRun(standardRoutes(), "files");
    expect(tab("Files")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("navigation", { name: "Changed files" })).toBeInTheDocument();
  });

  it("sends links to the former Verification view to the overview", async () => {
    await openRun(standardRoutes(), "verification");
    expect(tab("Overview")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("region", { name: "Tests" })).toBeInTheDocument();
  });

  it("switches views from the keyboard and from the sidebar", async () => {
    await openRun();
    await userEvent.keyboard("2");
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/review`));
    await userEvent.keyboard("3");
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/files`));
    expect(await screen.findByRole("navigation", { name: "Changed files" })).toBeInTheDocument();
    await userEvent.keyboard("4"); // no fourth view
    expect(window.location.hash).toBe(`#/runs/${RUN_ID}/files`);
    await userEvent.click(tab("Overview"));
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}`));
    expect(screen.getByRole("region", { name: "Tests" })).toBeInTheDocument();
  });

  it("does not treat typing in the filter as shortcuts", async () => {
    await openRun(standardRoutes(), "files");
    await userEvent.type(screen.getByRole("searchbox", { name: "Filter files" }), "12jks");
    expect(tab("Files")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("searchbox", { name: "Filter files" })).toHaveValue("12jks");
  });

  it("lists the keyboard shortcuts on request", async () => {
    await openRun();
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
    await userEvent.keyboard("?");
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(dialog).toHaveTextContent("Overview, Review, Files");
    expect(dialog).toHaveTextContent("Clear the selection in a flow");
    expect(dialog).toHaveTextContent("Show the next explained change in the diff");
    expect(dialog).toHaveTextContent("Side-by-side or inline diff");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
  });
});

describe("overview of an observed run", () => {
  it("says quietly how many observed files the report explains, counted by path", async () => {
    // Three files were observed; the report explains one of them and one file that never changed.
    const run = reported({ file_notes: [noteOf("greeter.py"), noteOf("docs/never-changed.md")] });
    await openRun(standardRoutes(run));
    const lead = screen.getByRole("region", { name: "Summary" });
    expect(await within(lead).findByText("1 of 3 files explained.")).toBeInTheDocument();
    // Coverage is a fact, not a warning: no alert, nothing to act on.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps run details collapsed and never presents a stopped run as verified", async () => {
    await openRun(standardRoutes(detailOf({ state: "stopped", stopped_at: "2026-11-12T10:01:05Z" })));
    expect(screen.queryByText("Verified")).toBeNull();
    const commands = await expand(/^Show the 1 command/);
    expect(within(commands).getByText(/An exit code shows how a command ended, not that the code is correct/)).toBeVisible();
    const details = await expand("Run details");
    expect(within(details).getByText("1 min 5 s")).toBeVisible();
    expect(within(details).getByText("claude-session-1")).toBeInTheDocument();
    expect(within(details).getByText("12 files tracked")).toBeInTheDocument();
  });

  it("titles a run without a report from its prompt and keeps the prompt one click away", async () => {
    await openRun();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Reject empty names in greet().");
    const prompt = await expand("Prompt");
    expect(within(prompt).getByText(PROMPT)).toBeVisible();
  });

  it("shortens a long prompt until asked for all of it", async () => {
    const long = `${"word ".repeat(120)}the very end`;
    await openRun(standardRoutes(detailOf({ prompt: long })));
    const prompt = await expand("Prompt");
    expect(prompt).not.toHaveTextContent("the very end");
    await userEvent.click(within(prompt).getByRole("button", { name: "Show full prompt" }));
    expect(prompt).toHaveTextContent("the very end");
  });

  it("never ranks files by size when no priorities were reported", async () => {
    await openRun();
    expect(screen.queryByRole("region", { name: "Review first" })).toBeNull();
    expect(screen.queryByText(/most changed lines/)).toBeNull();
  });

  it("lists review priorities by consequence, high ones first, each with what to check and where", async () => {
    const run = reported({
      schema_version: 2,
      review_guide: {
        items: [
          {
            title: "Callers that pass an empty name now fail",
            why: "greet('') used to return a string; it now raises.",
            check: "Search for callers that pass user input unchecked.",
            path: "docs/usage.md",
            symbol: null,
            high: false,
          },
          {
            title: "Validation happens before formatting",
            why: "An empty name reached the formatter.",
            check: "The check covers empty and whitespace-only names.",
            path: "greeter.py",
            symbol: "greet",
            high: true,
          },
        ],
        start_here: [],
        next_actions: ["Decide whether whitespace-only names should be rejected.", "Update the usage guide."],
      },
    });
    await openRun(standardRoutes(run));
    const region = screen.getByRole("region", { name: "Review first" });
    const items = within(region).getAllByRole("listitem");
    expect(items.map((li) => within(li).getByRole("heading").textContent)).toEqual([
      "Validation happens before formatting",
      "Callers that pass an empty name now fail",
    ]);
    expect(items[0]).toHaveTextContent("High");
    expect(items[0]).toHaveTextContent("An empty name reached the formatter.");
    expect(items[0]).toHaveTextContent(/Check:\s*The check covers empty and whitespace-only names\./);
    expect(items[1]).not.toHaveTextContent("High");
    expect(items[1]).toHaveTextContent("no change observed");

    const actions = within(screen.getByRole("region", { name: "Next steps" })).getByRole("list");
    expect(actions.tagName).toBe("OL");
    expect(within(actions).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Decide whether whitespace-only names should be rejected.",
      "Update the usage guide.",
    ]);

    await userEvent.click(within(items[0]).getByRole("link", { name: /greeter\.py/ }));
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/files?file=greeter.py`));
    expect(await screen.findByRole("article", { name: "File greeter.py" })).toBeInTheDocument();
  });

  it("shows an older report's review guide without its Low level", async () => {
    const run = reported({
      schema_version: 2,
      review_guide: {
        items: [],
        start_here: [
          { path: "tests/test_greeter.py", symbol: null, why: "Check the new cases.", priority: "low" },
          { path: "greeter.py", symbol: "greet", why: "The validation branch is the whole change.", priority: "high" },
        ],
        next_actions: [],
      },
    });
    await openRun(standardRoutes(run));
    const items = within(screen.getByRole("region", { name: "Review first" })).getAllByRole("listitem");
    expect(items.map((li) => within(li).getByRole("heading").textContent)).toEqual([
      "The validation branch is the whole change.",
      "Check the new cases.",
    ]);
    expect(items[0]).toHaveTextContent("High");
    expect(screen.queryByText(/^Low/)).toBeNull();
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

  it("still shows the agent's report alongside the observed evidence, without repeating the title", async () => {
    await openRun(standardRoutes(reported()));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Added validation to greet().");
    const summary = screen.getByRole("region", { name: "Summary" });
    // A one-sentence summary is the title, so it is not printed again.
    expect(summary).not.toHaveTextContent("Added validation");
    expect(summary).toHaveTextContent("Written by the agent.");
    expect(within(screen.getByRole("region", { name: "Tests" })).getByText("Observed")).toBeInTheDocument();
  });
});

describe("tests and concerns on the overview", () => {
  it("leads with test outcomes and keeps the raw commands one click away", async () => {
    const run = reported({
      schema_version: 2,
      verification: [{ check: "uv run pytest -q", outcome: "passed", evidence: "12 passed" }],
      limitations: ["Only greet() was checked."],
      invariants: ["greet() never returns an empty greeting."],
    });
    await openRun(standardRoutes(run));
    const outcome = screen.getByLabelText("Observed test runs");
    expect(outcome).toHaveTextContent("1 test run");
    expect(outcome).toHaveTextContent("1 failed");
    expect(outcome).not.toHaveTextContent("exit 0");

    const commands = await expand("Show the 1 command");
    expect(within(commands).getByText("$ uv run pytest -q")).toBeVisible();
    expect(within(commands).getByText("Failed · exit 1")).toBeInTheDocument();

    // The agent's claim is shown as reported, even though it differs from what was observed,
    // and in plain text: only what ScribeRun recorded gets colour.
    const claimed = screen.getByRole("region", { name: "Checks reported by the agent" });
    const result = within(claimed).getByText(/^Reported passed/);
    expect(result).toHaveTextContent("Reported passed · 12 passed");
    expect(result).toHaveClass("result");
    expect(claimed.querySelector(".text-ok, .text-bad")).toBeNull();
    const limitations = screen.getByRole("region", { name: "Concerns and limitations" });
    expect(limitations).toHaveTextContent("Only greet() was checked.");
    expect(limitations).toHaveTextContent("Must stay truegreet() never returns an empty greeting.");
  });

  it("counts passing and failing test runs separately", async () => {
    const events: EventList = {
      total: 3,
      events: [
        event(1, "$ pytest -q", { tool_name: "Bash", status: "failed", detail: { exit_code: 1, test_run: true } }),
        event(2, "$ pytest -q", { tool_name: "Bash", detail: { exit_code: 0, test_run: true } }),
        event(3, "$ npm test", { tool_name: "Bash", detail: { exit_code: 0, test_run: true } }),
      ],
    };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/events`]: events }));
    const outcome = screen.getByLabelText("Observed test runs");
    expect(outcome).toHaveTextContent("3 test runs");
    expect(outcome).toHaveTextContent("2 ended with exit 0");
    expect(outcome).toHaveTextContent("1 failed");
  });

  it("gathers what needs attention as concerns, each labelled with its source", async () => {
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
    const region = screen.getByRole("region", { name: "Concerns and limitations" });
    const items = within(region).getAllByRole("listitem").filter((li) => li.classList.contains("flag"));
    // Only what ScribeRun recorded carries a mark; the rest of the page is the agent's report.
    expect(items.map((li) => [li.querySelector(".observed-mark")?.textContent ?? null, li.querySelector("p")?.textContent])).toEqual([
      ["Observed", "1 of 1 observed test run failed."],
      ["Observed", "1 other tool call failed or was interrupted."],
      [null, "The agent reports the task as incomplete."],
      [null, "Reported as failed: npm test (2 failed)"],
      [null, "Outcome unknown: manual check in a browser"],
      [null, "Incomplete: Docs not updated."],
    ]);
    expect(region).not.toHaveTextContent("ruff check"); // a passing check is not a concern
    const errors = await expand("Show commands", items[1]);
    expect(within(errors).getByText("$ ls missing")).toBeVisible();
  });

  it("says that nothing flagged is not the same as verified", async () => {
    const quiet: EventList = { total: 1, events: [event(1, "Edit greeter.py")] };
    await openRun(
      standardRoutes(reported({ verification: [{ check: "pytest", outcome: "passed", evidence: null }] }), {
        [`/api/runs/${RUN_ID}/events`]: quiet,
      }),
    );
    const region = screen.getByRole("region", { name: "Concerns and limitations" });
    expect(region).toHaveTextContent("Nothing was flagged by ScribeRun or the agent.");
    expect(region).toHaveTextContent("not the same as the work being verified");
    expect(screen.getByText(/No test command was recognised/)).toBeInTheDocument();
    expect(within(region).queryByRole("list")).toBeNull();
  });

  it("keeps the activity log closed until asked, then lists tool calls in order", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Activity" });
    const toggle = within(region).getByRole("button", { name: /Activity log/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("3 tool calls, updating live");
    expect(within(region).getByRole("list", { name: "Tool activity", hidden: true })).not.toBeVisible();

    await userEvent.click(toggle);
    const items = within(within(region).getByRole("list", { name: "Tool activity" })).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector(".activity__summary")?.textContent)).toEqual([
      "Read greeter.py",
      "Edit greeter.py",
      "$ uv run pytest -q",
    ]);
    expect(within(items[2]).getByText("Failed · exit 1")).toBeInTheDocument();
    expect(within(items[2]).getByText("Test run")).toBeInTheDocument();
  });

  it("filters the activity log", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Activity" });
    await userEvent.click(within(region).getByRole("button", { name: /Activity log/ }));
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
    const log = await expand(/Activity log/);
    expect(within(log).getByText(/Showing the latest 3 of 900 events/)).toBeVisible();
  });

  it("treats an errored run as a concern and gives the reason", async () => {
    await openRun(standardRoutes(detailOf({ state: "errored", stop_reason: "rate_limit" })));
    const concerns = screen.getByRole("region", { name: "Concerns and limitations" });
    expect(within(concerns).getByText(/stopped because of an error \(rate_limit\)/).closest("li")).toHaveTextContent(
      "Observed",
    );
  });

  it("explains a failed events request instead of showing an empty list", async () => {
    const routes = standardRoutes();
    delete routes[`/api/runs/${RUN_ID}/events`];
    mockApi(routes);
    window.location.hash = `#/runs/${RUN_ID}`;
    render(<App />);
    expect((await screen.findAllByText(/Cannot load activity/)).length).toBeGreaterThan(0);
  });

  it("keeps token usage out of sight unless development metrics are on", async () => {
    await openRun();
    expect(screen.queryByRole("button", { name: /Token usage/ })).toBeNull();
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
    // What to review first belongs to the overview; the sidebar is the observed file tree.
    expect(regions()).toEqual(["All files", "Read but not changed"]);
    // The view still opens on the first file to review.
    const all = within(explorer).getByRole("region", { name: "All files" });
    expect(within(all).getByTitle("greeter.py")).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("article", { name: "File greeter.py" })).toBeInTheDocument();
    // The folder tree, as observed, with the agent's note on a folder.
    expect(within(all).getByRole("button", { name: /^tests\// })).toHaveTextContent("tests/Unit tests.");
    // A file the agent explains but ScribeRun saw no change to is listed, and says so.
    expect(within(all).getByRole("button", { name: /usage\.md/ })).toHaveAccessibleName(/^No change observed/);
    // The agent calling a file cosmetic does not quieten it: that is the agent's judgement.
    expect(within(all).getByRole("button", { name: /legacy\.py/ }).className).toBe("tree__file");

    await userEvent.click(within(explorer).getByRole("button", { name: "Group by function" }));
    expect(regions()).toEqual(["Core", "Tests", "Docs", "Read but not changed"]);
    expect(within(within(explorer).getByRole("region", { name: "Core" })).getByTitle("greeter.py")).toBeInTheDocument();
    await userEvent.click(within(explorer).getByRole("button", { name: "Show as folders" }));
    expect(within(explorer).queryByRole("region", { name: "Core" })).toBeNull();
  });

  it("puts the file list in the sidebar, under the run's views", async () => {
    await openRun(standardRoutes(run), "files");
    const explorer = screen.getByRole("navigation", { name: "Changed files" });
    expect(explorer.closest(".sidebar")).not.toBeNull();
    expect(explorer.closest("main")).toBeNull();
  });

  it("opens on the first file to review even when it is not first in the list", async () => {
    const later = structuredClone(run);
    later.report!.review_guide.items = [
      { title: "The test covers empty names", why: "", check: "It fails without the change.", path: "tests/test_greeter.py", symbol: null, high: false },
    ];
    await openRun(standardRoutes(later), "files");
    expect(screen.getByRole("article", { name: "File tests/test_greeter.py" })).toBeInTheDocument();
  });

  it("moves to the next file to review first with r", async () => {
    const two = structuredClone(run);
    two.report!.review_guide.items.push({
      title: "Tests cover the empty name",
      why: "",
      check: "The test fails without the change.",
      path: "tests/test_greeter.py",
      symbol: null,
      high: false,
    });
    await openRun(standardRoutes(two), "files");
    expect(screen.getByRole("article", { name: "File greeter.py" })).toBeInTheDocument();
    await userEvent.keyboard("r");
    expect(await screen.findByRole("article", { name: "File tests/test_greeter.py" })).toBeInTheDocument();
    await userEvent.keyboard("r");
    expect(await screen.findByRole("article", { name: "File greeter.py" })).toBeInTheDocument();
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
    expect(headings).toEqual(["Responsibility", "What changed", "Why", "Logic changes", "Related files"]);
    expect(region).not.toHaveTextContent("Watch for");
    expect(region).not.toHaveTextContent("Callers now get an exception");
    const part = (name: string) => within(region).getByRole("region", { name });
    expect(part("Responsibility")).toHaveTextContent("Builds greeting strings.");
    expect(part("What changed")).toHaveTextContent("greet() rejects empty names.");
    expect(part("Why")).toHaveTextContent("Empty names produced a broken greeting.");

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
    expect(within(explanation()).getByRole("region", { name: "Was responsible for" })).toHaveTextContent("Old formatter.");
  });

  it("opens the logic change a link names and shows its lines in the diff", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py&logic=2");
    const diff = await linkedDiff();
    await waitFor(() => expect(activeTitles()).toEqual(["A trailing line is added"]));
    expect(toggleOf("A trailing line is added")).toHaveAttribute("aria-expanded", "true");
    expect(focused(diff)).toHaveLength(1);
    expect(focused(diff)[0]).toContain("more");
  });

  it("opens a linked logic change it cannot place, and highlights nothing", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py&logic=3");
    const diff = await linkedDiff();
    await waitFor(() => expect(toggleOf("Something the diff does not contain")).toHaveAttribute("aria-expanded", "true"));
    expect(focused(diff)).toEqual([]);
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

  it("says so when a file has no explanation or no observed change", async () => {
    const bare = structuredClone(run);
    bare.report!.file_notes = bare.report!.file_notes.filter((note) => note.path !== "old/legacy.py");
    await openRun(standardRoutes(bare), "files", "?file=old%2Flegacy.py");
    expect(screen.getByRole("article", { name: "File old/legacy.py" })).toHaveTextContent(
      "The agent's report does not explain this file.",
    );
    await userEvent.click(screen.getByRole("button", { name: /usage\.md/ }));
    const pane = await screen.findByRole("article", { name: "File docs/usage.md" });
    expect(pane).toHaveTextContent("Usage guide.");
    expect(pane).toHaveTextContent("ScribeRun did not observe a change to this file in this run, so there is no diff.");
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

describe("review: affected operations and their flow", () => {
  // Report schema 3: an operation with a flow across files, a brief one, impacts linking both.
  const run = reported({
    schema_version: 3,
    nodes: [
      nodeOf("cli", { name: "main", paths: ["cli.py"], status: "unchanged", behavior_change: "unchanged" }),
      nodeOf("greet", {
        name: "greet",
        paths: ["greeter.py"],
        symbol: "greet",
        status: "changed",
        responsibility: "Builds the greeting for a name.",
        behavior_change: "Checks the name before formatting it.",
        relations: [{ target: "check", label: "calls" }],
      }),
      nodeOf("check", { name: "check_name", paths: ["greeter.py"], status: "added" }),
    ],
    operations: [
      {
        id: "op-greet",
        title: "Greet a user",
        summary: "Empty names are rejected before a greeting is built.",
        why: "Empty names produced 'Hello, !'.",
        trigger: "`greet` on the command line",
        before: ["formats any name"],
        after: ["checks the name", "formats it"],
        flow: [
          { source: "cli", target: "greet", action: "calls greet(name)", phase: "both", kind: "call", data: "name" },
          { source: "greet", target: "greet", action: "formats the name unchecked", phase: "before", kind: "call" },
          { source: "greet", target: "check", action: "passes the name", phase: "after", kind: "call" },
          {
            source: "check",
            target: "greet",
            action: "raises ValueError",
            phase: "after",
            kind: "failure",
            condition: "if the name is empty",
          },
        ],
        node_ids: [],
        paths: ["greeter.py"],
        uncertainties: [],
      },
      {
        id: "op-cleanup",
        title: "Remove the legacy module",
        summary: "old/legacy.py is gone.",
        why: null,
        trigger: null,
        before: [],
        after: [],
        flow: [],
        node_ids: ["cli"],
        paths: ["old/legacy.py"],
        uncertainties: [],
      },
    ],
    impacts: [
      { category: "api", summary: "greet() raises for empty names.", high: false, operation_ids: [], node_ids: ["check"], paths: ["greeter.py"] },
      { category: "business_logic", summary: "No greeting for empty names.", high: true, operation_ids: ["op-greet"], node_ids: [], paths: [] },
    ],
    file_notes: [
      noteOf("greeter.py", {
        role: "Greetings.",
        logic_changes: [logicOf("Empty names are rejected", { symbols: ["greet"], why: "Callers passed empty strings." })],
      }),
    ],
  });

  const steps = () =>
    within(screen.getByRole("list", { name: "Steps in order" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent);
  const details = () => screen.getByRole("complementary", { name: "Flow details" });
  const pager = () => screen.getByRole("group", { name: "Walk through the steps" });

  it("lists every operation on the overview and in Review's sidebar, opening the first", async () => {
    await openRun(standardRoutes(run));
    const overview = screen.getByRole("region", { name: "Affected operations" });
    expect(within(overview).getAllByRole("link").map((a) => a.textContent)).toEqual(["Greet a user", "Remove the legacy module"]);
    expect(overview).toHaveTextContent("Summary only");
    expect(overview).toHaveTextContent("4 steps · 3 components · 2 files");
    expect(tab("Review")).toHaveTextContent("2");

    await userEvent.click(tab("Review"));
    const list = await screen.findByRole("navigation", { name: "Operations" });
    expect(within(list).getByRole("link", { name: "Greet a user" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("heading", { level: 2, name: "Greet a user" })).toBeInTheDocument();
    expect(screen.getByText("Trigger").parentElement).toHaveTextContent("greet on the command line");
    expect(screen.getByRole("region", { name: "Why" })).toHaveTextContent("Empty names produced 'Hello, !'.");
  });

  it("moves between operations with j and k, and says when one was only listed briefly", async () => {
    await openRun(standardRoutes(run), "review");
    await userEvent.keyboard("j");
    expect(await screen.findByRole("heading", { level: 2, name: "Remove the legacy module" })).toBeInTheDocument();
    expect(screen.getByText(/listed this operation briefly/)).toBeInTheDocument();
    // No flow: its components are listed instead, each with its files.
    const components = screen.getByRole("region", { name: "Components" });
    expect(components).toHaveTextContent("main");
    // Its files are listed once, under Files, not again per component.
    expect(within(components).queryByRole("link")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Files" })).getByRole("link", { name: /cli\.py/ })).toHaveAttribute(
      "href",
      `#/runs/${RUN_ID}/files?file=cli.py`,
    );
    expect(screen.queryByRole("region", { name: "Flow" })).toBeNull();
    await userEvent.keyboard("k");
    expect(await screen.findByRole("heading", { level: 2, name: "Greet a user" })).toBeInTheDocument();
  });

  it("opens a former Behavior link on that operation in Review", async () => {
    const older = reported({
      schema_version: 2,
      behavior_changes: [changeOf("change-1"), changeOf("change-2", { title: "Empty names are rejected" })],
    });
    await openRun(standardRoutes(older), "behavior", "?change=change-2");
    expect(tab("Review")).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { level: 2, name: "Empty names are rejected" })).toBeInTheDocument();
  });

  it("lists the steps in order, labelling only what differs, and says how to use the diagram", async () => {
    await openRun(standardRoutes(run), "review");
    expect(steps()).toEqual([
      "1main to greetcalls greet(name)",
      "2greetformats the name uncheckedOnly before",
      "3greet to check_namepasses the nameNew",
      "4check_name to greetraises ValueErrorNewFailure path",
    ]);
    expect(screen.getByRole("tab", { name: "Steps" })).toHaveAttribute("aria-selected", "true");
    expect(details()).toHaveTextContent("Click a numbered step or a component in the diagram");
    expect(pager()).toHaveTextContent("4 steps");
    const legend = screen.getByLabelText("Legend");
    expect(legend).toHaveTextContent("New");
    expect(legend).toHaveTextContent("Only before");
    expect(legend).toHaveTextContent("Failure path");
    expect(legend).toHaveTextContent("not a recorded trace");
  });

  it("offers only the sides that differ, and a legend for what is on screen", async () => {
    // No step was removed: "What changed" would equal "After", so only Before and After remain.
    const addedOnly = structuredClone(run);
    addedOnly.report!.operations[0].flow = addedOnly.report!.operations[0].flow.filter((step) => step.phase !== "before");
    await openRun(standardRoutes(addedOnly), "review");
    const sides = screen.getByRole("group", { name: "Show steps" });
    expect(within(sides).getAllByRole("button").map((b) => b.textContent)).toEqual(["Before", "After"]);
    expect(within(sides).getByRole("button", { name: "After" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("Legend")).not.toHaveTextContent("Only before");
    // Before: only the unchanged call is left, so there is nothing to contrast and no phase legend.
    await userEvent.click(within(sides).getByRole("button", { name: "Before" }));
    expect(steps()).toEqual(["1main to greetcalls greet(name)"]);
    const legend = screen.getByLabelText("Legend");
    expect(legend).not.toHaveTextContent("New");
    expect(legend).not.toHaveTextContent("Unchanged");
  });

  it("shows the flow as it was before or as it is after, numbering what is shown", async () => {
    await openRun(standardRoutes(run), "review");
    const sides = screen.getByRole("group", { name: "Show steps" });
    await userEvent.click(within(sides).getByRole("button", { name: "Before" }));
    expect(steps()).toEqual(["1main to greetcalls greet(name)", "2greetformats the name uncheckedOnly before"]);
    await userEvent.click(within(sides).getByRole("button", { name: "After" }));
    expect(steps().map((text) => text!.slice(0, 1))).toEqual(["1", "2", "3"]);
  });

  it("shows a chosen step's data and condition, walks through the flow and clears with Escape", async () => {
    await openRun(standardRoutes(run), "review");
    await userEvent.click(within(screen.getByRole("list", { name: "Steps in order" })).getByRole("button", { name: /raises ValueError/ }));
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/review?op=op-greet&step=4`));
    expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute("aria-selected", "true");
    expect(pager()).toHaveTextContent("Step 4 of 4");
    expect(within(details()).getByRole("region", { name: "When" })).toHaveTextContent("if the name is empty");
    expect(within(pager()).getByRole("button", { name: "Next" })).toBeDisabled();

    // The pager is one element above the details: the same button, whatever the step shows.
    const previous = within(pager()).getByRole("button", { name: "Previous" });
    await userEvent.click(previous);
    await userEvent.click(previous);
    await userEvent.click(previous);
    expect(pager()).toHaveTextContent("Step 1 of 4");
    expect(within(pager()).getByRole("button", { name: "Previous" })).toBe(previous);
    expect(within(details()).getByRole("region", { name: "Data passed" })).toHaveTextContent("name");

    // The Steps tab shows the list with the chosen step marked, without losing the choice.
    await userEvent.click(screen.getByRole("tab", { name: "Steps" }));
    expect(within(screen.getByRole("list", { name: "Steps in order" })).getByRole("button", { current: "step" })).toHaveTextContent(
      "calls greet(name)",
    );

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(pager()).toHaveTextContent("4 steps"));
    expect(screen.getByRole("list", { name: "Steps in order" })).toBeInTheDocument();
  });

  it("starts walking from the first step with Next, and walks with the arrow keys", async () => {
    await openRun(standardRoutes(run), "review");
    await userEvent.click(within(pager()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(pager()).toHaveTextContent("Step 1 of 4"));
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await waitFor(() => expect(pager()).toHaveTextContent("Step 3 of 4"));
    await userEvent.keyboard("{ArrowLeft}");
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/review?op=op-greet&step=2`));
  });

  it("explains a chosen component: role, change, logic changes and files, with links to Files", async () => {
    await openRun(standardRoutes(run), "review", "?op=op-greet&node=greet");
    const panel = details();
    expect(within(panel).getByRole("heading", { name: "greet" })).toBeInTheDocument();
    expect(panel).toHaveTextContent("Changed");
    expect(within(panel).getByRole("region", { name: "Responsibility" })).toHaveTextContent("Builds the greeting for a name.");
    expect(within(panel).getByRole("region", { name: "What changed" })).toHaveTextContent("Checks the name before formatting it.");
    const logic = within(panel).getByRole("region", { name: "Logic changes" });
    expect(logic).toHaveTextContent("Empty names are rejected");
    expect(logic).toHaveTextContent("Callers passed empty strings.");
    // The link names the logic change, so Files opens it and finds its lines.
    expect(within(logic).getByRole("link", { name: "Explanation and diff" })).toHaveAttribute(
      "href",
      `#/runs/${RUN_ID}/files?file=greeter.py&logic=1`,
    );
    // The observed change to its file, from ScribeRun's own file list.
    expect(within(panel).getByRole("region", { name: "Where in the code" })).toHaveTextContent("greeter.pyModified +2 −1");
    // Its dependencies select the other component.
    await userEvent.click(within(within(panel).getByRole("region", { name: "Depends on" })).getByRole("button", { name: "check_name" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/review?op=op-greet&node=check`));
    expect(within(details()).getByRole("heading", { name: "check_name" })).toBeInTheDocument();
  });

  it("draws each component as a card that says what the run did to it", async () => {
    await openRun(standardRoutes(run), "review");
    const diagram = await screen.findByRole("group", { name: "Flow of Greet a user" });
    await waitFor(() => expect(diagram.querySelectorAll(".fnode")).toHaveLength(3));
    const cards = [...diagram.querySelectorAll<HTMLButtonElement>(".fnode")];
    expect(cards.map((card) => card.title)).toEqual(["main", "greet", "check_name"]);
    expect(cards[1]).toHaveTextContent("Changed");
    expect(cards[2]).toHaveTextContent("New");
    expect(cards[0]).not.toHaveTextContent("Unchanged"); // only what changed gets a word
    // React Flow sets pointer-events: none on the node wrapper; the stylesheet (not loaded here)
    // gives it back to the card.
    await userEvent.setup({ pointerEventsCheck: 0 }).click(cards[2]);
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/review?op=op-greet&node=check`));
  });

  it("links every impact on the overview to its operation, component or file", async () => {
    await openRun(standardRoutes(run));
    const impacts = screen.getByRole("region", { name: "System impact" });
    const items = within(impacts).getAllByRole("listitem");
    // High impacts first.
    expect(items[0]).toHaveTextContent("Business logic");
    expect(items[0]).toHaveTextContent("High");
    expect(within(items[0]).getByRole("link", { name: "Greet a user" })).toHaveAttribute("href", `#/runs/${RUN_ID}/review?op=op-greet`);
    expect(within(items[1]).getByRole("link", { name: "check_name" })).toHaveAttribute(
      "href",
      `#/runs/${RUN_ID}/review?op=op-greet&node=check`,
    );
    expect(within(items[1]).getByRole("link", { name: /greeter\.py/ })).toHaveAttribute("href", `#/runs/${RUN_ID}/files?file=greeter.py`);
  });

  it("links a file to the operations it takes part in", async () => {
    await openRun(standardRoutes(run), "files", "?file=greeter.py");
    const ops = screen.getByRole("region", { name: "Operations" });
    expect(within(ops).getByRole("link", { name: "Greet a user" })).toHaveAttribute("href", `#/runs/${RUN_ID}/review?op=op-greet`);
  });

  it("shows only one side's components and steps, in the same places, and keeps the URL in step", async () => {
    await openRun(standardRoutes(run), "review", "?op=op-greet&node=check");
    const diagram = await screen.findByRole("group", { name: "Flow of Greet a user" });
    await waitFor(() => expect(diagram.querySelectorAll(".fnode")).toHaveLength(3));
    const placeOf = (name: string) => (diagram.querySelector(`.fnode[title="${name}"]`)!.closest(".react-flow__node") as HTMLElement).style.transform;
    const greetAt = placeOf("greet");
    expect(within(details()).getByRole("heading", { name: "check_name" })).toBeInTheDocument();

    // Before: check_name did not take part, so it is not drawn, and it stops being the selection.
    await userEvent.click(within(screen.getByRole("group", { name: "Show steps" })).getByRole("button", { name: "Before" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/review?op=op-greet&side=before`));
    await waitFor(() => expect(diagram.querySelectorAll(".fnode")).toHaveLength(2));
    expect([...diagram.querySelectorAll<HTMLElement>(".fnode")].map((n) => n.title)).toEqual(["main", "greet"]);
    expect(placeOf("greet")).toBe(greetAt);
    expect(within(diagram).getAllByRole("button", { name: /^Step \d/ }).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Step 1: calls greet(name)",
      "Step 2: formats the name unchecked",
    ]);
    expect(screen.getByRole("list", { name: "Steps in order" })).toBeInTheDocument();

    // After: a step chosen there survives a switch back to what changed.
    await userEvent.click(within(screen.getByRole("group", { name: "Show steps" })).getByRole("button", { name: "After" }));
    await userEvent.click(within(screen.getByRole("list", { name: "Steps in order" })).getByRole("button", { name: /passes the name/ }));
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/review?op=op-greet&side=after&step=3`));
    expect(pager()).toHaveTextContent("Step 2 of 3"); // numbered as shown
    await userEvent.click(within(screen.getByRole("group", { name: "Show steps" })).getByRole("button", { name: "What changed" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/review?op=op-greet&step=3`));
    expect(pager()).toHaveTextContent("Step 3 of 4");
  });

  it("drops a linked selection that the side shown hides", async () => {
    await openRun(standardRoutes(run), "review", "?op=op-greet&side=before&step=3");
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}/review?op=op-greet&side=before`));
    expect(screen.getByRole("list", { name: "Steps in order" })).toBeInTheDocument();
  });

  it("leads with the diagram and keeps the step lists one click away", async () => {
    await openRun(standardRoutes(run), "review");
    expect(screen.queryByRole("region", { name: "Before and after" })).toBeNull();
    const more = screen.getByRole("button", { name: "Before and after, as steps" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(more);
    expect(screen.getByText("formats any name")).toBeVisible();
  });

  it("says an operation is new only when the report says so", async () => {
    const added = structuredClone(run);
    const op = added.report!.operations[0];
    op.status = "added";
    op.before = [];
    op.flow = op.flow.filter((step) => step.phase !== "before").map((step) => ({ ...step, phase: "after" as const }));
    await openRun(standardRoutes(added), "review");
    expect(screen.getByRole("heading", { level: 2, name: /Greet a user/ })).toHaveTextContent("New operation");
    expect(screen.getByText("A new operation: every step is new.")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Show steps" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Before and after, as steps" }));
    expect(screen.getByText("New in this run: there was no earlier behavior.")).toBeInTheDocument();

    // Without the report saying so, steps all marked new do not make the operation new.
    delete op.status;
    cleanup();
    await openRun(standardRoutes(added), "review");
    expect(screen.getByText("Every step is marked new; how this worked before was not reported.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Before and after, as steps" }));
    expect(screen.getByText("Not reported: how this worked before is unknown.")).toBeInTheDocument();
  });

  it("shows the first three review priorities and the rest on request", async () => {
    const item = (n: number) => ({ title: `Priority ${n}`, why: "w", check: "c", path: "greeter.py", symbol: null, high: false });
    await openRun(standardRoutes(reported({ review_guide: { items: [1, 2, 3, 4].map(item), start_here: [], next_actions: [] } })));
    const region = screen.getByRole("region", { name: "Review first" });
    expect(within(region).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Priority 1", "Priority 2", "Priority 3"]);
    await userEvent.click(within(region).getByRole("button", { name: "Show all 4" }));
    expect(within(region).getAllByRole("heading", { level: 3 })).toHaveLength(4);
  });

  it("says so when the report names no operations", async () => {
    await openRun(standardRoutes(reported()), "review");
    expect(screen.getByText(/names no affected operations/)).toBeInTheDocument();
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
    expect(within(primary).getByRole("link", { name: "All runs" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("navigation", { name: "Run views" })).toBeNull();
    expect(screen.getByRole("button", { name: /Keyboard shortcuts/ })).toBeInTheDocument();
  });

  it("lists the three views of a run in the sidebar, without repeating the repository", async () => {
    await openRun();
    const views = screen.getByRole("navigation", { name: "Run views" });
    expect(screen.getByRole("banner")).toContainElement(views);
    expect(views).not.toHaveTextContent("sample-repo");
    expect(within(views).getAllByRole("link").map((a) => a.querySelector(".sidenav__text")?.textContent)).toEqual([
      "Overview",
      "Review",
      "Files",
    ]);
    await userEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("link", { name: "All runs" }));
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
    expect(screen.getByRole("region", { name: "Summary" })).toHaveTextContent("Written by the agent.");
  });
});

describe("changes view", () => {
  it("shows changed files as a tree with change types and line counts", async () => {
    await openRun(standardRoutes(), "files");
    const tree = screen.getByRole("navigation", { name: "Changed files" });
    // The count is already in the run's status line and the sidebar, so the list does not repeat it.
    expect(within(tree).queryByText(/files changed/)).toBeNull();
    expect(screen.getByText(/does not attribute authorship/)).toBeInTheDocument();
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
    const first = within(diff).getByRole("button", { name: /^Line 1 def greet\(n\):/ });
    expect(within(diff).getByRole("button", { name: /^Line 10 / })).toBeInTheDocument();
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

  it("filters the file list and moves through it with j and k", async () => {
    await openRun(standardRoutes(), "files");
    const tree = screen.getByRole("navigation", { name: "Changed files" });
    // Display order: old/legacy.py, tests/test_greeter.py, greeter.py. The first has a diff.
    expect(within(tree).getByRole("button", { name: /legacy\.py/ })).toHaveAttribute("aria-current", "true");
    await userEvent.keyboard("j");
    await waitFor(() =>
      expect(within(tree).getByRole("button", { name: /test_greeter\.py/ })).toHaveAttribute("aria-current", "true"),
    );
    await userEvent.keyboard("k");
    await waitFor(() =>
      expect(within(tree).getByRole("button", { name: /legacy\.py/ })).toHaveAttribute("aria-current", "true"),
    );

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
