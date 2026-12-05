import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { asDetail, mockApi, noObservation, reportOf } from "./test-fixtures";
import type { RunDetail, RunSummary } from "./types";

const RUN_ID = "11111111-1111-4111-8111-111111111111";
const SUMMARY =
  "Added validation to greet(). Empty and whitespace-only names now raise ValueError instead of " +
  "producing a malformed greeting.";

const summary: RunSummary = {
  run_id: RUN_ID,
  repository: { id: "r1", name: "sample-repo", path: "/work/sample-repo" },
  state: "unobserved",
  report_status: "received",
  task_status: "completed",
  summary: SUMMARY,
  created_at: "2026-11-11T12:00:00Z",
  updated_at: "2026-11-11T12:05:00Z",
  ...noObservation,
};

// A report written before schema version 2: no review guide, file notes or node links.
const detail: RunDetail = asDetail(
  summary,
  reportOf(RUN_ID, {
    summary: SUMMARY,
    behavior_changes: [
      {
        id: "change-1",
        title: "Empty names are rejected",
        description: "greet() raises ValueError.",
        representation: "flow",
        before_steps: ["returned 'Hello, !'"],
        after_steps: ["checks the name", "raises ValueError"],
        uncertainties: ["Callers outside greeter.py were not inspected."],
        node_ids: [],
        interactions: [],
        paths: [],
      },
    ],
    nodes: [
      {
        id: "node-1",
        parent_id: null,
        kind: "module",
        name: "greeter",
        responsibility: "Builds greetings.",
        behavior_change: "unchanged",
        related_node_ids: ["node-2"],
        source_refs: [{ path: "greeter.py", symbol: null, role: null }],
        group: null,
        relations: [],
      },
      {
        id: "node-2",
        parent_id: "node-1",
        kind: "function",
        name: "greet",
        responsibility: "Returns a greeting for a name.",
        behavior_change: "Validates that the name is non-empty.",
        related_node_ids: ["node-1"],
        source_refs: [{ path: "greeter.py", symbol: "greet", role: null }],
        group: null,
        relations: [],
      },
    ],
    decisions: [
      {
        choice: "Raise ValueError",
        reason: "Callers can tell bad input from a valid greeting.",
        alternatives_recorded: ["Return an empty string"],
      },
    ],
    verification: [{ check: "pytest -q", outcome: "passed", evidence: null }],
    incomplete_work: ["No tests were added for whitespace-only names."],
    // Markup in model-provided text must be rendered as text, never as HTML.
    limitations: ["<img src=x onerror=alert(1)> only happy path tested"],
  }),
);

const missingReport: RunSummary = {
  ...summary,
  report_status: "missing",
  task_status: null,
  summary: null,
};

async function openRun(run: RunDetail = detail) {
  mockApi({ "/api/runs": [summary], [`/api/runs/${RUN_ID}`]: run });
  render(<App />);
  await userEvent.click(await screen.findByText(SUMMARY));
  await screen.findByRole("heading", { level: 1, name: /Added validation to greet\(\)\./ });
}

