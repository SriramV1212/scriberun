import { describe, expect, it } from "vitest";
import {
  behaviorsOf,
  requiredActions,
  summaryPoints,
  comparisonsOf,
  explanationCoverage,
  explainedChanges,
  fileEntries,
  fileLinks,
  folderNote,
  groupEntries,
  impactChecks,
  impactsOf,
  indexReport,
  nodesForChange,
  observedChecks,
  pathsForChange,
  reportedPaths,
  UNGROUPED,
} from "./report";
import { changeOf, event, file, logicOf, nodeOf, noteOf, reportOf } from "./test-fixtures";
import type { BehaviorChange, Impact, ReportNode } from "./types";

const ID = "11111111-1111-4111-8111-111111111111";

const node = (id: string, paths: string[], extra: Partial<ReportNode> = {}): ReportNode =>
  nodeOf(id, { paths, ...extra });

const change = (id: string, nodeIds: string[], extra: Partial<BehaviorChange> = {}): BehaviorChange =>
  changeOf(id, { node_ids: nodeIds, ...extra });

describe("report index", () => {
  const report = reportOf(ID, {
    nodes: [node("greet", ["greeter.py"]), node("cli", ["cli.py", "greeter.py"], { parent_id: "greet" })],
    behavior_changes: [change("change-1", ["greet"]), change("change-2", ["cli", "greet"])],
    file_notes: [noteOf("greeter.py", { role: "Builds greetings.", group: "Core" })],
  });
  const index = indexReport(report);

  it("finds the components in a file and the behavior they implement", () => {
    expect(index.nodesByPath.get("greeter.py")?.map((n) => n.id)).toEqual(["greet", "cli"]);
    expect(index.changesByNode.get("greet")?.map((c) => c.id)).toEqual(["change-1", "change-2"]);
  });

  it("lists the files behind a behavior change without duplicates", () => {
    expect(pathsForChange(index, report.behavior_changes[1])).toEqual(["cli.py", "greeter.py"]);
  });

  it("attaches a behavior change to the files it lists as well as to its components' files", () => {
    const listed = reportOf(ID, {
      nodes: [node("greet", ["greeter.py"])],
      behavior_changes: [change("change-1", ["greet"], { paths: ["api.py"] })],
    });
    const idx = indexReport(listed);
    expect(pathsForChange(idx, listed.behavior_changes[0])).toEqual(["api.py", "greeter.py"]);
    expect(idx.changesByPath.get("api.py")?.map((c) => c.id)).toEqual(["change-1"]);
    expect(idx.changesById.get("change-1")).toBe(listed.behavior_changes[0]);
  });

  it("is empty, not an error, when there is no report", () => {
    const empty = indexReport(null);
    expect(empty.noteByPath.size).toBe(0);
    expect(empty.changesByPath.size).toBe(0);
  });
});

describe("comparisons from report schema 3 operations", () => {
  const operation = {
    id: "op-1",
    title: "Process a payment event",
    summary: "Each event is applied at most once.",
    why: "Redelivery charged twice.",
    trigger: null,
    before: ["applies every event"],
    after: ["skips seen events"],
    flow: [{ source: "consumer", target: "repo", action: "records the id", phase: "after" as const }],
    node_ids: [],
    paths: ["app/consumer.py"],
    uncertainties: [],
  };
  const brief = { ...operation, id: "op-2", title: "Clean up", before: [], after: [], flow: [], paths: ["app/job.py"] };

  it("turns detailed operations into comparisons attached to their files", () => {
    const report = reportOf(ID, { operations: [operation, brief] });
    const index = indexReport(report);
    const [change] = comparisonsOf(report);
    expect(change).toMatchObject({
      id: "op-1",
      description: "Each event is applied at most once. Redelivery charged twice.",
      before_steps: ["applies every event"],
      after_steps: ["skips seen events"],
      interactions: operation.flow,
    });
    expect(index.changesByPath.get("app/consumer.py")?.map((c) => c.id)).toEqual(["op-1"]);
    expect(index.changesByNode.get("repo")?.map((c) => c.id)).toEqual(["op-1"]);
  });

  it("leaves operations listed only by title and summary out of the comparisons", () => {
    expect(comparisonsOf(reportOf(ID, { operations: [brief] }))).toEqual([]);
  });

  it("keeps older behavior changes first and never duplicates an id", () => {
    const report = reportOf(ID, { behavior_changes: [changeOf("op-1")], operations: [operation] });
    expect(comparisonsOf(report).map((c) => c.id)).toEqual(["op-1"]);
    expect(comparisonsOf(report)[0].title).not.toBe("Process a payment event");
  });
});

