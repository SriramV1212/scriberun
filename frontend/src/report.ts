/**
 * Pure helpers that connect the agent's report to what ScribeRun observed.
 *
 * The report explains (claims); the observed file list is evidence. These helpers only join the
 * two by path and id so the views can link to each other. Nothing here judges whether a claim is
 * true.
 */
import type {
  ActivityEvent,
  BehaviorChange,
  ChangedFile,
  ContextFile,
  DirectoryNote,
  FileNote,
  Impact,
  Interaction,
  LogicChange,
  Operation,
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
// Interactions
// -------------------------------------------------------------------------------------------------

/** Components that take part in a change's interactions, in order of first appearance. */
export function participants(interactions: Interaction[], index: ReportIndex): ReportNode[] {
  const seen = new Map<string, ReportNode>();
  for (const step of interactions) {
    for (const id of [step.source, step.target]) {
      const node = index.nodeById.get(id);
      if (node && !seen.has(id)) seen.set(id, node);
    }
  }
  return [...seen.values()];
}

export type PhaseFilter = "all" | "before" | "after";

/** Interactions as they were before, as they are after, or all of them (to see what differs). */
export function interactionsIn(interactions: Interaction[], filter: PhaseFilter): Interaction[] {
  if (filter === "all") return interactions;
  return interactions.filter((step) => step.phase === "both" || step.phase === filter);
}

/** Paths a node points at, without duplicates, in report order. */
export function pathsOfNode(node: ReportNode): string[] {
  return [...new Set(node.source_refs.map((ref) => ref.path))];
}

/** Behavior changes that list `path`, or are implemented by components that live in it. */
export function changesForPath(index: ReportIndex, path: string): BehaviorChange[] {
  const out: BehaviorChange[] = [...(index.changesByPath.get(path) ?? [])];
  for (const node of index.nodesByPath.get(path) ?? []) {
    for (const change of index.changesByNode.get(node.id) ?? []) {
      if (!out.includes(change)) out.push(change);
    }
  }
  return out;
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

/**
 * Where an operation is explained in Files: its before and after comparison, opened on one of its
 * files, when it has one with files; otherwise its first file. Null when it names no file (an
 * operation without files is shown on the overview itself, under Before and after).
 */
export function operationTarget(op: Operation, index: ReportIndex): { change: string } | { file: string } | null {
  const change = index.changesById.get(op.id);
  if (change && pathsForChange(index, change).length > 0) return { change: op.id };
  const fromNodes = op.node_ids.flatMap((id) => {
    const node = index.nodeById.get(id);
    return node ? pathsOfNode(node) : [];
  });
  const path = op.paths[0] ?? fromNodes[0];
  return path ? { file: path } : null;
}

// -------------------------------------------------------------------------------------------------
// Review priorities
// -------------------------------------------------------------------------------------------------

export interface ReviewPriority {
  title: string;
  why: string | null;
  check: string | null;
  path: string;
  symbol: string | null;
  high: boolean;
  /** The observed change to this path, when ScribeRun saw one. */
  file: ChangedFile | null;
}

/**
 * What deserves a closer review, as the agent judged it. Newer reports give descriptive items;
 * older ones only point at files (`start_here`), whose reason becomes the title and whose "low"
 * level is dropped. There is no fallback by size: lines changed say nothing about consequences.
 */
export function reviewPriorities(report: RunReport | null, files: ChangedFile[]): ReviewPriority[] {
  if (!report) return [];
  const byPath = new Map(files.map((file) => [file.path, file]));
  const items = report.review_guide.items;
  const list: Omit<ReviewPriority, "file">[] =
    items.length > 0
      ? items.map((item) => ({ ...item }))
      : report.review_guide.start_here.map((focus) => ({
          title: focus.why,
          why: null,
          check: null,
          path: focus.path,
          symbol: focus.symbol,
          high: focus.priority === "high",
        }));
  // High first; otherwise keep the agent's order.
  return list
    .map((item, order) => ({ item, order }))
    .sort((a, b) => Number(b.item.high) - Number(a.item.high) || a.order - b.order)
    .map(({ item }) => ({ ...item, file: byPath.get(item.path) ?? null }));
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

/** Whether a file was explained as cosmetic, so the view can keep it to a line. */
export function isCosmetic(note: FileNote | null): boolean {
  return note?.significance === "cosmetic";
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

/** Behavior changes that point at no file, so Files cannot show them next to one. */
export function unattachedChanges(report: RunReport | null, index: ReportIndex): BehaviorChange[] {
  if (!report) return [];
  return comparisonsOf(report).filter((change) => pathsForChange(index, change).length === 0);
}

export const UNGROUPED = "Other files";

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
// Before / after steps
// -------------------------------------------------------------------------------------------------

export interface StepMark {
  text: string;
  /** Index of the identical step on the other side, or null when this step has no twin. */
  pair: number | null;
}

const normalize = (step: string) => step.toLowerCase().replace(/\s+/g, " ").replace(/[.;]+$/, "").trim();

/**
 * Match steps that are the same before and after (longest common subsequence on the wording), so
 * the view can quieten what stayed the same and draw attention to what differs. This compares the
 * agent's own wording only; it is not a trace of execution.
 */
export function alignSteps(before: string[], after: string[]): { before: StepMark[]; after: StepMark[] } {
  const a = before.map(normalize);
  const b = after.map(normalize);
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const beforeMarks: StepMark[] = before.map((text) => ({ text, pair: null }));
  const afterMarks: StepMark[] = after.map((text) => ({ text, pair: null }));
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      beforeMarks[i].pair = j;
      afterMarks[j].pair = i;
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return { before: beforeMarks, after: afterMarks };
}

// -------------------------------------------------------------------------------------------------
// Observed checks
// -------------------------------------------------------------------------------------------------

export interface ObservedChecks {
  /** Commands ScribeRun recognised as test runs, oldest first. */
  tests: ActivityEvent[];
  /** Other tool calls that failed or were interrupted. */
  errors: ActivityEvent[];
  failedTests: number;
}

export function observedChecks(events: ActivityEvent[]): ObservedChecks {
  const tests = events.filter((event) => event.detail.test_run);
  const errors = events.filter((event) => !event.detail.test_run && event.status !== "ok");
  return { tests, errors, failedTests: tests.filter((event) => event.status !== "ok").length };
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
