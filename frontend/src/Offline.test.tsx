import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { applyExportOptions, COMMAND_OMITTED } from "./exporting";
import { createOfflineSource, RunSourceProvider } from "./source";
import { bundleOf, BUNDLE_RUN_ID, HOSTILE, HOSTILE_PATH, hostileBundle, runOf } from "./test-bundles";
import type { ExportOptions, RunBundle } from "./types";

const NOW = "2026-12-01T09:30:00Z";
const ALL: ExportOptions = { analysis: true, activity: true };
const DEFAULT: ExportOptions = { analysis: true, activity: false };
const BLIND: ExportOptions = { analysis: false, activity: false };

const exported = (options: ExportOptions, bundle: RunBundle = bundleOf()) => applyExportOptions(bundle, options, NOW);

/** Open a saved copy. A copy must never ask for anything, so any request fails the test. */
async function openCopy(bundle: RunBundle, hash = "") {
  window.location.hash = hash;
  const fetchMock = vi.fn(() => {
    throw new Error("A saved copy must not make a request.");
  });
  vi.stubGlobal("fetch", fetchMock);
  const source = createOfflineSource(bundle);
  const view = render(
    <RunSourceProvider value={source}>
      <App />
    </RunSourceProvider>,
  );
  await screen.findByRole("heading", { level: 1 });
  return { fetchMock, source, ...view };
}

const files = (id = "files") => `#/runs/${BUNDLE_RUN_ID}/${id}`;