/** Switch view through the sidebar, as a reader would. */
async function openView(name: "Overview" | "Review" | "Files") {
  const tabs = screen.getByRole("navigation", { name: "Run views" });
  await userEvent.click(within(tabs).getByRole("link", { name: new RegExp(`^${name}`) }));
  await waitFor(() => expect(within(tabs).getByRole("link", { name: new RegExp(`^${name}`) })).toHaveAttribute("aria-current", "page"));
}

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("run list", () => {
  it("shows an empty state when there are no runs", async () => {
    mockApi({ "/api/runs": [] });
    render(<App />);
    expect(await screen.findByText("No runs yet")).toBeInTheDocument();
    expect(screen.getByText(/record_run/)).toBeInTheDocument();
  });

  it("lists runs with repository, agent-reported status, summary and time", async () => {
    mockApi({ "/api/runs": [summary] });
    render(<App />);
    const link = await screen.findByRole("link", { name: /sample-repo/ });
    expect(link).toHaveAttribute("href", `#/runs/${RUN_ID}`);
    expect(within(link).getByText("Completed")).toBeInTheDocument();
    expect(within(link).getByText(SUMMARY)).toBeInTheDocument();
    expect(link.querySelector("time")).toHaveAttribute("datetime", "2026-11-11T12:00:00Z");
    expect(screen.getByRole("heading", { level: 1, name: "Runs" })).toBeInTheDocument();
    expect(screen.getByText(/1 recorded run, newest first/)).toBeInTheDocument();
  });

  it("keeps the full summary reachable when the row clamps it", async () => {
    mockApi({ "/api/runs": [summary] });
    render(<App />);
    // Visual truncation is CSS (line-clamp); the full text stays in the DOM and the tooltip.
    expect(await screen.findByText(SUMMARY)).toHaveAttribute("title", SUMMARY);
  });

  it("marks runs without a report as Analysis unavailable", async () => {
    mockApi({ "/api/runs": [missingReport] });
    render(<App />);
    expect(await screen.findByText("Analysis unavailable")).toBeInTheDocument();
    expect(screen.getByText("No report was received for this run.")).toBeInTheDocument();
  });

  it("reports an unreachable API as an alert", async () => {
    mockApi({});
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Cannot reach the ScribeRun API/);
  });

  it("exposes landmarks and a skip link", async () => {
    mockApi({ "/api/runs": [] });
    render(<App />);
    expect(await screen.findByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Skip to content" })).toBeInTheDocument();
  });
});

/** Open a collapsed section by its toggle and return its panel. */
async function expand(name: RegExp | string) {
  const toggle = screen.getByRole("button", { name });
  await userEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  return document.getElementById(toggle.getAttribute("aria-controls")!)!;
}

