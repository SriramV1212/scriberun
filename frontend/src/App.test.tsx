import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { asDetail, noObservation } from "./test-fixtures";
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

const detail: RunDetail = asDetail(summary, {
    schema_version: 1,
    run_id: RUN_ID,
    task_status: "completed",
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
        source_refs: [{ path: "greeter.py", symbol: null }],
      },
      {
        id: "node-2",
        parent_id: "node-1",
        kind: "function",
        name: "greet",
        responsibility: "Returns a greeting for a name.",
        behavior_change: "Validates that the name is non-empty.",
        related_node_ids: ["node-1"],
        source_refs: [{ path: "greeter.py", symbol: "greet" }],
      },
    ],
    decisions: [
      {
        choice: "Raise ValueError",
        reason: "Callers can tell bad input from a valid greeting.",
        alternatives_recorded: ["Return an empty string"],
      },
    ],
    verification: [{ check: "pytest -q", outcome: "passed" }],
    incomplete_work: ["No tests were added for whitespace-only names."],
    // Markup in model-provided text must be rendered as text, never as HTML.
    limitations: ["<img src=x onerror=alert(1)> only happy path tested"],
});

const missingReport: RunSummary = {
  ...summary,
  report_status: "missing",
  task_status: null,
  summary: null,
};

function mockApi(routes: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url in routes) {
        return { ok: true, status: 200, json: async () => routes[url] };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }),
  );
}

async function openRun() {
  mockApi({ "/api/runs": [summary], [`/api/runs/${RUN_ID}`]: detail });
  render(<App />);
  await userEvent.click(await screen.findByText(SUMMARY));
  await screen.findByRole("heading", { level: 1, name: /Added validation to greet\(\)\./ });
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

describe("run page", () => {
  it("shows a task title and repository context instead of the run id", async () => {
    await openRun();
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("Added validation to greet().");
    expect(heading).not.toHaveTextContent(RUN_ID);
    expect(document.title).toBe("Added validation to greet(). · ScribeRun");
    await waitFor(() => expect(window.location.hash).toBe(`#/runs/${RUN_ID}`));
  });

  it("keeps run id and filesystem path in a secondary details panel", async () => {
    await openRun();
    const meta = screen.getByRole("complementary", { name: "Run details" });
    expect(within(meta).getByText(RUN_ID)).toBeInTheDocument();
    expect(within(meta).getByText("/work/sample-repo")).toBeInTheDocument();
    expect(within(meta).getByText("Report only (no activity observed)")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).not.toHaveTextContent("/work/sample-repo");
  });

  it("separates the agent-reported status from independent verification", async () => {
    await openRun();
    expect(screen.getByText("Task status")).toBeInTheDocument();
    expect(screen.getByText("Reported by the agent.")).toBeInTheDocument();
    expect(screen.getByText("Independent verification")).toBeInTheDocument();
    expect(screen.getByText("Not verified")).toBeInTheDocument();
    expect(screen.getByText(/has not verified this report/)).toBeInTheDocument();
    expect(screen.getByText(/No activity was observed for this run/)).toBeInTheDocument();
  });

  it("presents the full summary prominently", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Summary" });
    expect(within(region).getByText(SUMMARY)).toBeInTheDocument();
  });

  it("renders before and after as side-by-side cards with uncertainty called out", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Behavior changes" });
    expect(within(region).getByText("Empty names are rejected")).toBeInTheDocument();
    expect(within(region).getByText("Flow")).toBeInTheDocument();
    const before = within(region).getByRole("heading", { name: "Before" }).parentElement!;
    const after = within(region).getByRole("heading", { name: "After" }).parentElement!;
    expect(before).toHaveTextContent("returned 'Hello, !'");
    expect(after).toHaveTextContent("checks the name");
    expect(after).toHaveTextContent("raises ValueError");
    expect(within(region).getByText("Uncertainty")).toBeInTheDocument();
    expect(within(region).getByText("Callers outside greeter.py were not inspected.")).toBeInTheDocument();
  });

  it("shows missing before-steps as unknown rather than inventing them", async () => {
    const noBefore = structuredClone(detail);
    noBefore.report!.behavior_changes[0].before_steps = [];
    mockApi({ "/api/runs": [summary], [`/api/runs/${RUN_ID}`]: noBefore });
    render(<App />);
    await userEvent.click(await screen.findByText(SUMMARY));
    expect(await screen.findByText("Unknown — not reported.")).toBeInTheDocument();
  });

  it("renders affected components as cards with relationships and source references", async () => {
    await openRun();
    const region = screen.getByRole("region", { name: "Affected components" });
    const cards = within(region).getAllByRole("article");
    expect(cards).toHaveLength(2);
    const greet = cards[1];
    expect(within(greet).getByRole("heading", { name: "greet" })).toBeInTheDocument();
    expect(within(greet).getByText("function")).toBeInTheDocument();
    expect(within(greet).getByText("Inside greeter")).toBeInTheDocument();
    expect(within(greet).getByText("Related: greeter")).toBeInTheDocument();
    expect(within(greet).getByText("Validates that the name is non-empty.")).toBeInTheDocument();
    const refs = within(greet).getByRole("list", { name: "Source references for greet" });
    expect(refs).toHaveTextContent("greeter.py");
    expect(refs).toHaveTextContent("greet");
  });

  it("keeps decisions, checks, incomplete work and limitations in separate sections", async () => {
    await openRun();
    const decisions = screen.getByRole("region", { name: "Decisions" });
    expect(within(decisions).getByText("Raise ValueError")).toBeInTheDocument();
    expect(within(decisions).getByText("Return an empty string")).toBeInTheDocument();

    const checks = screen.getByRole("region", { name: "Checks reported by the agent" });
    expect(within(checks).getByText("pytest -q")).toBeInTheDocument();
    expect(within(checks).getByText("Passed")).toBeInTheDocument();

    const incomplete = screen.getByRole("region", { name: "Incomplete work" });
    expect(incomplete).toHaveTextContent("No tests were added for whitespace-only names.");

    const limitations = screen.getByRole("region", { name: "Limitations" });
    expect(limitations).toHaveTextContent("only happy path tested");
    expect(limitations).not.toHaveTextContent("No tests were added");
  });

  it("escapes model-provided text instead of rendering it as HTML", async () => {
    await openRun();
    const limitations = screen.getByRole("region", { name: "Limitations" });
    expect(limitations.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
  });

  it("keeps the raw report JSON in a collapsed technical section", async () => {
    await openRun();
    const details = screen.getByText("Technical details: raw report JSON").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(within(details).getByLabelText("Raw report JSON").textContent).toContain(`"run_id": "${RUN_ID}"`);
  });

  it("shows Analysis unavailable, not made-up content, when there is no report", async () => {
    const noReport: RunDetail = asDetail(missingReport, null);
    mockApi({ "/api/runs": [missingReport], [`/api/runs/${RUN_ID}`]: noReport });
    render(<App />);
    await userEvent.click(await screen.findByText("No report was received for this run."));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Analysis unavailable" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/No structured report was received/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Summary" })).toBeNull();
    expect(screen.getByText("Not verified")).toBeInTheDocument();
  });

  it("returns to the run list from the breadcrumb", async () => {
    await openRun();
    await userEvent.click(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Runs" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Runs" })).toBeInTheDocument();
  });

  it("shows an error when the run cannot be loaded", async () => {
    mockApi({ "/api/runs": [summary] });
    render(<App />);
    await userEvent.click(await screen.findByText(SUMMARY));
    expect(await screen.findByRole("alert")).toHaveTextContent(/HTTP 404/);
  });
});
