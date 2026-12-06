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
// Older reports have no title of their own: the first sentence becomes it, without its period.
const TITLE = "Added validation to greet()";
const REST = "Empty and whitespace-only names now raise ValueError instead of producing a malformed greeting.";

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
  await userEvent.click(await screen.findByText(TITLE));
  await screen.findByRole("heading", { level: 1, name: TITLE });
}

/** Switch view through the sidebar, as a reader would. */
async function openView(name: "Overview" | "Files") {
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

  it("lists runs with a title, the rest of the summary, the agent-reported status and time", async () => {
    mockApi({ "/api/runs": [summary] });
    render(<App />);
    const link = await screen.findByRole("link", { name: new RegExp(TITLE.replace(/[()]/g, "\\$&")) });
    expect(link).toHaveAttribute("href", `#/runs/${RUN_ID}`);
    expect(within(link).getByText("Completed")).toBeInTheDocument();
    expect(within(link).getByText(TITLE)).toBeInTheDocument();
    expect(within(link).getByText(REST)).toBeInTheDocument();
    // The time shown is the last update, like the column heading says.
    expect(link.querySelector("time")).toHaveAttribute("datetime", "2026-11-11T12:05:00Z");
    expect(screen.getByRole("heading", { level: 1, name: "Runs" })).toBeInTheDocument();
    expect(screen.getByText(/^1 run\. The status is the agent's own report\./)).toBeInTheDocument();
  });

  it("keeps the full title reachable when the row cuts it to one line", async () => {
    mockApi({ "/api/runs": [summary] });
    render(<App />);
    // Visual truncation is CSS (ellipsis); the full text stays in the DOM and the tooltip.
    expect(await screen.findByText(TITLE)).toHaveAttribute("title", TITLE);
  });

  it("marks runs without a report as Analysis unavailable, without inventing a title", async () => {
    mockApi({ "/api/runs": [missingReport] });
    render(<App />);
    expect(await screen.findByText("Analysis unavailable")).toBeInTheDocument();
    expect(screen.getByText("Untitled run")).toBeInTheDocument();
  });

  it("searches, says when nothing matches and clears the search, keeping it in the address", async () => {
    const other: RunSummary = { ...summary, run_id: "22222222-2222-4222-8222-222222222222", title: "Retry failed webhooks", summary: "Adds a queue." };
    mockApi({ "/api/runs": [summary, other] });
    render(<App />);
    const search = await screen.findByRole("searchbox", { name: "Search runs" });
    expect(screen.queryByRole("combobox", { name: "Repository" })).toBeNull(); // one repository: nothing to filter
    await userEvent.type(search, "webhook");
    await waitFor(() => expect(screen.getAllByRole("link", { name: /Retry failed webhooks/ })).toHaveLength(1));
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.getByText(/^1 of 2 runs/)).toBeInTheDocument();
    expect(window.location.hash).toBe("#/?q=webhook");
    expect(screen.getByText("webhook", { selector: "mark" })).toBeInTheDocument();

    await userEvent.type(search, "zzz");
    expect(await screen.findByText("No runs match “webhookzzz”")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(await screen.findByText(TITLE)).toBeInTheDocument();
    expect(window.location.hash).toBe("#/");
  });

  it("filters by repository only when there is more than one, and sorts from the menu", async () => {
    const other: RunSummary = {
      ...summary,
      run_id: "22222222-2222-4222-8222-222222222222",
      repository: { id: "r2", name: "web-app", path: "/work/web-app" },
      title: "Fix the login redirect",
      created_at: "2026-11-10T12:00:00Z",
      updated_at: "2026-11-10T12:05:00Z",
    };
    mockApi({ "/api/runs": [summary, other] });
    render(<App />);
    const repo = await screen.findByRole("combobox", { name: "Repository" });
    // With several repositories each row names its own.
    expect(screen.getAllByRole("link", { name: /web-app|sample-repo/ })).toHaveLength(2);
    await userEvent.selectOptions(repo, "r2");
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
    expect(screen.getByText("Fix the login redirect")).toBeInTheDocument();
    await userEvent.selectOptions(repo, "");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Sort" }), "oldest");
    await waitFor(() => expect(window.location.hash).toBe("#/?sort=oldest"));
    const titles = screen.getAllByRole("listitem").map((item) => item.querySelector(".run-row__title")?.textContent);
    expect(titles).toEqual(["Fix the login redirect", TITLE]);
  });

  it("moves between runs with j and k and lists only the keys that work on the page", async () => {
    const other: RunSummary = { ...summary, run_id: "22222222-2222-4222-8222-222222222222", title: "Retry failed webhooks", created_at: "2026-11-10T12:00:00Z" };
    mockApi({ "/api/runs": [summary, other] });
    render(<App />);
    await screen.findByText(TITLE);
    await userEvent.keyboard("j");
    expect(document.activeElement).toHaveTextContent(TITLE);
    await userEvent.keyboard("j");
    expect(document.activeElement).toHaveTextContent("Retry failed webhooks");
    await userEvent.keyboard("k");
    expect(document.activeElement).toHaveTextContent(TITLE);
    await userEvent.keyboard("?");
    const panel = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(panel).toHaveTextContent("Next and previous run");
    expect(panel).not.toHaveTextContent("Filter files");
  });

  it("reports an unreachable API as an alert", async () => {
    mockApi({});
    render(<App />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Cannot reach the ScribeRun API/);
    expect(alert).toHaveTextContent("docker compose up -d");
  });

  it("exposes landmarks and a skip link", async () => {
    mockApi({ "/api/runs": [] });
    render(<App />);
    expect(await screen.findByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Skip to content" })).toBeInTheDocument();
  });
});

/** Open the Details panel from the run header and return it. */
async function openDetails() {
  await userEvent.click(screen.getByRole("button", { name: "Details" }));
  return screen.getByRole("dialog", { name: "Run details" });
}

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
    expect(heading).toHaveTextContent(TITLE);
    expect(heading).not.toHaveTextContent(RUN_ID);
    expect(document.title).toBe(`${TITLE} · ScribeRun`);
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}`));
  });

  it("offers two views as links, with the overview current", async () => {
    await openRun();
    const tabs = screen.getByRole("navigation", { name: "Run views" });
    const links = within(tabs).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([`#/runs/${RUN_ID}`, `#/runs/${RUN_ID}/files`]);
    expect(links[0]).toHaveAttribute("aria-current", "page");
  });

  it("keeps run id and filesystem path in the Details panel", async () => {
    await openRun();
    expect(screen.queryByText(RUN_ID)).toBeNull();
    const panel = await openDetails();
    expect(within(panel).getByText(RUN_ID)).toBeVisible();
    expect(within(panel).getByText("/work/sample-repo")).toBeInTheDocument();
    expect(within(panel).getByText("Report only (no activity observed)")).toBeInTheDocument();
    expect(within(panel).getByText("v1")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveTextContent("/work/sample-repo");
  });

  it("labels the status as reported by the agent and keeps the two test sources apart", async () => {
    await openRun();
    const meta = screen.getByLabelText("Run status");
    const status = within(meta).getByText("Completed").closest(".run-status");
    expect(status).toHaveAttribute("title", expect.stringContaining("Reported by the agent, not verified."));
    expect(status).toHaveAttribute("title", expect.stringContaining("No activity was observed for this run."));
    // Nothing was observed for this run, so it says so once and shows no observed test line.
    expect(within(meta).getAllByText("Report only")).toHaveLength(1);
    // The header names the claim as a claim: no test command was observed.
    await userEvent.click(within(meta).getByRole("button", { name: "1 check reported passed" }));
    const tests = within(screen.getByRole("dialog", { name: "Run details" })).getByRole("region", { name: "Tests and checks" });
    expect(within(tests).queryByText("Observed")).toBeNull();
    const reported = within(tests).getByRole("region", { name: "Checks reported by the agent" });
    expect(within(reported).getByText("pytest -q")).toBeInTheDocument();
    expect(within(reported).getByText("Reported")).toBeInTheDocument();
    expect(within(reported).getByText(/^Passed/)).toBeInTheDocument();
  });

  it("gives the summary once, after its first sentence became the title, and says who wrote it", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Summary" });
    expect(region).not.toHaveTextContent(TITLE);
    expect(region).toHaveTextContent(REST);
    await userEvent.click(within(region).getByRole("button", { name: "Where this comes from" }));
    expect(within(region).getByRole("note")).toHaveTextContent("the agent's own report");
  });

  it("names the repository once, in the run's status line, not in the sidebar", async () => {
    await openRun();
    expect(within(screen.getByLabelText("Run status")).getByText("sample-repo")).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Run views" })).queryByText("sample-repo")).toBeNull();
  });

  it("keeps decisions in the Details panel, with the reason and alternatives", async () => {
    await openRun();
    expect(screen.queryByText("Raise ValueError")).toBeNull();
    const panel = within(await openDetails()).getByRole("region", { name: "Decisions" });
    expect(within(panel).getByText("Raise ValueError")).toBeVisible();
    expect(within(panel).getByText(/Callers can tell bad input/)).toBeVisible();
    expect(within(panel).getByText(/Alternatives considered: Return an empty string/)).toBeVisible();
  });

  it("lists unfinished work as an action, limitations as concerns, and invents nothing", async () => {
    await openRun();
    const actions = screen.getByRole("region", { name: "Action required" });
    expect(within(actions).getAllByRole("listitem").map((li) => li.textContent?.trim())).toEqual([
      "Finish: No tests were added for whitespace-only names.",
    ]);
    // The agent's own items carry no Observed mark.
    expect(within(actions).queryByText("Observed")).toBeNull();
    const concerns = screen.getByRole("region", { name: "Concerns and limitations" });
    const limitation = within(concerns).getByText(/<img src=x onerror=alert\(1\)>/).closest("li")!;
    // Markup in model-provided text is shown as text, never rendered as HTML.
    expect(document.querySelector("img")).toBeNull();
    expect(concerns).not.toHaveTextContent("No tests were added");
    expect(screen.queryByRole("region", { name: "Review first" })).toBeNull();
    expect(limitation).toBeInTheDocument();
  });

  it("keeps the raw report JSON collapsed in the Details panel", async () => {
    await openRun();
    await openDetails();
    const panel = await expand("Raw report JSON");
    expect(within(panel).getByLabelText("Raw report JSON").textContent).toContain(`"run_id": "${RUN_ID}"`);
  });

  it("returns to the run list from the sidebar", async () => {
    await openRun();
    await userEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("link", { name: "Runs" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Runs" })).toBeInTheDocument();
  });

  it("shows an error when the run cannot be loaded", async () => {
    mockApi({ "/api/runs": [summary] });
    render(<App />);
    await userEvent.click(await screen.findByText(TITLE));
    expect(await screen.findByRole("alert")).toHaveTextContent(/HTTP 404/);
  });
});

