/**
 * Pure helpers that connect the agent's report to what ScribeRun observed.
 *
 * The report explains (claims); the observed file list is evidence. These helpers only join the
 * two by path and id so the views can link to each other. Nothing here judges whether a claim is
 * true.
 */
import { commandOf, coversEarlierRun, testOutcomeOf, type TestOutcome } from "./tests";
import type {
  ActivityEvent,
  BehaviorChange,
  ChangedFile,
  ContextFile,
  DirectoryNote,
  FileNote,
  Impact,
  LogicChange,
  ReportNode,
  ReviewFocus,
  ReviewItem,
  RunReport,
} from "./types";

export interface ReportIndex {
  noteByPath: Map<string, FileNote>;
  /** Older review guidance (`start_here`), by path. */
  focusByPath: Map<string, ReviewFocus>;
  /** Review priorities, by the path they point at. */
  itemsByPath: Map<string, ReviewItem[]>;
  dirByPath: Map<string, DirectoryNote>;
  contextByPath: Map<string, ContextFile>;
  /** Other files whose explanation names this one as related: path -> [{ path, how }]. */
  linkedFrom: Map<string, { path: string; how: string }[]>;
  /** Behavior changes that list a file directly (`paths`). */
  changesByPath: Map<string, BehaviorChange[]>;
  changesById: Map<string, BehaviorChange>;
  nodeById: Map<string, ReportNode>;
  nodesByPath: Map<string, ReportNode[]>;
  /** Behavior changes a component implements or takes part in. */
  changesByNode: Map<string, BehaviorChange[]>;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) {
    if (!list.includes(value)) list.push(value);
  } else {
    map.set(key, [value]);
  }
}

/**
 * The report's before/after comparisons for the current views: the older `behavior_changes`, plus
 * every operation (report schema 3) that has before/after steps or a flow. Operations listed only
 * by title and summary are not comparisons. Interim bridge until the Review view shows operations.
 */
export function comparisonsOf(report: RunReport): BehaviorChange[] {
  const seen = new Set(report.behavior_changes.map((change) => change.id));
  const fromOperations = (report.operations ?? [])
    .filter((op) => (op.before.length || op.after.length || op.flow.length) && !seen.has(op.id))
    .map(
      (op): BehaviorChange => ({
        id: op.id,
        title: op.title,
        description: op.why ? `${op.summary} ${op.why}` : op.summary,
        representation: "flow",
        before_steps: op.before,
        after_steps: op.after,
        uncertainties: op.uncertainties,
        node_ids: op.node_ids,
        interactions: op.flow,
        paths: op.paths,
      }),
    );
  return [...report.behavior_changes, ...fromOperations];
}

export function indexReport(report: RunReport | null): ReportIndex {
  const index: ReportIndex = {
    noteByPath: new Map(),
    focusByPath: new Map(),
    itemsByPath: new Map(),
    dirByPath: new Map(),
    contextByPath: new Map(),
    linkedFrom: new Map(),
    changesByPath: new Map(),
    changesById: new Map(),
    nodeById: new Map(),
    nodesByPath: new Map(),
    changesByNode: new Map(),
  };
  if (!report) return index;
  for (const note of report.file_notes) {
    index.noteByPath.set(note.path, note);
    for (const link of note.related) {
      if (link.path !== note.path) push(index.linkedFrom, link.path, { path: note.path, how: link.how });
    }
  }
  for (const focus of report.review_guide.start_here) {
    if (!index.focusByPath.has(focus.path)) index.focusByPath.set(focus.path, focus);
  }
  for (const item of report.review_guide.items) push(index.itemsByPath, item.path, item);
  for (const dir of report.directory_notes) index.dirByPath.set(dir.path.replace(/\/+$/, ""), dir);
  for (const context of report.context_files) index.contextByPath.set(context.path, context);
  const comparisons = comparisonsOf(report);
  for (const change of comparisons) {
    index.changesById.set(change.id, change);
    for (const path of change.paths) push(index.changesByPath, path, change);
  }
  for (const node of report.nodes) {
    index.nodeById.set(node.id, node);
    for (const ref of node.source_refs) push(index.nodesByPath, ref.path, node);
  }
  for (const change of comparisons) {
    for (const id of change.node_ids) push(index.changesByNode, id, change);
    for (const step of change.interactions) {
      push(index.changesByNode, step.source, change);
      push(index.changesByNode, step.target, change);
    }
  }
  return index;
}

