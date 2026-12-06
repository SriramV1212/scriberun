import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { asDetail } from "./test-fixtures";
import type { RunDetail, RunSummary, RunUsage } from "./types";

const RUN_ID = "33333333-3333-4333-8333-333333333333";
const TITLE = "Token usage (development)";

const summary: RunSummary = {
  run_id: RUN_ID,
  repository: { id: "r1", name: "sample-repo", path: "/work/sample-repo" },
  state: "stopped",
  report_status: "missing",
  task_status: null,
  summary: null,
  created_at: "2026-11-14T10:00:00Z",
  updated_at: "2026-11-14T10:05:00Z",
  session_id: "s1",
  code_changed: true,
  files_changed: 1,
  prompt_excerpt: "Add validation to greet()",
};

const usage: RunUsage = {
  measured_at: "2026-11-14T10:05:00Z",
  completeness: "complete",
  notes: [],
  tokens: { input: 12, output: 3_400, cache_creation: 2_000, cache_read: 150_000 },
  model_turns: 7,
  models: ["claude-sonnet-5-5"],
  report: { calls: 1, input_chars: 9_000, estimated_tokens: 2_250, message_output_tokens: 3_000 },
};

function detailOf(overrides: Partial<RunDetail> = {}): RunDetail {
  return {
    ...asDetail(summary, null),
    prompt: "Add validation to greet()",
    dev_metrics: true,
    usage,
    ...overrides,
  };
}

function mockApi(detail: RunDetail | (() => RunDetail)) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = (value: unknown) => ({ ok: true, status: 200, json: async () => value });
      if (url === `/api/runs/${RUN_ID}`) return body(typeof detail === "function" ? detail() : detail);
      if (url.endsWith("/events")) return body({ events: [], total: 0 });
      if (url.endsWith("/files")) return body({ files: [], total_changed: 0, truncated: false, taken_at: null });
      return { ok: false, status: 404, json: async () => ({}) };
    }),
  );
}