describe("an older report's behavior change, on the overview", () => {
  it("shows before and now side by side with what was not verified", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Behavioral changes" });
    const change = within(region).getByRole("heading", { name: "Empty names are rejected" }).closest("li")!;
    const before = within(change).getByRole("heading", { name: "Before" }).parentElement!;
    const now = within(change).getByRole("heading", { name: "After" }).parentElement!;
    expect(before).toHaveTextContent("returned 'Hello, !'");
    expect(now).toHaveTextContent("checks the name");
    expect(now).toHaveTextContent("raises ValueError");
    expect(within(change).getByText("Not verified")).toBeInTheDocument();
    expect(within(change).getByText("Callers outside greeter.py were not inspected.")).toBeInTheDocument();
  });

  it("says the earlier behavior was not reported rather than inventing it", async () => {
    const noBefore = structuredClone(detail);
    noBefore.report!.behavior_changes[0].before_steps = [];
    await openRun(noBefore);
    const region = screen.getByRole("region", { name: "Behavioral changes" });
    expect(within(region).queryByRole("heading", { name: "Before" })).toBeNull();
    expect(within(region).getByText("The earlier behavior was not reported.")).toBeInTheDocument();
  });

  it("links a change that names a file to it", async () => {
    const run = structuredClone(detail);
    run.report!.behavior_changes[0].paths = ["greeter.py"];
    await openRun(run);
    const files = screen.getByRole("list", { name: "Files for Empty names are rejected" });
    expect(within(files).getByRole("link", { name: "greeter.py" })).toHaveAttribute("href", `#/runs/${RUN_ID}/files?file=greeter.py`);
  });
});