beforeEach(() => {
  window.location.hash = "";
  window.localStorage.clear();
  delete (window as unknown as { __pwned?: string }).__pwned;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a saved copy of a run", () => {
  it("opens on the run's overview without being given an address, and never makes a request", async () => {
    const { fetchMock } = await openCopy(exported(DEFAULT));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Reject empty names");
    expect(await screen.findByRole("heading", { name: /System impact/ })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Behavioral changes/ })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the five sections in a copy, with files linked within it, still without a request", async () => {
    const { fetchMock } = await openCopy(exported(DEFAULT));
    const impact = await screen.findByRole("region", { name: "System impact" });
    expect(impact).not.toHaveTextContent(/risk|reach/i);
    expect(within(impact).getByRole("link", { name: "greeter.py" })).toHaveAttribute("href", `#/runs/${BUNDLE_RUN_ID}/files?file=greeter.py`);
    // What the developer has to do, apart from what to know; routine steps are left out.
    expect(within(screen.getByRole("list", { name: "Next steps" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Run the data migration."]);
    expect(within(screen.getByRole("list", { name: "Caveats and limitations" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Not finished: Document the new error.",
      "Only the greeting path was exercised.",
    ]);
    const changed = screen.getByRole("region", { name: "Changed files" });
    expect(within(changed).getByRole("link", { name: /^Modified.*greeter\.py/ })).toHaveAttribute("href", `#/runs/${BUNDLE_RUN_ID}/files?file=greeter.py`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says it is a copy, when it was made and what was left out", async () => {
    await openCopy(exported(DEFAULT));
    const banner = screen.getByRole("region", { name: "About this export" });
    expect(banner).toHaveTextContent("Saved copy");
    expect(banner).toHaveTextContent("it does not update and it holds only this run");
    expect(banner).toHaveTextContent("Left out of this export: the activity log, shell commands and local paths.");
    expect(within(banner).getByText(/2026|Dec/)).toBeInTheDocument();
  });

  it("has no run list, no search of runs and no Export button, but keeps Details and the theme", async () => {
    await openCopy(exported(DEFAULT));
    expect(screen.queryByRole("link", { name: "Runs" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Primary" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(screen.getByRole("button", { name: "Details" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Run views" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    await userEvent.click(screen.getByRole("button", { name: "Light" }));
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("shows this run whatever the address names", async () => {
    await openCopy(exported(DEFAULT), `#/runs/44444444-4444-4444-8444-444444444444/files?file=greeter.py`);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Reject empty names");
    expect(await screen.findByRole("heading", { level: 2, name: "greeter.py" })).toBeInTheDocument();
  });

  it("reads each view and diff from the bundle, still without a request", async () => {
    const { fetchMock } = await openCopy(exported(DEFAULT), `${files()}?file=greeter.py`);
    const diff = await screen.findByRole("region", { name: "Observed diff" });
    expect(await within(diff).findByRole("group", { name: "Diff of greeter.py" })).toBeInTheDocument();
    expect(diff).toHaveTextContent("raise ValueError");
    // A file with no captured content says why, as the live page does.
    const views = screen.getByRole("navigation", { name: "Run views" });
    await userEvent.click(within(views).getByRole("link", { name: /^Overview/ }));
    await userEvent.click(within(views).getByRole("link", { name: /^Files/ }));
    expect(await screen.findByRole("navigation", { name: "Changed files" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the explorer, the explanation and Show in diff", async () => {
    await openCopy(exported(DEFAULT), `${files()}?file=greeter.py`);
    const explorer = screen.getByRole("navigation", { name: "Changed files" });
    expect(within(explorer).getByTitle("greeter.py")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Agent's explanation of this file" })).toHaveTextContent("Builds the greeting text.");
    const diff = await screen.findByRole("group", { name: "Diff of greeter.py" });
    const show = await screen.findByRole("button", { name: /^Show in diff: Reject empty names, line \d+$/ });
    await userEvent.click(show);
    // Exactly what the live page does: the matched line is marked.
    const marked = [...diff.querySelectorAll(".line--focus")].map((row) => row.textContent);
    expect(marked).toHaveLength(1);
    expect(marked[0]).toContain("raise ValueError");
  });

  it("keeps the folder and function groupings with every changed file in both", async () => {
    await openCopy(exported(DEFAULT), `${files()}?file=greeter.py`);
    const explorer = screen.getByRole("navigation", { name: "Changed files" });
    const changed = () => [...explorer.querySelectorAll(".tree__file:not(.tree__file--context)")].map((b) => b.getAttribute("title")).sort();
    const inFolders = changed();
    expect(inFolders.length).toBeGreaterThan(0);
    await userEvent.click(within(explorer).getByRole("button", { name: "By function" }));
    expect(within(explorer).getByRole("region", { name: "Greeting" })).toBeInTheDocument();
    expect(within(explorer).getByRole("region", { name: "Not grouped" })).toBeInTheDocument();
    expect(changed()).toEqual(inFolders);
  });

  it("links related files within the copy", async () => {
    await openCopy(exported(DEFAULT), `${files()}?file=greeter.py`);
    const explain = screen.getByRole("region", { name: "Agent's explanation of this file" });
    await userEvent.click(within(explain).getByRole("button", { name: /test_greeter\.py/ }));
    expect(await screen.findByRole("heading", { level: 2, name: "test_greeter.py" })).toBeInTheDocument();
  });

  it("does not offer a link to an earlier run, because it holds only this one", async () => {
    await openCopy(exported(DEFAULT), `${files()}?file=docs/notes.md`);
    expect(await screen.findByText(/no change to it was captured in this run/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /earlier|Reject empty/ })).toBeNull();
  });

  it("does not update: no request, and no change, as time passes", async () => {
    const bundle = exported(DEFAULT, bundleOf({ run: runOf({ state: "running", stopped_at: null }) }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { fetchMock, source } = await openCopy(bundle);
    const spy = vi.spyOn(source, "fetchRun");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(spy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "About this export" })).toHaveTextContent("still in progress when it was exported");
    // It is a snapshot, not a live run.
    expect(screen.getByLabelText("Run status")).toHaveTextContent("In progress when exported");
    expect(screen.queryByText("Running")).toBeNull();
  });
});

describe("what the exporter left out is said, not mistaken for something missing", () => {
  it("says the analysis was left out, not that the agent sent no report", async () => {
    await openCopy(exported(BLIND));
    expect(screen.getByRole("region", { name: "About this export" })).toHaveTextContent("the agent's analysis");
    expect(screen.getByLabelText("Run status")).toHaveTextContent("Analysis not included");
    expect(screen.getByText(/analysis was left out of this export, so there is no summary/)).toBeInTheDocument();
    expect(screen.queryByText(/No report was received/)).toBeNull();
    expect(screen.queryByText("Analysis unavailable")).toBeNull();
  });

  it("shows only the observed changes in a blind copy, with their diffs", async () => {
    await openCopy(exported(BLIND), `${files()}?file=greeter.py`);
    expect(screen.queryByRole("region", { name: "Agent's explanation of this file" })).toBeNull();
    const diff = await screen.findByRole("region", { name: "Observed diff" });
    expect(await within(diff).findByRole("group", { name: "Diff of greeter.py" })).toBeInTheDocument();
    const explorer = screen.getByRole("navigation", { name: "Changed files" });
    expect(within(explorer).queryByRole("group", { name: "Arrange files" })).toBeNull();
  });

  it("says the activity log was left out, and keeps the test results without their commands", async () => {
    await openCopy(exported(DEFAULT), `${files("overview")}?details=1`);
    const details = await screen.findByRole("dialog", { name: "Run details" });
    expect(within(details).getByRole("region", { name: "Activity" })).toHaveTextContent("were left out of this export");
    expect(within(details).queryByText("Read greeter.py")).toBeNull();
    expect(within(details).getByRole("region", { name: "Tests and checks" })).toHaveTextContent("3 test runs");
    expect(details).toHaveTextContent(COMMAND_OMITTED);
    expect(details).not.toHaveTextContent("/work/sample-repo");
  });

  it("shows the log and the location when the activity was included", async () => {
    await openCopy(exported(ALL), `${files("overview")}?details=1`);
    const details = await screen.findByRole("dialog", { name: "Run details" });
    expect(within(details).getByRole("region", { name: "Activity" })).toHaveTextContent("Edit greeter.py");
    expect(details).toHaveTextContent("/work/sample-repo");
    expect(screen.getByRole("region", { name: "About this export" })).not.toHaveTextContent("Left out");
  });
});

describe("hostile content is only ever text", () => {
  it("shows markup and script text as text in the prompt, report, file names, diffs and commands, and runs none of it", async () => {
    const bundle = exported(ALL, hostileBundle());
    await openCopy(bundle, `${files("overview")}?details=1`);
    const details = await screen.findByRole("dialog", { name: "Run details" });
    // The raw text, with its separators and spacing, is there as text.
    expect(within(details).getByLabelText("Prompt text").textContent).toContain(HOSTILE);
    expect(details).toHaveTextContent("</script>");
    await userEvent.click(within(details).getByRole("button", { name: "Close details (Escape)" }));

    await userEvent.click(within(screen.getByRole("navigation", { name: "Run views" })).getByRole("link", { name: /^Files/ }));
    const explorer = await screen.findByRole("navigation", { name: "Changed files" });
    await userEvent.click(within(explorer).getByTitle(HOSTILE_PATH));
    const diff = await screen.findByRole("region", { name: "Observed diff" });
    expect(await within(diff).findByRole("group", { name: `Diff of ${HOSTILE_PATH}` })).toHaveTextContent('<script>window.__pwned = "file"</script>');

    // Nothing the data held became an element, and nothing ran.
    expect(document.querySelector("img, script, iframe, b")).toBeNull();
    expect((window as unknown as { __pwned?: string }).__pwned).toBeUndefined();
  });

  it("shows hostile report text as text on the overview", async () => {
    await openCopy(exported(ALL, hostileBundle()));
    expect(await screen.findByRole("heading", { name: /System impact/ })).toBeInTheDocument();
    expect(document.body).toHaveTextContent("</script><script>window.__pwned");
    expect(document.querySelector("img, script, iframe, b")).toBeNull();
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("<!--");
  });
});

describe("the live dashboard is unchanged by saved copies existing", () => {
  it("renders the run list and offers Export when nothing is embedded", async () => {
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => (url.startsWith("/api/runs?") ? [] : {}),
    }));
    vi.stubGlobal("fetch", fetchMock);
    window.location.hash = "";
    render(<App />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.getByRole("link", { name: "Runs" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "About this export" })).toBeNull();
  });
});