describe("file explanations", () => {
  const report = reportOf(ID, {
    file_notes: [
      noteOf("src/api/orders.py", {
        logic_changes: [logicOf("Idempotent create", { anchors: ["key ="] })],
        related: [
          { path: "src/api/keys.py", how: "Builds the key." },
          { path: "src/api/orders.py", how: "itself" },
        ],
      }),
      noteOf("web/client.ts", { related: [{ path: "src/api/orders.py", how: "Sends the key in a header." }] }),
      noteOf("src/api/keys.py", { related: [{ path: "src/api/orders.py", how: "Is called by it." }] }),
    ],
    directory_notes: [
      { path: "src/api/", role: "HTTP handlers.", contribution: null },
      { path: "src", role: "All server code.", contribution: null },
    ],
    nodes: [
      nodeOf("old", { name: "legacy", behavior_change: "Unchanged.", paths: ["src/old.py"] }),
      nodeOf("new", { name: "handler", behavior_change: "Retries once.", paths: ["src/old.py"], symbol: "handle" }),
    ],
  });
  const index = indexReport(report);

  it("uses a file's own logic changes when it has them", () => {
    const changes = explainedChanges("src/api/orders.py", index);
    expect(changes.map((c) => [c.title, c.from])).toEqual([["Idempotent create", "file"]]);
  });

  it("lets an older report's changed components stand in, found by their names", () => {
    const changes = explainedChanges("src/old.py", index);
    expect(changes.map((c) => [c.title, c.after, c.symbols, c.anchors, c.from])).toEqual([
      ["handler", "Retries once.", ["handle", "handler"], [], "component"],
    ]);
    expect(explainedChanges("nowhere.py", index)).toEqual([]);
  });

  it("finds the nearest explained folder, ignoring a trailing slash", () => {
    expect(folderNote("src/api/orders.py", index)?.role).toBe("HTTP handlers.");
    expect(folderNote("src/old.py", index)?.role).toBe("All server code.");
    expect(folderNote("README.md", index)).toBeNull();
  });

  it("links files in both directions, each once, with this file's own wording first", () => {
    expect(fileLinks("src/api/orders.py", index)).toEqual([
      { path: "src/api/keys.py", how: "Builds the key.", direction: "out" },
      { path: "web/client.ts", how: "Sends the key in a header.", direction: "in" },
    ]);
    expect(fileLinks("web/client.ts", index)).toEqual([
      { path: "src/api/orders.py", how: "Sends the key in a header.", direction: "out" },
    ]);
  });
});

describe("files a report names", () => {
  const report = reportOf(ID, {
    nodes: [nodeOf("a", { paths: ["a.py", "b.py"] }), nodeOf("b", { paths: ["a.py"] })],
    behavior_changes: [changeOf("tied", { paths: ["c.py"] }), changeOf("loose"), changeOf("via-node", { node_ids: ["b"] })],
  });

  it("lists the files named by components and behavior changes, once each", () => {
    expect(reportedPaths(report)).toEqual(["a.py", "b.py", "c.py"]);
    expect(reportedPaths(null)).toEqual([]);
  });

  it("adds named files to the explorer after the observed and explained ones", () => {
    const entries = fileEntries([file("a.py")], report, reportedPaths(report));
    expect(entries.map((e) => [e.path, Boolean(e.file)])).toEqual([
      ["a.py", true],
      ["b.py", false],
      ["c.py", false],
    ]);
  });
});