async function openRun(detail: RunDetail | (() => RunDetail)) {
  mockApi(detail);
  window.location.hash = `#/runs/${RUN_ID}`;
  render(<App />);
  await screen.findByRole("heading", { level: 1 });
  await waitFor(() => expect(screen.queryAllByText("Loading…")).toHaveLength(0));
  // Token usage is secondary detail: it sits in a closed section of the Details panel.
  await userEvent.click(screen.getByRole("button", { name: "Details" }));
  const toggle = screen.queryByRole("button", { name: "Token usage (development only)" });
  if (toggle) await userEvent.click(toggle);
}

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("token usage panel", () => {
  it("is absent when development metrics are disabled", async () => {
    await openRun(detailOf({ dev_metrics: false, usage: null }));
    expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
    expect(screen.queryByRole("button", { name: /Token usage/ })).toBeNull();
    expect(screen.queryByText(/token/i)).toBeNull();
  });

  it("stays absent even if usage data were present but the server reports metrics off", async () => {
    await openRun(detailOf({ dev_metrics: false, usage }));
    expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
  });

  it("shows the four token counts and model turns", async () => {
    await openRun(detailOf());
    const region = screen.getByRole("region", { name: TITLE });
    const figure = (label: string) => within(region).getByText(label).parentElement!;
    expect(figure("Input (fresh)")).toHaveTextContent("12");
    expect(figure("Cache creation")).toHaveTextContent("2,000");
    expect(figure("Cache read")).toHaveTextContent("150,000");
    expect(figure("Output")).toHaveTextContent("3,400");
    expect(figure("Model turns")).toHaveTextContent("7");
    expect(within(region).getByText("Measured")).toBeInTheDocument();
    expect(within(region).getByText("claude-sonnet-5-5")).toBeInTheDocument();
  });

  it("labels the report cost as an estimate and gives the exact upper bound separately", async () => {
    await openRun(detailOf());
    const region = screen.getByRole("region", { name: TITLE });
    expect(within(region).getByText("Estimate")).toBeInTheDocument();
    expect(within(region).getByText("2,250")).toBeInTheDocument();
    expect(region).toHaveTextContent("66.2% of this run's output");
    expect(region).toHaveTextContent("estimated from the size of the call (9,000 characters)");
    expect(region).toHaveTextContent("wrote 3,000 output tokens in total");
    expect(region).toHaveTextContent("upper bound");
  });

  it("states what is not covered and that no dollar costs are calculated", async () => {
    await openRun(detailOf());
    const region = screen.getByRole("region", { name: TITLE });
    expect(region).toHaveTextContent(/Excludes subagent and side-call usage/);
    expect(region).toHaveTextContent(/no dollar costs are calculated/);
    expect(region.textContent).not.toMatch(/\$\d/);
  });

  it("labels incomplete measurements and explains each caveat in words", async () => {
    const partial = { ...usage, completeness: "partial" as const, notes: ["subagents_used", "read_truncated"] as RunUsage["notes"] };
    await openRun(detailOf({ usage: partial }));
    const region = screen.getByRole("region", { name: TITLE });
    expect(within(region).getByText("Partial measurement")).toBeInTheDocument();
    expect(within(region).queryByText("Measured")).toBeNull();
    const caveats = within(region).getByRole("list", { name: "Measurement caveats" });
    expect(caveats).toHaveTextContent("Subagents were used; their token usage is not included.");
    expect(caveats).toHaveTextContent("Reading stopped at a size or time limit");
  });

  it("shows an unavailable measurement without numbers", async () => {
    const none: RunUsage = {
      ...usage,
      completeness: "unavailable",
      notes: ["transcript_unavailable"],
      tokens: { input: 0, output: 0, cache_creation: 0, cache_read: 0 },
      model_turns: 0,
      models: [],
      report: null,
    };
    await openRun(detailOf({ usage: none }));
    const region = screen.getByRole("region", { name: TITLE });
    expect(within(region).getByText("Measurement unavailable")).toBeInTheDocument();
    expect(region).toHaveTextContent("The transcript could not be read.");
    expect(within(region).queryByText("Output")).toBeNull();
  });

  it("says so when the run made no record_run call", async () => {
    await openRun(detailOf({ usage: { ...usage, report: null } }));
    expect(screen.getByRole("region", { name: TITLE })).toHaveTextContent("No record_run call was made in this run.");
  });

  it("notes when several report calls were summed", async () => {
    await openRun(detailOf({ usage: { ...usage, report: { ...usage.report!, calls: 2 } } }));
    expect(screen.getByRole("region", { name: TITLE })).toHaveTextContent("2 calls were made; figures are summed.");
  });

  it("shows what get_run_changes answers added, labelled as an estimate", async () => {
    const lookups = { calls: 2, result_chars: 8_000, estimated_tokens: 2_000 };
    await openRun(detailOf({ usage: { ...usage, lookups } }));
    const region = screen.getByRole("region", { name: TITLE });
    expect(region).toHaveTextContent("get_run_changes answers");
    expect(region).toHaveTextContent("About 2,000 input tokens from 2 calls");
    expect(region).toHaveTextContent("8,000 characters");
  });

  it("shows nothing about get_run_changes when it was not called", async () => {
    await openRun(detailOf({ usage: { ...usage, lookups: null } }));
    expect(screen.getByRole("region", { name: TITLE })).not.toHaveTextContent("get_run_changes");
  });

  it("explains a finished run that has no usage without implying monitoring failed", async () => {
    await openRun(detailOf({ usage: null }));
    const region = screen.getByRole("region", { name: TITLE });
    expect(region).toHaveTextContent("Not recorded for this run");
    expect(region).toHaveTextContent("Run monitoring is unaffected.");
  });

  it("says usage is measured when a running run ends", async () => {
    await openRun(detailOf({ state: "running", usage: null }));
    expect(screen.getByRole("region", { name: TITLE })).toHaveTextContent("Measured when the run ends.");
  });

  it("explains that report-only runs are not measured", async () => {
    await openRun(detailOf({ state: "unobserved", usage: null }));
    expect(screen.getByRole("region", { name: TITLE })).toHaveTextContent("Measured only for runs observed by hooks.");
  });

  it("appears on its own once the run stops and usage arrives (no reload)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let polls = 0;
    await openRun(() => {
      polls += 1;
      return polls < 2 ? detailOf({ state: "running", usage: null }) : detailOf({ state: "stopped" });
    });
    expect(screen.getByRole("region", { name: TITLE })).toHaveTextContent("Measured when the run ends.");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    await waitFor(() => expect(screen.getByRole("region", { name: TITLE })).toHaveTextContent("150,000"));
  });
});
