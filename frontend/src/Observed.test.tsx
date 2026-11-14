import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { buildTree, flattenTree } from "./Observed";
import { asDetail } from "./test-fixtures";
import type { ActivityEvent, ChangedFile, EventList, FileList, RunDetail, RunSummary } from "./types";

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

const event = (id: number, summary: string, extra: Partial<ActivityEvent> = {}): ActivityEvent => ({
  id,
  occurred_at: `2026-11-12T10:00:${String(10 + id).padStart(2, "0")}Z`,
  type: "tool",
  tool_name: "Edit",
  status: "ok",
  summary,
  detail: { exit_code: null, duration_ms: 5, test_run: false, subagent: false },
  ...extra,
});

const file = (path: string, extra: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  change_type: "modified",
  content: "text",
  additions: 2,
  deletions: 1,
  diff_truncated: false,
  has_diff: true,
  updated_at: "2026-11-12T10:00:20Z",
  ...extra,
});

const files: ChangedFile[] = [
  file("greeter.py"),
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

const fileList = (list: ChangedFile[] = files): FileList => ({
  files: list,
  total_changed: list.length,
  truncated: false,
  taken_at: "2026-11-12T10:00:20Z",
});

const DIFF_GREETER =
  "--- a/greeter.py\n+++ b/greeter.py\n@@ -1,2 +1,3 @@\n def greet(n):\n-    return n\n+    if not n:\n+        raise ValueError\n";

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

type Route = unknown | (() => unknown);
function mockApi(routes: Record<string, Route>) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url in routes) {
      const value = routes[url];
      return { ok: true, status: 200, json: async () => (typeof value === "function" ? (value as () => unknown)() : value) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function standardRoutes(detail: RunDetail = detailOf(), extra: Record<string, Route> = {}): Record<string, Route> {
  return {
    "/api/runs": [summaryOf({ state: detail.state, report_status: detail.report_status })],
    [`/api/runs/${RUN_ID}`]: detail,
    [`/api/runs/${RUN_ID}/events`]: eventList,
    [`/api/runs/${RUN_ID}/files`]: fileList(),
    [diffUrl("greeter.py")]: diffOf("greeter.py", DIFF_GREETER),
    [diffUrl("tests/test_greeter.py")]: diffOf("tests/test_greeter.py", "--- /dev/null\n+++ b/tests/test_greeter.py\n@@ -0,0 +1 @@\n+def test_x(): pass\n", { change_type: "added" }),
    [diffUrl("old/legacy.py")]: diffOf("old/legacy.py", "--- a/old/legacy.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-gone\n", { change_type: "deleted" }),
    ...extra,
  };
}

async function openRun(routes: Record<string, Route> = standardRoutes()) {
  const fetchMock = mockApi(routes);
  window.location.hash = `#/runs/${RUN_ID}`;
  render(<App />);
  await screen.findByRole("heading", { level: 1 });
  // Wait for the activity and file sections to finish their first load.
  await waitFor(() => expect(screen.queryAllByText("Loading…")).toHaveLength(0));
  return fetchMock;
}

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

describe("observed run page", () => {
  it("separates what ScribeRun observed from what the agent reported", async () => {
    await openRun();
    expect(screen.getByText("Observed by ScribeRun")).toBeInTheDocument();
    expect(screen.getByText("Reported by the agent")).toBeInTheDocument();
    expect(screen.getByText("Run state")).toBeInTheDocument();
    expect(screen.getByText(/Claude Code is working\. This page updates live\./)).toBeInTheDocument();
    expect(screen.getByText("Not verified")).toBeInTheDocument();
    expect(screen.getByText(/do not verify it/)).toBeInTheDocument();
    expect(screen.getByText(/has not reported yet/)).toBeInTheDocument();
  });

  it("never presents a stopped run as verified or correct", async () => {
    await openRun(standardRoutes(detailOf({ state: "stopped", stopped_at: "2026-11-12T10:01:05Z" })));
    expect(screen.getByText(/does not mean the work is correct/)).toBeInTheDocument();
    expect(screen.getByText("Not verified")).toBeInTheDocument();
    expect(screen.queryByText("Verified")).toBeNull();
    const meta = screen.getByRole("complementary", { name: "Run details" });
    expect(within(meta).getByText("1 min 5 s")).toBeInTheDocument();
    expect(within(meta).getByText("claude-session-1")).toBeInTheDocument();
    expect(within(meta).getByText("12 files tracked")).toBeInTheDocument();
  });

  it("titles a run without a report from its prompt and shows the full prompt", async () => {
    await openRun();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Reject empty names in greet().");
    expect(within(screen.getByRole("region", { name: "Prompt" })).getByText(PROMPT)).toBeInTheDocument();
  });

  it("lists tool activity in order with command outcomes", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Activity" });
    const items = within(within(region).getByRole("list", { name: "Tool activity" })).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector(".activity__summary")?.textContent)).toEqual([
      "Read greeter.py",
      "Edit greeter.py",
      "$ uv run pytest -q",
    ]);
    expect(within(items[2]).getByText("Failed · exit 1")).toBeInTheDocument();
    expect(within(items[2]).getByText("Test run")).toBeInTheDocument();
    expect(within(region).getByText(/not that the code is correct/)).toBeInTheDocument();
  });

  it("says when only the latest events are shown", async () => {
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/events`]: { ...eventList, total: 900 } }));
    expect(await screen.findByText(/Showing the latest 3 of 900 events/)).toBeInTheDocument();
  });

  it("shows changed files as a tree with change types and line counts", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Code changes" });
    expect(within(region).getByText("3 files changed")).toBeInTheDocument();
    expect(within(region).getByText(/does not attribute authorship/)).toBeInTheDocument();
    const tree = within(region).getByRole("navigation", { name: "Changed files" });
    expect(within(tree).getByRole("button", { name: /tests\// })).toHaveAttribute("aria-expanded", "true");
    const added = within(tree).getByRole("button", { name: /test_greeter\.py/ });
    expect(within(added).getByText("Added")).toBeInTheDocument();
    expect(within(added).getByText("+5")).toBeInTheDocument();
    expect(within(within(tree).getByRole("button", { name: /legacy\.py/ })).getByText("Deleted")).toBeInTheDocument();
  });

  it("gives each file a readable accessible name (status, name and counts separated)", async () => {
    await openRun();
    expect(screen.getByRole("button", { name: /^Modified greeter\.py/ })).toHaveAccessibleName(
      "Modified greeter.py +2 −1",
    );
  });

  it("opens the first file in tree order that has a diff, skipping uncaptured files", async () => {
    const list = fileList([
      file(".env", { content: "sensitive", has_diff: false }),
      file("logo.png", { content: "binary", has_diff: false }),
      file("src/a.py"),
      file("z.py"),
    ]);
    await openRun(
      standardRoutes(detailOf(), {
        [`/api/runs/${RUN_ID}/files`]: list,
        [diffUrl("src/a.py")]: diffOf("src/a.py", "--- a/src/a.py\n+++ b/src/a.py\n@@ -1 +1 @@\n+first in tree order\n"),
      }),
    );
    expect((await screen.findByLabelText("Diff of src/a.py")).textContent).toContain("first in tree order");
    expect(screen.getByRole("button", { name: /a\.py/ })).toHaveAttribute("aria-current", "true");
  });

  it("shows a file's diff and switches when another file is chosen", async () => {
    await openRun();
    await userEvent.click(screen.getByRole("button", { name: /^Modified greeter\.py/ }));
    const diff = await screen.findByLabelText("Diff of greeter.py");
    expect(diff.textContent).toContain("+    if not n:");
    expect(diff.querySelector(".diff__line--add")).not.toBeNull();
    expect(diff.querySelector(".diff__line--del")).not.toBeNull();
    expect(diff.querySelector(".diff__line--hunk")).not.toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /test_greeter\.py/ }));
    expect((await screen.findByLabelText("Diff of tests/test_greeter.py")).textContent).toContain("+def test_x");
    expect(screen.getByRole("button", { name: /test_greeter\.py/ })).toHaveAttribute("aria-current", "true");
  });

  it("collapses and expands directories", async () => {
    await openRun();
    const dir = screen.getByRole("button", { name: /^tests\// });
    await userEvent.click(dir);
    expect(dir).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /test_greeter\.py/ })).toBeNull();
    await userEvent.click(dir);
    expect(screen.getByRole("button", { name: /test_greeter\.py/ })).toBeInTheDocument();
  });

  it("renders file contents as text, never as HTML", async () => {
    const hostile = "--- a/greeter.py\n+++ b/greeter.py\n@@ -1 +1 @@\n+<img src=x onerror=alert(1)><script>boom()</script>\n";
    await openRun(standardRoutes(detailOf(), { [diffUrl("greeter.py")]: diffOf("greeter.py", hostile) }));
    await userEvent.click(screen.getByRole("button", { name: /^Modified greeter\.py/ }));
    const diff = await screen.findByLabelText("Diff of greeter.py");
    expect(diff.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector("script")).toBeNull();
  });

  it("explains files whose content is not captured, without fetching a diff", async () => {
    const list = fileList([
      file(".env", { content: "sensitive", has_diff: false, additions: 0, deletions: 0 }),
      file("logo.png", { content: "binary", has_diff: false }),
    ]);
    const fetchMock = await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/files`]: list }));
    expect(await screen.findByText(/never stores its content/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /logo\.png/ }));
    expect(await screen.findByText(/Binary file/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/files/diff"))).toBe(false);
  });

  it("flags truncated change lists and truncated diffs", async () => {
    const list = { ...fileList([file("greeter.py", { diff_truncated: true })]), total_changed: 900, truncated: true };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/files`]: list }));
    expect(await screen.findByText(/showing 1 of 900/)).toBeInTheDocument();
    expect(await screen.findByText("Diff truncated")).toBeInTheDocument();
  });

  it("is honest about an incomplete starting-state capture", async () => {
    const baseline = { status: "partial" as const, tracked_files: 3, skipped: { binary: 0, oversize: 0, sensitive: 0, budget: 4 }, note: "Baseline size budget reached." };
    await openRun(standardRoutes(detailOf({ baseline })));
    expect(await screen.findByText(/starting-state capture is partial/)).toBeInTheDocument();
    expect(screen.getByText(/Baseline size budget reached/)).toBeInTheDocument();
  });

  it("explains an empty change list differently when changes were reverted", async () => {
    const empty = fileList([]);
    await openRun(standardRoutes(detailOf({ state: "stopped", code_changed: true }), { [`/api/runs/${RUN_ID}/files`]: empty }));
    expect(await screen.findByText(/none remain compared with the starting state/)).toBeInTheDocument();
  });

  it("mentions the error reason for an errored run", async () => {
    await openRun(standardRoutes(detailOf({ state: "errored", stop_reason: "rate_limit" })));
    expect(screen.getByText(/stopped because of an error \(rate_limit\)/)).toBeInTheDocument();
  });

  it("still shows the agent's report alongside the observed evidence", async () => {
    const report = {
      schema_version: 1, run_id: RUN_ID, task_status: "completed", summary: "Added validation to greet().",
      behavior_changes: [], nodes: [], decisions: [], verification: [], incomplete_work: [], limitations: [],
    };
    await openRun(standardRoutes({ ...detailOf({ state: "stopped" }), report, report_status: "received", task_status: "completed", summary: report.summary }));
    expect(screen.getByRole("region", { name: "Summary" })).toHaveTextContent("Added validation");
    expect(screen.getByRole("region", { name: "Code changes" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Added validation to greet().");
  });

  it("explains a failed events request instead of showing an empty list", async () => {
    const routes = standardRoutes();
    delete routes[`/api/runs/${RUN_ID}/events`];
    await openRun(routes);
    expect(await screen.findByText(/Cannot load activity/)).toBeInTheDocument();
  });
});

describe("live updates", () => {
  it("shows new activity and files without a reload while the run is running", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let calls = 0;
    const growing = () => {
      calls += 1;
      return calls === 1
        ? { total: 1, events: [event(1, "Read greeter.py", { tool_name: "Read" })] }
        : { total: 2, events: [event(1, "Read greeter.py", { tool_name: "Read" }), event(2, "Edit greeter.py")] };
    };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}/events`]: growing }));
    expect(await screen.findByText("Read greeter.py")).toBeInTheDocument();
    expect(screen.queryByText("Edit greeter.py")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    expect(await screen.findByText("Edit greeter.py")).toBeInTheDocument();
  });

  it("stops polling activity and files once the run is no longer running", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const fetchMock = await openRun(standardRoutes(detailOf({ state: "stopped" })));
    await screen.findByText("Read greeter.py");
    const countOf = (suffix: string) => fetchMock.mock.calls.filter(([u]) => String(u).endsWith(suffix)).length;
    const before = { events: countOf("/events"), files: countOf("/files") };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    expect(countOf("/events")).toBe(before.events);
    expect(countOf("/files")).toBe(before.files);
  });

  it("picks up the final state when a running run stops", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let polls = 0;
    const run = () => {
      polls += 1;
      return polls < 2 ? detailOf() : detailOf({ state: "stopped" });
    };
    await openRun(standardRoutes(detailOf(), { [`/api/runs/${RUN_ID}`]: run }));
    expect(await screen.findByText(/Claude Code is working/)).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    await waitFor(() => expect(screen.getByText(/does not mean the work is correct/)).toBeInTheDocument());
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