describe("file entries and groups", () => {
  const report = reportOf(ID, {
    file_notes: [
      noteOf("api.py", { role: "API", group: "Backend" }),
      noteOf("ghost.py", { role: "Mentioned only", group: "Backend" }),
      noteOf("ui.tsx", { role: "UI", group: "Frontend" }),
    ],
  });
  const entries = fileEntries([file("ui.tsx"), file("api.py"), file("README.md")], report);

  it("joins observed files with the agent's notes and keeps files only the agent mentions", () => {
    expect(entries.map((e) => [e.path, Boolean(e.file), e.note?.role ?? null])).toEqual([
      ["ui.tsx", true, "UI"],
      ["api.py", true, "API"],
      ["README.md", true, null],
      ["ghost.py", false, "Mentioned only"],
    ]);
  });

  it("groups by the agent's group and puts unexplained files last", () => {
    expect(groupEntries(entries).map((g) => [g.name, g.entries.map((e) => e.path)])).toEqual([
      ["Frontend", ["ui.tsx"]],
      ["Backend", ["api.py", "ghost.py"]],
      [UNGROUPED, ["README.md"]],
    ]);
  });
});

describe("observedChecks", () => {
  it("separates test commands from other failures and judges each command by its last run", () => {
    const events = [
      event(1, "Edit a.py"),
      event(2, "$ pytest -q", { status: "failed", detail: { exit_code: 1, test_run: true } }),
      event(3, "$ pytest -q", { detail: { exit_code: 0, test_run: true } }),
      event(4, "$ ls nope", { tool_name: "Bash", status: "failed", detail: { exit_code: 2 } }),
      event(5, "$ npx vitest run 2>&1 | tail -3", { detail: { exit_code: 0, test_run: true } }),
      event(6, "$ cd web && npm test", { status: "failed", detail: { exit_code: 1, test_run: true } }),
      // Mentions a runner without running it: not a test run, so its failure is an ordinary error.
      event(7, '$ grep -n "pytest" notes.md', { status: "failed", detail: { exit_code: 1, test_run: true } }),
    ];
    const checks = observedChecks(events);
    expect(checks.tests.map((run) => [run.event.id, run.outcome])).toEqual([
      [2, "failed"],
      [3, "passed"],
      [5, "unclear"],
      [6, "failed"],
    ]);
    expect(checks.latest.map((run) => run.event.id)).toEqual([3, 5, 6]);
    expect([checks.passedTests, checks.failedTests, checks.unclearTests]).toEqual([1, 1, 1]);
    expect(checks.errors.map((e) => e.id)).toEqual([4, 7]);
  });
});

describe("observedChecks: failures a later run covers", () => {
  const test = (id: number, command: string, exit = 0) =>
    event(id, `$ ${command}`, { tool_name: "Bash", status: exit === 0 ? "ok" : "failed", detail: { exit_code: exit, test_run: true } });
  const ids = (runs: { event: { id: number } }[]) => runs.map((run) => run.event.id);

  it("resolves a failure only when a later passing run demonstrably covers it", () => {
    const checks = observedChecks([test(1, "pytest tests/a.py", 1), test(2, "pytest tests")]);
    expect(ids(checks.unresolved)).toEqual([]);
    expect(checks.resolved.map(({ run, by }) => [run.event.id, by.event.id])).toEqual([[1, 2]]);
    expect(checks.failedTests).toBe(1);
  });

  it("leaves a failure unresolved when a later run is another run of the same runner", () => {
    const checks = observedChecks([test(1, "pytest tests/a.py", 1), test(2, "pytest tests/b.py")]);
    expect(ids(checks.unresolved)).toEqual([1]);
    expect(checks.resolved).toEqual([]);
  });

  it("does not count a run before the failure, or one that did not pass", () => {
    expect(ids(observedChecks([test(1, "pytest tests"), test(2, "pytest tests/a.py", 1)]).unresolved)).toEqual([2]);
    const later = observedChecks([test(1, "pytest tests/a.py", 1), test(2, "pytest tests | tail -2"), test(3, "pytest tests", 1)]);
    expect(ids(later.unresolved)).toEqual([1, 3]);
  });

  it("keeps a command that could not run separate from a failed one", () => {
    const checks = observedChecks([test(1, "timeout 5 vitest run a.test.ts", 127), test(2, "pytest tests", 1)]);
    expect(checks.tests.map((run) => run.outcome)).toEqual(["not_run", "failed"]);
    expect([checks.failedTests, checks.notRunTests]).toEqual([1, 1]);
    expect(ids(checks.unresolved)).toEqual([1, 2]);
  });

  it("states a run that did not start as unresolved even when the same runner passed with other settings", () => {
    const checks = observedChecks([
      test(1, "sed -n 1,5p a.ts | head; timeout 240 npx vitest run e2e/viewer.browser.test.js", 127),
      test(2, "npx vitest run e2e/viewer.browser.test.js", 1),
      test(3, "SCRIBERUN_REQUIRE_BROWSER=1 npx vitest run"),
    ]);
    expect(ids(checks.unresolved)).toEqual([1, 2]);
    expect(ids(checks.latest)).toEqual([1, 2, 3]);
  });

  it("never resolves a failure when command text was left out", () => {
    const redacted = (id: number, command: number, outcome: "failed" | "passed") =>
      event(id, "(command not included in this export)", {
        status: outcome === "passed" ? "ok" : "failed",
        detail: { exit_code: outcome === "passed" ? 0 : 1, test_run: true, redacted: { outcome, command } },
      });
    const checks = observedChecks([redacted(1, 1, "failed"), redacted(2, 2, "passed")]);
    expect(ids(checks.unresolved)).toEqual([1]);
  });
});