// -------------------------------------------------------------------------------------------------
// Components and behavior changes
// -------------------------------------------------------------------------------------------------

/** Paths a node points at, without duplicates, in report order. */
export function pathsOfNode(node: ReportNode): string[] {
  return [...new Set(node.source_refs.map((ref) => ref.path))];
}

/** Components a behavior change names, either as implementers or in its interactions. */
export function nodesForChange(index: ReportIndex, change: BehaviorChange): ReportNode[] {
  const ids = new Set([...change.node_ids, ...change.interactions.flatMap((s) => [s.source, s.target])]);
  return [...ids].map((id) => index.nodeById.get(id)).filter((node): node is ReportNode => Boolean(node));
}

/** Files a behavior change lists, then those of the components that implement it. */
export function pathsForChange(index: ReportIndex, change: BehaviorChange): string[] {
  const paths = new Set<string>(change.paths);
  for (const id of nodesForChange(index, change).map((node) => node.id)) {
    const node = index.nodeById.get(id);
    if (node) pathsOfNode(node).forEach((path) => paths.add(path));
  }
  return [...paths];
}

// -------------------------------------------------------------------------------------------------
// Operations and impacts on the overview
// -------------------------------------------------------------------------------------------------

/** System impacts, high ones first, otherwise in the agent's order. */
export function impactsOf(report: RunReport | null): Impact[] {
  const impacts = report?.impacts ?? [];
  return impacts
    .map((impact, order) => ({ impact, order }))
    .sort((a, b) => Number(b.impact.high) - Number(a.impact.high) || a.order - b.order)
    .map(({ impact }) => impact);
}

/** The files an impact names directly, through its components or through its changes. */
export function impactPaths(impact: Impact, index: ReportIndex, behaviors: Behavior[]): string[] {
  const paths = [
    ...impact.paths,
    ...impact.node_ids.flatMap((id) => {
      const node = index.nodeById.get(id);
      return node ? pathsOfNode(node) : [];
    }),
    ...impact.operation_ids.flatMap((id) => behaviors.find((b) => b.id === id)?.paths ?? []),
  ];
  return [...new Set(paths)];
}

/** One place to inspect for an impact and what to look for there. */
export interface ImpactCheckEntry {
  path: string;
  symbol: string | null;
  lookFor: string;
  /** "report": the impact's own check. The others are older reports' guidance on the same files. */
  from: "report" | "review" | "file";
}

/**
 * What to inspect for an impact: its own checks when the report has them. Older reports have none,
 * so the review items and file notes that already say what to check in the impact's files stand in
 * (same text, shown where the impact is). Nothing is written for the agent.
 */
export function impactChecks(impact: Impact, index: ReportIndex, behaviors: Behavior[]): ImpactCheckEntry[] {
  const own = impact.checks ?? [];
  if (own.length > 0) {
    return own.map((check) => ({ path: check.path, symbol: check.symbol ?? null, lookFor: check.look_for, from: "report" }));
  }
  const out: ImpactCheckEntry[] = [];
  const seen = new Set<string>();
  const add = (entry: ImpactCheckEntry) => {
    const key = `${entry.path}\n${entry.lookFor}`;
    if (entry.lookFor.trim() && !seen.has(key)) {
      seen.add(key);
      out.push(entry);
    }
  };
  for (const path of impactPaths(impact, index, behaviors)) {
    for (const item of index.itemsByPath.get(path) ?? []) add({ path, symbol: item.symbol ?? null, lookFor: item.check, from: "review" });
    const review = index.noteByPath.get(path)?.review;
    if (review) add({ path, symbol: null, lookFor: review, from: "file" });
  }
  return out;
}

