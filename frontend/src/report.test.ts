import { describe, expect, it } from "vitest";
import {
  alignSteps,
  changesForPath,
  comparisonsOf,
  explanationCoverage,
  explainedChanges,
  fileEntries,
  fileLinks,
  folderNote,
  groupEntries,
  impactsOf,
  indexReport,
  interactionsIn,
  nodesForChange,
  observedChecks,
  participants,
  pathsForChange,
  reportedPaths,
  reviewPriorities,
  unattachedChanges,
  UNGROUPED,
} from "./report";
import { changeOf, event, file, logicOf, nodeOf, noteOf, reportOf } from "./test-fixtures";
import type { BehaviorChange, ReportNode } from "./types";

const ID = "11111111-1111-4111-8111-111111111111";

const node = (id: string, paths: string[], extra: Partial<ReportNode> = {}): ReportNode =>
  nodeOf(id, { paths, ...extra });

const change = (id: string, nodeIds: string[], extra: Partial<BehaviorChange> = {}): BehaviorChange =>
  changeOf(id, { node_ids: nodeIds, ...extra });

describe("alignSteps", () => {
  it("pairs steps that are worded the same and leaves the rest unpaired", () => {
    const marks = alignSteps(["open file", "parse", "return raw"], ["open file", "validate", "parse", "return clean"]);
    expect(marks.before.map((s) => s.pair)).toEqual([0, 2, null]);
    expect(marks.after.map((s) => s.pair)).toEqual([0, null, 1, null]);
  });

  it("ignores case, spacing and a trailing full stop when comparing", () => {
    const marks = alignSteps(["Check  the name."], ["check the name"]);
    expect(marks.before[0].pair).toBe(0);
    expect(marks.after[0].text).toBe("check the name"); // the original wording is kept for display
  });

  it("never pairs a step twice or out of order", () => {
    const marks = alignSteps(["a", "b"], ["b", "a", "b"]);
    const pairs = marks.before.map((s) => s.pair).filter((p) => p !== null);
    expect(new Set(pairs).size).toBe(pairs.length);
    expect([...pairs].sort()).toEqual(pairs);
  });

  it("copes with an empty side (unknown before behavior)", () => {
    const marks = alignSteps([], ["new step"]);
    expect(marks.before).toEqual([]);
    expect(marks.after).toEqual([{ text: "new step", pair: null }]);
  });
});

