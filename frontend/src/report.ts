/**
 * Pure helpers that connect the agent's report to what ScribeRun observed.
 *
 * The report explains (claims); the observed file list is evidence. These helpers only join the
 * two by path and id so the views can link to each other. Nothing here judges whether a claim is
 * true.
 */
import type {
  ActivityEvent,
  ChangedFile,
  ContextFile,
  DirectoryNote,
  FileNote,
  Impact,
  LogicChange,
  NodeStatus,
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
  /** Affected operations in report order, older behavior changes included. */
  operations: ReviewOperation[];
  operationById: Map<string, ReviewOperation>;
  /** Operations that list a file directly (`paths`). */
  operationsByPath: Map<string, ReviewOperation[]>;
  nodeById: Map<string, ReportNode>;
  nodesByPath: Map<string, ReportNode[]>;
  /** Operations a component takes part in, through its flow or its node list. */
  operationsByNode: Map<string, ReviewOperation[]>;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) {
    if (!list.includes(value)) list.push(value);
  } else {
    map.set(key, [value]);
  }
}

/** An affected operation as the Review shows it. */
export interface ReviewOperation extends Operation {
  /** Whether the before and after steps are in execution order (older comparisons are not). */
  ordered: boolean;
}

/**
 * The operations whose behavior changed: report schema 3 `operations`, then older reports'
 * `behavior_changes` in the same shape, so every report version reads the same way. Nothing is
 * dropped: an operation listed only by title and summary is still an operation.
 */
export function operationsOf(report: RunReport | null): ReviewOperation[] {
  if (!report) return [];
  const operations: ReviewOperation[] = (report.operations ?? []).map((op) => ({ ...op, ordered: true }));
  const seen = new Set(operations.map((op) => op.id));
  for (const change of report.behavior_changes) {
    if (seen.has(change.id)) continue;
    operations.push({
      id: change.id,
      title: change.title,
      summary: change.description,
      why: null,
      trigger: null,
      before: change.before_steps,
      after: change.after_steps,
      flow: change.interactions,
      node_ids: change.node_ids,
      paths: change.paths,
      uncertainties: change.uncertainties,
      ordered: change.representation === "flow",
    });
  }
  return operations;
}

/** Whether the agent explained an operation in full (steps or a flow), not only named it. */
export function isDetailed(op: Operation): boolean {
  return op.before.length > 0 || op.after.length > 0 || op.flow.length > 0;
}