// -------------------------------------------------------------------------------------------------
// Overview dashboard
// -------------------------------------------------------------------------------------------------

/** A change to how the application behaves, from either report format, for the overview. */
export interface Behavior {
  id: string;
  title: string;
  status: "added" | "changed" | "removed" | null;
  summary: string;
  /** One line each on how it behaved before and now; null when the report has none (older reports). */
  beforeSummary: string | null;
  afterSummary: string | null;
  why: string | null;
  trigger: string | null;
  before: string[];
  after: string[];
  uncertainties: string[];
  /** Files that implement it, in report order. */
  paths: string[];
}

/**
 * Behavioral changes: operations (report schema 3) and the older `behavior_changes`, with the
 * files each names directly or through its components. Detailed ones (with steps) come first,
 * then the ones the agent only named, keeping its order within each.
 */
export function behaviorsOf(report: RunReport | null, index: ReportIndex): Behavior[] {
  if (!report) return [];
  const nodePaths = (ids: string[]) => ids.flatMap((id) => {
    const node = index.nodeById.get(id);
    return node ? pathsOfNode(node) : [];
  });
  const unique = (paths: string[]) => [...new Set(paths)];
  const seen = new Set<string>();
  const out: Behavior[] = [];
  for (const op of report.operations ?? []) {
    seen.add(op.id);
    out.push({
      id: op.id,
      title: op.title,
      status: op.status ?? null,
      summary: op.summary,
      beforeSummary: op.before_summary?.trim() || null,
      afterSummary: op.after_summary?.trim() || null,
      why: op.why,
      trigger: op.trigger,
      before: op.before,
      after: op.after,
      uncertainties: op.uncertainties,
      paths: unique([...op.paths, ...nodePaths(op.node_ids), ...op.flow.flatMap((step) => nodePaths([step.source, step.target]))]),
    });
  }
  for (const change of report.behavior_changes) {
    if (seen.has(change.id)) continue;
    out.push({
      id: change.id,
      title: change.title,
      status: null,
      summary: change.description,
      beforeSummary: null,
      afterSummary: null,
      why: null,
      trigger: null,
      before: change.before_steps,
      after: change.after_steps,
      uncertainties: change.uncertainties,
      // Its own files, then those of every component it names, in node_ids or its interactions.
      paths: pathsForChange(index, change),
    });
  }
  const detailed = (b: Behavior) => b.before.length + b.after.length > 0;
  return [...out.filter(detailed), ...out.filter((b) => !detailed(b))];
}

/** A summary as separate points: one per sentence. A single sentence stays a paragraph. */
export function summaryPoints(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  return trimmed
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'`(])/)
    .map((point) => point.trim())
    .filter(Boolean);
}

/** Steps that are routine for any change, not something this run needs from the developer. */
const ROUTINE_STEP = /^(please\s+)?(commit|push|merge|review|re-?review|continue|proceed|open (a )?(pr|pull request)|create (a )?(pr|pull request)|start (the next )?(stage|phase))\b/i;

/**
 * What the developer must do for the change to work or be trusted (a migration, a setting, a
 * manual check). Routine steps such as committing or reviewing are left out; newer reports are
 * asked not to send them at all.
 */
export function requiredActions(report: RunReport | null): string[] {
  return (report?.review_guide.next_actions ?? []).filter((action) => !ROUTINE_STEP.test(action.trim()));
}

// -------------------------------------------------------------------------------------------------
// File explanations
// -------------------------------------------------------------------------------------------------

/** A logic change to show next to the diff, from the file's explanation or an older report. */
export interface Explained extends LogicChange {
  /** "component": built from an older report's component entry (no snippets, names only). */
  from: "file" | "component";
}

/**
 * The logic changes to explain for a file. Older reports have none, so the components that live
 * in the file stand in for them, using the component name to find its code. Components the agent
 * marked "unchanged" are left out.
 */