describe("components a behavior change names", () => {
  const steps = [
    { source: "app", target: "page", action: "renders", phase: "both" as const },
    { source: "page", target: "page", action: "renders tabs", phase: "before" as const },
    { source: "page", target: "shell", action: "portals nav", phase: "after" as const },
    { source: "ghost", target: "shell", action: "unknown source", phase: "after" as const },
  ];
  const report = reportOf(ID, {
    nodes: [node("shell", ["Shell.tsx"]), node("page", ["page.tsx"]), node("app", ["App.tsx"]), node("extra", ["x.ts"])],
    behavior_changes: [change("change-1", ["extra"], { interactions: steps })],
  });
  const index = indexReport(report);

  it("links a behavior change to every component it names, in node_ids or interactions", () => {
    expect(nodesForChange(index, report.behavior_changes[0]).map((n) => n.id)).toEqual(["extra", "app", "page", "shell"]);
    expect(pathsForChange(index, report.behavior_changes[0])).toEqual(["x.ts", "App.tsx", "page.tsx", "Shell.tsx"]);
    expect(index.changesByNode.get("shell")?.map((c) => c.id)).toEqual(["change-1"]);
  });
});

describe("explanationCoverage", () => {
  it("counts observed files that have a note, by path only", () => {
    const report = reportOf(ID, { file_notes: [noteOf("a.py"), noteOf("b.py"), noteOf("not-observed.py")] });
    const files = [file("a.py"), file("b.py"), file("c.py")];
    expect(explanationCoverage(report, files)).toEqual({ explained: 2, total: 3 });
  });

  it("has nothing to compare without a report or observed files", () => {
    expect(explanationCoverage(null, [file("a.py")])).toBeNull();
    expect(explanationCoverage(reportOf(ID), [])).toBeNull();
    expect(explanationCoverage(reportOf(ID), null)).toBeNull();
  });
});

describe("impacts", () => {
  it("lists high impacts first and otherwise keeps the agent's order", () => {
    const impact = (category: "api" | "data" | "security", high = false) => ({
      category,
      summary: category,
      high,
      operation_ids: [],
      node_ids: [],
      paths: [],
    });
    const report = reportOf(ID, { impacts: [impact("api"), impact("data", true), impact("security")] });
    expect(impactsOf(report).map((i) => i.category)).toEqual(["data", "api", "security"]);
    expect(impactsOf(null)).toEqual([]);
  });
});