export function indexReport(report: RunReport | null): ReportIndex {
  const index: ReportIndex = {
    noteByPath: new Map(),
    focusByPath: new Map(),
    itemsByPath: new Map(),
    dirByPath: new Map(),
    contextByPath: new Map(),
    linkedFrom: new Map(),
    operations: [],
    operationById: new Map(),
    operationsByPath: new Map(),
    nodeById: new Map(),
    nodesByPath: new Map(),
    operationsByNode: new Map(),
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
  for (const node of report.nodes) {
    index.nodeById.set(node.id, node);
    for (const ref of node.source_refs) push(index.nodesByPath, ref.path, node);
  }
  index.operations = operationsOf(report);
  for (const op of index.operations) {
    index.operationById.set(op.id, op);
    for (const path of op.paths) push(index.operationsByPath, path, op);
    for (const id of op.node_ids) push(index.operationsByNode, id, op);
    for (const step of op.flow) {
      push(index.operationsByNode, step.source, op);
      push(index.operationsByNode, step.target, op);
    }
  }
  return index;
}

// -------------------------------------------------------------------------------------------------
// Components and operations
// -------------------------------------------------------------------------------------------------

/** Paths a node points at, without duplicates, in report order. */
export function pathsOfNode(node: ReportNode): string[] {
  return [...new Set(node.source_refs.map((ref) => ref.path))];
}

/**
 * Whether the run added, changed or removed a component, as the agent reported it. Older reports
 * have no status, only their description of the change, which says "unchanged" when nothing did.
 */
export function nodeStatus(node: ReportNode): NodeStatus {
  if (node.status) return node.status;
  return node.behavior_change.trim().toLowerCase().replace(/\.$/, "") === "unchanged" ? "unchanged" : "changed";
}

/** Operations that list `path`, or that components living in it take part in. */
export function operationsForPath(index: ReportIndex, path: string): ReviewOperation[] {
  const out: ReviewOperation[] = [...(index.operationsByPath.get(path) ?? [])];
  for (const node of index.nodesByPath.get(path) ?? []) {
    for (const op of index.operationsByNode.get(node.id) ?? []) {
      if (!out.includes(op)) out.push(op);
    }
  }
  return index.operations.filter((op) => out.includes(op));
}

/** Component ids an operation names, in order of first appearance: its flow, then its node list. */
export function operationNodeIds(op: Operation): string[] {
  return [...new Set([...op.flow.flatMap((step) => [step.source, step.target]), ...op.node_ids])];
}

/** Components an operation names that the report describes. */
export function nodesForOperation(index: ReportIndex, op: Operation): ReportNode[] {
  return operationNodeIds(op)
    .map((id) => index.nodeById.get(id))
    .filter((node): node is ReportNode => Boolean(node));
}

/** Files an operation lists, then those of the components it names. */
export function pathsForOperation(index: ReportIndex, op: Operation): string[] {
  const paths = new Set<string>(op.paths);
  for (const node of nodesForOperation(index, op)) pathsOfNode(node).forEach((path) => paths.add(path));
  return [...paths];
}

const cleanSymbol = (symbol: string) => symbol.trim().replace(/\(\)$/, "");
const lastName = (symbol: string) => symbol.split(/\.|::|#/).pop() ?? symbol;

/** A logic change the agent explained for a component, with its position in the file's note. */
export interface NodeLogicChange {
  path: string;
  change: LogicChange;
  /** Index in that file's `logic_changes`, which Files uses to open the same explanation. */
  n: number;
}

/**
 * The logic changes the agent explained for a component, found through its structured references:
 * in each file the component lives in (`source_refs`), a logic change belongs to it when one of its
 * symbols is exactly the component's symbol there, its qualified name (`Class.method`), or for a
 * class one of the class's members. A bare name (`handle`) counts only when no other component in
 * that file has a symbol of that name, so similarly named symbols are never confused. Nothing is
 * matched by resemblance, and nothing is invented.
 */
export function logicChangesForNode(node: ReportNode, index: ReportIndex): NodeLogicChange[] {
  const out: NodeLogicChange[] = [];
  const parent = node.parent_id ? index.nodeById.get(node.parent_id) : undefined;
  for (const path of pathsOfNode(node)) {
    const refs = node.source_refs.filter((ref) => ref.path === path && ref.symbol).map((ref) => cleanSymbol(ref.symbol!));
    const exact = new Set([...refs, node.name, ...(parent ? [`${parent.name}.${node.name}`] : [])].map(cleanSymbol));
    // Bare names other components in this file are also known by.
    const others = new Set(
      (index.nodesByPath.get(path) ?? [])
        .filter((other) => other.id !== node.id && other.id !== node.parent_id)
        .flatMap((other) => [
          other.name,
          ...other.source_refs.filter((ref) => ref.path === path && ref.symbol).map((ref) => cleanSymbol(ref.symbol!)),
        ])
        .map(lastName),
    );
    const owns = (raw: string) => {
      const symbol = cleanSymbol(raw);
      const bare = !/\.|::|#/.test(symbol);
      // A bare name another component in this file also has could mean either: match neither.
      if (bare && others.has(symbol)) return false;
      if (exact.has(symbol)) return true;
      if (node.kind === "class" && [...exact].some((name) => symbol.startsWith(`${name}.`))) return true;
      return bare && [...exact].some((name) => lastName(name) === symbol);
    };
    (index.noteByPath.get(path)?.logic_changes ?? []).forEach((change, n) => {
      if (change.symbols.some(owns)) out.push({ path, change, n });
    });
  }
  return out;
}

/** System impacts, high ones first, otherwise in the agent's order. */
export function impactsOf(report: RunReport | null): Impact[] {
  const impacts = report?.impacts ?? [];
  return impacts
    .map((impact, order) => ({ impact, order }))
    .sort((a, b) => Number(b.impact.high) - Number(a.impact.high) || a.order - b.order)
    .map(({ impact }) => impact);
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
    .filter((node) => nodeStatus(node) !== "unchanged")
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

/** Every file the report names through components or operations, in report order. */
export function reportedPaths(report: RunReport | null): string[] {
  if (!report) return [];
  const paths = new Set<string>();
  for (const node of report.nodes) node.source_refs.forEach((ref) => paths.add(ref.path));
  for (const op of operationsOf(report)) op.paths.forEach((path) => paths.add(path));
  return [...paths];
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