export function explainedChanges(path: string, index: ReportIndex): Explained[] {
  const note = index.noteByPath.get(path);
  if (note && note.logic_changes.length > 0) return note.logic_changes.map((c) => ({ ...c, from: "file" }));
  return (index.nodesByPath.get(path) ?? [])
    .filter((node) => node.behavior_change.trim().toLowerCase().replace(/\.$/, "") !== "unchanged")
    .map((node) => ({
      title: node.name,
      significance: "behavior",
      before: null,
      after: node.behavior_change,
      why: null,
      consequences: null,
      symbols: [
        ...new Set([
          ...node.source_refs.filter((ref) => ref.path === path && ref.symbol).map((ref) => ref.symbol!),
          node.name,
        ]),
      ],
      anchors: [],
      from: "component",
    }));
}

/** The note of the nearest folder above `path` that the agent explained, if any. */
export function folderNote(path: string, index: ReportIndex): DirectoryNote | null {
  const parts = path.split("/").slice(0, -1);
  for (let n = parts.length; n > 0; n--) {
    const note = index.dirByPath.get(parts.slice(0, n).join("/"));
    if (note) return note;
  }
  return null;
}

export interface FileLink {
  path: string;
  how: string;
  /** "out": this file's explanation names the other; "in": the other file names this one. */
  direction: "out" | "in";
}

/** Files that work with `path`, in both directions, each once (this file's own wording wins). */
export function fileLinks(path: string, index: ReportIndex): FileLink[] {
  const out: FileLink[] = (index.noteByPath.get(path)?.related ?? [])
    .filter((link) => link.path !== path)
    .map((link) => ({ ...link, direction: "out" }));
  const named = new Set(out.map((link) => link.path));
  for (const link of index.linkedFrom.get(path) ?? []) {
    if (!named.has(link.path)) {
      out.push({ ...link, direction: "in" });
      named.add(link.path);
    }
  }
  return out;
}

// -------------------------------------------------------------------------------------------------
// File explorer entries
// -------------------------------------------------------------------------------------------------

/** One row of the file explorer: an observed change, an agent note, or both. */
export interface FileEntry {
  path: string;
  /** null when the agent mentions the file but ScribeRun observed no change to it. */
  file: ChangedFile | null;
  note: FileNote | null;
}

/**
 * Explorer rows: observed changes, then files the agent explained but ScribeRun did not see
 * change. `extraPaths` adds further files the report points at (used for report-only runs, whose
 * older reports may only name files through their components).
 */
export function fileEntries(files: ChangedFile[], report: RunReport | null, extraPaths: string[] = []): FileEntry[] {
  const notes = new Map((report?.file_notes ?? []).map((note) => [note.path, note]));
  const entries: FileEntry[] = files.map((file) => ({
    path: file.path,
    file,
    note: notes.get(file.path) ?? null,
  }));
  const seen = new Set(files.map((file) => file.path));
  for (const note of report?.file_notes ?? []) {
    if (!seen.has(note.path)) {
      entries.push({ path: note.path, file: null, note });
      seen.add(note.path);
    }
  }
  for (const path of extraPaths) {
    if (!seen.has(path)) {
      entries.push({ path, file: null, note: null });
      seen.add(path);
    }
  }
  return entries;
}

/** Every file the report names through components or behavior changes, in report order. */
export function reportedPaths(report: RunReport | null): string[] {
  if (!report) return [];
  const paths = new Set<string>();
  for (const node of report.nodes) node.source_refs.forEach((ref) => paths.add(ref.path));
  for (const change of comparisonsOf(report)) change.paths.forEach((path) => paths.add(path));
  return [...paths];
}

/** Where files the agent gave no functional group are listed. */
export const UNGROUPED = "Not grouped";

export interface FileGroup {
  name: string;
  entries: FileEntry[];
}

