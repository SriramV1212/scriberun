import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { applyExportOptions } from "./exporting";
import { createOfflineSource, RunSourceProvider } from "./source";
import { bundleOf, BUNDLE_RUN_ID } from "./test-bundles";
import { mockApi, type RouteValue } from "./test-fixtures";
import type { RunBundle } from "./types";

/**
 * The same stored run through the live source (the API, one request per part) and through the
 * offline source (the embedded bundle) must produce the same page. Only what a saved copy adds
 * (the banner) or removes (Export, the run list) may differ, and those sit outside the regions
 * compared here: the run's facts, the view, the file explorer and the Details panel.
 */
const bundle: RunBundle = applyExportOptions(bundleOf(), { analysis: true, activity: true }, "2026-12-01T09:30:00Z");

function liveRoutes(b: RunBundle): Record<string, RouteValue> {
  const id = b.run.run_id;
  const routes: Record<string, RouteValue> = {
    "/api/runs": [b.run],
    [`/api/runs/${id}`]: b.run,
    [`/api/runs/${id}/events`]: b.events,
    [`/api/runs/${id}/files`]: b.files,
  };
  for (const [path, diff] of Object.entries(b.diffs)) routes[`/api/runs/${id}/files/diff?path=${encodeURIComponent(path)}`] = diff;
  return routes;
}

/** The regions that must match, with the generated ids (`_r_1_`) made alike. */
function snapshot(): Record<string, string> {
  const html = (selector: string) =>
    (document.querySelector(selector)?.innerHTML ?? "").replace(/(:r[0-9a-z]+:|_r_[0-9a-z]+_)/g, "_r_").replace(/<!--.*?-->/g, "");
  return {
    facts: html(".run-head__text"),
    view: html(".view"),
    explorer: html(".sidebar__slot"),
    details: html(".details"),
  };
}

/** Where two pages first differ, in a short window, or null when they are the same. */
function firstDifference(region: string, live: string, offline: string): string | null {
  if (live === offline) return null;
  let at = 0;
  while (at < live.length && live[at] === offline[at]) at++;
  return `${region} differs at ${at}\n  live:    ...${live.slice(Math.max(0, at - 60), at + 120)}\n  offline: ...${offline.slice(Math.max(0, at - 60), at + 120)}`;
}

const SCENARIOS: { name: string; hash: string; ready: () => Promise<unknown> }[] = [
  { name: "the overview", hash: `#/runs/${BUNDLE_RUN_ID}`, ready: () => screen.findByRole("heading", { name: /Behavioral changes/ }) },
  { name: "Files on the first file", hash: `#/runs/${BUNDLE_RUN_ID}/files`, ready: () => screen.findByRole("group", { name: /^Diff of / }) },
  { name: "a file with an explanation", hash: `#/runs/${BUNDLE_RUN_ID}/files?file=greeter.py`, ready: () => screen.findByRole("group", { name: "Diff of greeter.py" }) },
  { name: "a file whose diff holds code fences", hash: `#/runs/${BUNDLE_RUN_ID}/files?file=README.md`, ready: () => screen.findByRole("group", { name: "Diff of README.md" }) },
  { name: "a file with no captured content", hash: `#/runs/${BUNDLE_RUN_ID}/files?file=.env`, ready: () => screen.findByText(/never stores its content/) },
  { name: "the Details panel", hash: `#/runs/${BUNDLE_RUN_ID}?details=1`, ready: () => screen.findByRole("dialog", { name: "Run details" }) },
];

beforeEach(() => {
  window.localStorage.clear();
  // Relative times ("3 weeks ago") are read from the clock; hold it still between the two renders.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.location.hash = "";
});

describe("live and offline sources give the same page", () => {
  it.each(SCENARIOS)("$name", async ({ hash, ready }) => {
    window.location.hash = hash;
    mockApi(liveRoutes(bundle));
    render(<App />);
    await ready();
    await waitFor(() => expect(screen.queryAllByText("Loading…")).toHaveLength(0));
    const live = snapshot();
    cleanup();
    vi.unstubAllGlobals();

    window.localStorage.clear();
    window.location.hash = hash;
    render(
      <RunSourceProvider value={createOfflineSource(bundle)}>
        <App />
      </RunSourceProvider>,
    );
    await ready();
    await waitFor(() => expect(screen.queryAllByText("Loading…")).toHaveLength(0));
    const offline = snapshot();

    for (const region of Object.keys(live)) expect(firstDifference(region, live[region], offline[region])).toBeNull();
    // Not a comparison of two empty pages.
    expect(live.view.length).toBeGreaterThan(500);
  });
});