describe("run page for a report-only run", () => {
  it("shows a task title and repository context instead of the run id", async () => {
    await openRun();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("Added validation to greet().");
    expect(heading).not.toHaveTextContent(RUN_ID);
    expect(document.title).toBe("Added validation to greet(). · ScribeRun");
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}`));
  });

  it("offers three views as links, with the overview current", async () => {
    await openRun();
    const tabs = screen.getByRole("navigation", { name: "Run views" });
    const links = within(tabs).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      `#/runs/${RUN_ID}`,
      `#/runs/${RUN_ID}/review`,
      `#/runs/${RUN_ID}/files`,
    ]);
    expect(links[0]).toHaveAttribute("aria-current", "page");
  });

  it("keeps run id and filesystem path in a collapsed details section", async () => {
    await openRun();
    expect(screen.queryByText(RUN_ID)).not.toBeVisible();
    const panel = await expand("Run details");
    expect(within(panel).getByText(RUN_ID)).toBeVisible();
    expect(within(panel).getByText("/work/sample-repo")).toBeInTheDocument();
    expect(within(panel).getByText("Report only (no activity observed)")).toBeInTheDocument();
    expect(within(panel).getByText("v1")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveTextContent("/work/sample-repo");
  });

  it("labels the status as reported by the agent and keeps the two test sources apart", async () => {
    await openRun();
    const meta = screen.getByLabelText("Run status");
    expect(within(meta).getByText("Completed")).toHaveAttribute("title", "Task status reported by the agent");
    // Nothing was observed for this run, so it says so once and shows no observed test line.
    expect(within(meta).getByText("Report only")).toHaveAttribute("title", "No activity was observed for this run.");
    const tests = screen.getByRole("region", { name: "Tests" });
    expect(within(tests).queryByText("Observed")).toBeNull();
    const reported = within(tests).getByRole("region", { name: "Checks reported by the agent" });
    expect(within(reported).getByText("pytest -q")).toBeInTheDocument();
    expect(within(reported).getByText(/^Reported passed/)).toBeInTheDocument();
  });

  it("gives the summary once, after its first sentence became the title, and says who wrote it", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Summary" });
    expect(region).not.toHaveTextContent("Added validation to greet().");
    expect(region).toHaveTextContent(
      "Empty and whitespace-only names now raise ValueError instead of producing a malformed greeting.",
    );
    expect(region).toHaveTextContent("Written by the agent. Anything marked Observed was recorded by ScribeRun.");
  });

  it("names the repository once, in the run's status line, not in the sidebar", async () => {
    await openRun();
    expect(within(screen.getByLabelText("Run status")).getByText("sample-repo")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Run views" })).queryByText("sample-repo")).toBeNull();
  });

  it("keeps decisions collapsed, with the reason and alternatives one click away", async () => {
    await openRun();
    expect(screen.queryByText("Raise ValueError")).not.toBeVisible();
    const panel = await expand(/^Decisions/);
    expect(within(panel).getByText("Raise ValueError")).toBeVisible();
    expect(within(panel).getByText(/Callers can tell bad input/)).toBeVisible();
    expect(within(panel).getByText(/Alternatives considered: Return an empty string/)).toBeVisible();
  });

  it("lists incomplete work as a concern and limitations on their own, as text", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Concerns and limitations" });
    const incomplete = within(region).getByText(/No tests were added for whitespace-only names\./).closest("li")!;
    expect(incomplete).toHaveTextContent("Incomplete:");
    // The agent's own concerns carry no Observed mark.
    expect(within(incomplete).queryByText("Observed")).toBeNull();
    const limitation = within(region).getByText(/<img src=x onerror=alert\(1\)>/).closest("li")!;
    // Markup in model-provided text is shown as text, never rendered as HTML.
    expect(document.querySelector("img")).toBeNull();
    expect(limitation).not.toHaveTextContent("No tests were added");
  });

  it("does not invent review priorities when none were reported", async () => {
    await openRun();
    expect(screen.queryByRole("region", { name: "Review first" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Next steps" })).toBeNull();
  });

  it("keeps the raw report JSON collapsed", async () => {
    await openRun();
    const panel = await expand("Raw report JSON");
    expect(within(panel).getByLabelText("Raw report JSON").textContent).toContain(`"run_id": "${RUN_ID}"`);
  });

  it("returns to the run list from the sidebar", async () => {
    await openRun();
    await userEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("link", { name: "All runs" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Runs" })).toBeInTheDocument();
  });

  it("shows an error when the run cannot be loaded", async () => {
    mockApi({ "/api/runs": [summary] });
    render(<App />);
    await userEvent.click(await screen.findByText(SUMMARY));
    expect(await screen.findByRole("alert")).toHaveTextContent(/HTTP 404/);
  });
});

describe("an older report's behavior change, as an operation in Review", () => {
  async function openComparison(run: RunDetail = detail) {
    await openRun(run);
    await openView("Review");
    expect(screen.getByRole("heading", { level: 2, name: "Empty names are rejected" })).toBeInTheDocument();
    return screen.getByRole("region", { name: "Before and after" });
  }

  it("lists the operation on the overview, linking to it in Review", async () => {
    await openRun();
    const operations = screen.getByRole("region", { name: "Affected operations" });
    const link = within(operations).getByRole("link", { name: "Empty names are rejected" });
    expect(link).toHaveAttribute("href", `#/runs/${RUN_ID}/review?op=change-1`);
    expect(operations).toHaveTextContent("greet() raises ValueError.");
  });

  it("renders before and after side by side with uncertainty called out", async () => {
    const region = await openComparison();
    const before = within(region).getByRole("heading", { name: "Before" }).parentElement!;
    const after = within(region).getByRole("heading", { name: "After" }).parentElement!;
    expect(before).toHaveTextContent("returned 'Hello, !'");
    expect(after).toHaveTextContent("checks the name");
    expect(after).toHaveTextContent("raises ValueError");
    expect(screen.getByText("Uncertain")).toBeInTheDocument();
    expect(screen.getByText("Callers outside greeter.py were not inspected.")).toBeInTheDocument();
  });

  it("marks only what differs (only before or new) and can hide the unchanged steps", async () => {
    const run = structuredClone(detail);
    run.report!.behavior_changes[0].before_steps = ["read the name", "return greeting"];
    run.report!.behavior_changes[0].after_steps = ["read the name", "reject empty names", "Return greeting."];
    const region = await openComparison(run);
    const before = within(region).getByRole("heading", { name: "Before" }).parentElement!;
    const after = within(region).getByRole("heading", { name: "After" }).parentElement!;
    // Unchanged steps carry no word; only a difference is labelled.
    expect(within(before).queryByText("Unchanged")).toBeNull();
    expect(within(after).getByText("reject empty names").closest("li")).toHaveTextContent("New");
    expect(within(after).getByText("Return greeting.").closest("li")).toHaveTextContent(/^\d?Return greeting\.$/);

    await userEvent.click(within(region).getByRole("checkbox", { name: /Show only what differs/ }));
    expect(within(after).queryByText("read the name")).toBeNull();
    expect(within(after).getByText("reject empty names")).toBeInTheDocument();
    expect(within(before).getByText("Nothing differs on this side.")).toBeInTheDocument();
  });

  it("highlights the matching step on the other side when one is pointed at", async () => {
    const run = structuredClone(detail);
    run.report!.behavior_changes[0].before_steps = ["read the name", "return greeting"];
    run.report!.behavior_changes[0].after_steps = ["validate", "read the name"];
    const region = await openComparison(run);
    const [inBefore, inAfter] = within(region).getAllByText("read the name").map((el) => el.closest("li")!);
    await userEvent.hover(inBefore);
    expect(inBefore).toHaveClass("step--active");
    expect(inAfter).toHaveClass("step--active");
    await userEvent.unhover(inBefore);
    expect(inAfter).not.toHaveClass("step--active");
  });

  it("shows missing before-steps as not reported rather than inventing them", async () => {
    const noBefore = structuredClone(detail);
    noBefore.report!.behavior_changes[0].before_steps = [];
    const region = await openComparison(noBefore);
    expect(within(region).getByText("Not reported: how this worked before is unknown.")).toBeInTheDocument();
  });

  it("draws no diagram for a change reported without calls between components", async () => {
    await openComparison();
    expect(screen.queryByRole("region", { name: "Flow" })).toBeNull();
  });
});

describe("changes of a report-only run", () => {
  it("lists the files the older report names, explained by their components", async () => {
    await openRun();
    await openView("Files");
    const explorer = screen.getByRole("navigation", { name: "Changed files" });
    expect(within(explorer).getByRole("button", { name: /greeter\.py/ })).toHaveTextContent("No change observed");
    const pane = screen.getByRole("article", { name: "File greeter.py" });
    expect(pane).toHaveTextContent("No change observed");
    expect(pane).toHaveTextContent("ScribeRun did not observe a change to this file in this run, so there is no diff.");
    // The changed component stands in for a logic change; the unchanged module does not.
    const changes = within(pane).getByRole("list", { name: "Logic changes" });
    expect(within(changes).queryByText("greeter")).toBeNull();
    // A change to behavior is open on arrival; without a diff there is no line to link to.
    const row = within(changes).getByRole("button", { name: /greet/ });
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(within(changes).getByText("Validates that the name is non-empty.")).toBeVisible();
    expect(within(changes).queryByRole("button", { name: /Show line|Show in/ })).toBeNull();
    await userEvent.click(row);
    expect(within(changes).getByText("Validates that the name is non-empty.")).not.toBeVisible();
  });
});

describe("run without a report", () => {
  async function openMissing() {
    const noReport: RunDetail = asDetail(missingReport, null);
    mockApi({ "/api/runs": [missingReport], [`/api/runs/${RUN_ID}`]: noReport });
    render(<App />);
    await userEvent.click(await screen.findByText("No report was received for this run."));
    await screen.findByRole("heading", { level: 1, name: "Analysis unavailable" });
  }

  it("shows Analysis unavailable, not made-up content", async () => {
    await openMissing();
    expect(screen.getByText(/No structured report was received/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Summary" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Review first" })).toBeNull();
    expect(screen.getByLabelText("Run status")).toHaveTextContent("Analysis unavailable");
  });

  it("explains the gap in every view instead of leaving it blank", async () => {
    await openMissing();
    expect(screen.getByText(/No activity was observed for this run/)).toBeInTheDocument();
    await openView("Review");
    expect(screen.getByText(/so there are no operations to review/)).toBeInTheDocument();
    await openView("Files");
    expect(screen.getByText(/did not observe this run/)).toBeInTheDocument();
  });
});