/** Entries grouped by the agent's functional group, in first-seen order; ungrouped files last. */
export function groupEntries(entries: FileEntry[]): FileGroup[] {
  const groups = new Map<string, FileEntry[]>();
  const rest: FileEntry[] = [];
  for (const entry of entries) {
    const name = entry.note?.group;
    if (name) push(groups, name, entry);
    else rest.push(entry);
  }
  const out = [...groups].map(([name, list]) => ({ name, entries: list }));
  if (rest.length > 0) out.push({ name: UNGROUPED, entries: rest });
  return out;
}

export function hasGroups(entries: FileEntry[]): boolean {
  return entries.some((entry) => entry.note?.group);
}

// -------------------------------------------------------------------------------------------------
// Observed checks
// -------------------------------------------------------------------------------------------------

/** A recorded test run and what its exit code shows (see tests.ts). */
export interface TestRun {
  event: ActivityEvent;
  outcome: TestOutcome;
}

export interface ObservedChecks {
  /** Every command that ran tests, oldest first. */
  tests: TestRun[];
  /** The last run of each distinct test command, in order of first appearance. */
  latest: TestRun[];
  /** Of `latest`: tests that failed, passed, could not start, and the rest (unclear or interrupted). */
  failedTests: number;
  passedTests: number;
  notRunTests: number;
  unclearTests: number;
  /**
   * Of `latest`, the commands whose tests failed or could not start and that no later passing run
   * is shown to cover. Recovery is not established for these; it is not assumed either.
   */
  unresolved: TestRun[];
  /** The failed or not-run commands that a later passing run demonstrably covers, with that run. */
  resolved: { run: TestRun; by: TestRun }[];
  /** Other tool calls that failed or were interrupted. */
  errors: ActivityEvent[];
}

/**
 * The test runs among the recorded tool calls. A command run several times counts once, by its
 * last run, so a failure the agent then fixed is not reported as a failure. A command whose last
 * run failed or could not start is resolved only when a later passing run demonstrably covers it
 * (`coversEarlierRun`): a passing run of the same runner may have run other tests.
 */
export function observedChecks(events: ActivityEvent[]): ObservedChecks {
  const tests: TestRun[] = [];
  const errors: ActivityEvent[] = [];
  for (const event of events) {
    const outcome = testOutcomeOf(event);
    if (outcome) tests.push({ event, outcome });
    else if (event.status !== "ok") errors.push(event);
  }
  const last = new Map<string, TestRun>();
  for (const run of tests) {
    const command = commandOf(run.event);
    last.set(command, run);
  }
  // Keep the order in which the commands first ran.
  const firstSeen = [...new Set(tests.map((run) => commandOf(run.event)))];
  const latest = firstSeen.map((command) => last.get(command)!);
  const count = (outcome: TestOutcome) => latest.filter((run) => run.outcome === outcome).length;
  const unresolved: TestRun[] = [];
  const resolved: { run: TestRun; by: TestRun }[] = [];
  for (const run of latest) {
    if (run.outcome !== "failed" && run.outcome !== "not_run") continue;
    const later = tests.slice(tests.indexOf(run) + 1);
    const by = later.find((other) => other.outcome === "passed" && coversEarlierRun(other.event, run.event));
    if (by) resolved.push({ run, by });
    else unresolved.push(run);
  }
  return {
    tests,
    latest,
    failedTests: count("failed"),
    passedTests: count("passed"),
    notRunTests: count("not_run"),
    unclearTests: count("unclear") + count("interrupted"),
    unresolved,
    resolved,
    errors,
  };
}

/**
 * How many of the files ScribeRun observed changing have a note in the agent's report: a plain
 * count of paths, so nothing about the notes' quality is implied. Null when there is nothing to
 * compare (no report, or no observed files).
 */
export function explanationCoverage(
  report: RunReport | null,
  files: ChangedFile[] | null,
): { explained: number; total: number } | null {
  if (!report || !files || files.length === 0) return null;
  const noted = new Set(report.file_notes.map((note) => note.path));
  return { explained: files.filter((file) => noted.has(file.path)).length, total: files.length };
}