describe("impact checks", () => {
  const base = (extra: Partial<Impact> = {}): Impact => ({
    category: "security",
    summary: "Input is validated.",
    high: false,
    operation_ids: [],
    node_ids: [],
    paths: ["a.py", "b.py"],
    ...extra,
  });
  const item = (path: string, check: string, symbol?: string) => ({ title: "T", why: "w", check, path, symbol: symbol ?? null, high: false });

  it("uses the impact's own checks when the report has them", () => {
    const report = reportOf(ID, { review_guide: { items: [item("a.py", "from the review item")], start_here: [], next_actions: [] } });
    const own = base({ checks: [{ path: "b.py", symbol: "run", look_for: "Its own check." }] });
    expect(impactChecks(own, indexReport(report), [])).toEqual([{ path: "b.py", symbol: "run", lookFor: "Its own check.", from: "report" }]);
  });

  it("falls back to what the report already says to check in the impact's files", () => {
    const report = reportOf(ID, {
      review_guide: { items: [item("a.py", "Check the retry loop.", "retry")], start_here: [], next_actions: [] },
      file_notes: [noteOf("b.py", { review: "Check the cache key." }), noteOf("c.py", { review: "Not this impact's file." })],
    });
    expect(impactChecks(base(), indexReport(report), [])).toEqual([
      { path: "a.py", symbol: "retry", lookFor: "Check the retry loop.", from: "review" },
      { path: "b.py", symbol: null, lookFor: "Check the cache key.", from: "file" },
    ]);
  });

  it("finds the files through the impact's operations and components, once each", () => {
    const report = reportOf(ID, {
      operations: [{ id: "op", title: "T", summary: "s", why: null, trigger: null, before: [], after: [], flow: [], node_ids: [], paths: ["a.py"], uncertainties: [] }],
      review_guide: { items: [item("a.py", "Check once.")], start_here: [], next_actions: [] },
    });
    const index = indexReport(report);
    const impact = base({ paths: ["a.py"], operation_ids: ["op"] });
    expect(impactChecks(impact, index, behaviorsOf(report, index))).toHaveLength(1);
  });

  it("says nothing when an older report has no guidance, and never invents reach", () => {
    const report = reportOf(ID);
    expect(impactChecks(base(), indexReport(report), [])).toEqual([]);
    expect(base().reach).toBeUndefined();
  });
});

describe("one-line behavior comparison", () => {
  it("carries the report's before and after lines, and leaves them null for older reports", () => {
    const op = (id: string, extra = {}) => ({ id, title: id, summary: "s", why: null, trigger: null, before: ["a"], after: ["b"], flow: [], node_ids: [], paths: [], uncertainties: [], ...extra });
    const report = reportOf(ID, { operations: [op("new", { before_summary: " Was slow. ", after_summary: "Is fast." }), op("old")] });
    const behaviors = behaviorsOf(report, indexReport(report));
    expect(behaviors.map((b) => [b.id, b.beforeSummary, b.afterSummary])).toEqual([
      ["new", "Was slow.", "Is fast."],
      ["old", null, null],
    ]);
  });
});

describe("overview helpers", () => {
  it("splits a summary into points, one per sentence, without breaking inside identifiers", () => {
    expect(summaryPoints("Retries stop after 3 attempts. Keys use v1.2 format. 422 is returned.")).toEqual([
      "Retries stop after 3 attempts.",
      "Keys use v1.2 format.",
      "422 is returned.",
    ]);
    expect(summaryPoints("  ")).toEqual([]);
  });

  it("keeps only actions the developer must take", () => {
    const report = reportOf("r", {
      review_guide: {
        items: [],
        start_here: [],
        next_actions: ["Commit Stage 3.", "Review the changes.", "Continue with the settings page.", "Apply the migration.", "Set API_KEY."],
      },
    });
    expect(requiredActions(report)).toEqual(["Apply the migration.", "Set API_KEY."]);
    expect(requiredActions(null)).toEqual([]);
  });

  it("reads operations and older behavior changes as one list, detailed ones first", () => {
    const report = reportOf("r", {
      schema_version: 3,
      operations: [
        { id: "named", title: "Only named", summary: "s", why: null, trigger: null, before: [], after: [], flow: [], node_ids: [], paths: ["a.py"], uncertainties: [] },
        { id: "op", title: "Detailed", status: "added", summary: "s", why: "w", trigger: "POST /x", before: [], after: ["step"], flow: [], node_ids: [], paths: [], uncertainties: [] },
      ],
      behavior_changes: [
        { id: "old", title: "Older", description: "d", representation: "flow", before_steps: ["b"], after_steps: ["a"], uncertainties: [], node_ids: [], interactions: [], paths: ["b.py"] },
      ],
    });
    const behaviors = behaviorsOf(report, indexReport(report));
    expect(behaviors.map((b) => [b.id, b.status, b.paths])).toEqual([
      ["op", "added", []],
      ["old", null, ["b.py"]],
      ["named", null, ["a.py"]],
    ]);
    expect(behaviorsOf(null, indexReport(null))).toEqual([]);
  });
});