describe("report index", () => {
  const report = reportOf(ID, {
    nodes: [node("greet", ["greeter.py"]), node("cli", ["cli.py", "greeter.py"], { parent_id: "greet" })],
    behavior_changes: [change("change-1", ["greet"]), change("change-2", ["cli", "greet"])],
    file_notes: [noteOf("greeter.py", { role: "Builds greetings.", group: "Core" })],
  });
  const index = indexReport(report);

  it("finds the components in a file and the behavior they implement", () => {
    expect(index.nodesByPath.get("greeter.py")?.map((n) => n.id)).toEqual(["greet", "cli"]);
    expect(changesForPath(index, "greeter.py").map((c) => c.id)).toEqual(["change-1", "change-2"]);
    expect(changesForPath(index, "cli.py").map((c) => c.id)).toEqual(["change-2"]);
    expect(changesForPath(index, "unknown.py")).toEqual([]);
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
    expect(changesForPath(idx, "api.py").map((c) => c.id)).toEqual(["change-1"]);
    expect(changesForPath(idx, "greeter.py").map((c) => c.id)).toEqual(["change-1"]); // once, not twice
    expect(idx.changesById.get("change-1")).toBe(listed.behavior_changes[0]);
  });

  it("is empty, not an error, when there is no report", () => {
    const empty = indexReport(null);
    expect(empty.noteByPath.size).toBe(0);
    expect(changesForPath(empty, "a.py")).toEqual([]);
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

describe("reviewPriorities", () => {
  const files = [file("small.py", { additions: 1, deletions: 0 }), file("big.py", { additions: 40, deletions: 9 })];
  const item = (title: string, path: string, high = false) => ({ title, why: "w", check: "c", path, symbol: null, high });

  it("puts high items first and keeps the agent's order otherwise", () => {
    const report = reportOf(ID, {
      review_guide: {
        items: [item("first", "small.py"), item("risky", "big.py", true), item("second", "docs.md")],
        start_here: [{ path: "ignored.py", symbol: null, why: "older form", priority: "high" }],
        next_actions: [],
      },
    });
    const list = reviewPriorities(report, files);
    expect(list.map((p) => p.title)).toEqual(["risky", "first", "second"]);
    expect(list[0].file?.additions).toBe(40);
    expect(list[2].file).toBeNull(); // named by the agent, no change observed
  });

  it("reads an older guide, using its reason as the title and dropping the low level", () => {
    const report = reportOf(ID, {
      review_guide: {
        items: [],
        start_here: [
          { path: "small.py", symbol: null, why: "medium one", priority: "medium" },
          { path: "docs.md", symbol: null, why: "low one", priority: "low" },
          { path: "big.py", symbol: "main", why: "the core", priority: "high" },
        ],
        next_actions: [],
      },
    });
    const list = reviewPriorities(report, files);
    expect(list.map((p) => [p.title, p.high])).toEqual([
      ["the core", true],
      ["medium one", false],
      ["low one", false],
    ]);
    expect(list[0].check).toBeNull();
  });

  it("never falls back to the largest files", () => {
    expect(reviewPriorities(reportOf(ID), files)).toEqual([]);
    expect(reviewPriorities(null, files)).toEqual([]);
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

describe("files a report names, and changes that name none", () => {
  const report = reportOf(ID, {
    nodes: [nodeOf("a", { paths: ["a.py", "b.py"] }), nodeOf("b", { paths: ["a.py"] })],
    behavior_changes: [changeOf("tied", { paths: ["c.py"] }), changeOf("loose"), changeOf("via-node", { node_ids: ["b"] })],
  });

  it("lists the files named by components and behavior changes, once each", () => {
    expect(reportedPaths(report)).toEqual(["a.py", "b.py", "c.py"]);
    expect(reportedPaths(null)).toEqual([]);
  });

  it("finds the behavior changes that cannot be shown next to a file", () => {
    expect(unattachedChanges(report, indexReport(report)).map((c) => c.id)).toEqual(["loose"]);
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
  it("separates test commands from other failures and counts failed tests", () => {
    const events = [
      event(1, "Edit a.py"),
      event(2, "$ pytest -q", { status: "failed", detail: { exit_code: 1, test_run: true } }),
      event(3, "$ pytest -q", { detail: { exit_code: 0, test_run: true } }),
      event(4, "$ ls nope", { tool_name: "Bash", status: "failed", detail: { exit_code: 2 } }),
    ];
    const checks = observedChecks(events);
    expect(checks.tests.map((e) => e.id)).toEqual([2, 3]);
    expect(checks.errors.map((e) => e.id)).toEqual([4]);
    expect(checks.failedTests).toBe(1);
  });
});

describe("interactions", () => {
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

  it("orders participants by first appearance and ignores ids the report does not define", () => {
    expect(participants(steps, index).map((n) => n.id)).toEqual(["app", "page", "shell"]);
  });

  it("shows the flow as it was before, as it is after, or everything", () => {
    expect(interactionsIn(steps, "before").map((s) => s.action)).toEqual(["renders", "renders tabs"]);
    expect(interactionsIn(steps, "after").map((s) => s.action)).toEqual(["renders", "portals nav", "unknown source"]);
    expect(interactionsIn(steps, "all")).toHaveLength(4);
  });

  it("links a behavior change to every component it names, in node_ids or interactions", () => {
    expect(nodesForChange(index, report.behavior_changes[0]).map((n) => n.id)).toEqual(["extra", "app", "page", "shell"]);
    expect(pathsForChange(index, report.behavior_changes[0])).toEqual(["x.ts", "App.tsx", "page.tsx", "Shell.tsx"]);
    expect(index.changesByNode.get("shell")?.map((c) => c.id)).toEqual(["change-1"]);
    expect(changesForPath(index, "App.tsx").map((c) => c.id)).toEqual(["change-1"]);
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