describe("a file's behavioral change, linked from Files", () => {
  async function openFileOfChange() {
    const run = structuredClone(detail);
    run.report!.behavior_changes[0].paths = ["greeter.py"];
    await openRun(run);
    await openView("Files");
  }

  it("links to the behavioral change on the Overview instead of repeating it", async () => {
    await openFileOfChange();
    expect(screen.queryByRole("region", { name: "Behavior across files" })).toBeNull();
    const link = await screen.findByRole("link", { name: /Empty names are rejected/ });
    expect(link.getAttribute("href")).toMatch(new RegExp(`^#/runs/${RUN_ID}\\?behavior=`));
  });

  it("opens the Overview with that change brought into view and marked", async () => {
    await openFileOfChange();
    await userEvent.click(await screen.findByRole("link", { name: /Empty names are rejected/ }));
    const region = await screen.findByRole("region", { name: "Behavioral changes" });
    const item = within(region).getByRole("heading", { name: "Empty names are rejected" }).closest("li")!;
    expect(item).toHaveClass("bhv--target");
    await waitFor(() => expect(item).toHaveFocus());
  });
});

describe("changes of a report-only run", () => {
  it("lists the files the older report names, explained by their components", async () => {
    await openRun();
    await openView("Files");
    const explorer = screen.getByRole("navigation", { name: "Changed files" });
    // Nothing was observed for this run, so the report's files are listed, never as captured changes.
    expect(within(explorer).getByRole("button", { name: /greeter\.py/ })).toHaveTextContent("Not observed");
    const pane = screen.getByRole("article", { name: "File greeter.py" });
    expect(pane).toHaveTextContent("Explained in the report, not observed");
    expect(pane).toHaveTextContent("ScribeRun did not observe this run, so there is no captured diff.");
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
    await userEvent.click(await screen.findByText("Untitled run"));
    await screen.findByRole("heading", { level: 1, name: "Untitled run" });
  }

  it("shows Analysis unavailable, not made-up content", async () => {
    await openMissing();
    expect(screen.getByText(/No report was received for this run/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Summary" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Review first" })).toBeNull();
    expect(screen.getByLabelText("Run status")).toHaveTextContent("Analysis unavailable");
  });

  it("explains the gap in both views instead of leaving it blank", async () => {
    await openMissing();
    expect(screen.getByText(/No activity was observed for this run/)).toBeInTheDocument();
    await openView("Files");
    expect(screen.getByText(/did not observe this run/)).toBeInTheDocument();
  });
});
