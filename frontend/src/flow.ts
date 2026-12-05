/**
 * Pure layout for an operation's flow diagram. The agent reports the flow as ordered steps
 * between components (report schema 3, `Operation.flow`). Dagre ranks the components top to
 * bottom in execution order and reserves a slot in every rank a step crosses, including a small
 * slot for the step's numbered marker. The routes are then drawn here, not by Dagre: each step
 * leaves its component through its own port, crosses every rank vertically through the slot
 * Dagre reserved for it, and only runs diagonally in the empty gaps between ranks. So a step
 * never passes through an unrelated component or another step's marker, and its marker sits on
 * its own line. Nothing here is specific to an application: the diagram is drawn from the
 * report's data alone.
 *
 * Between two ranks the steps run orthogonally: down (or up) out of a slot, along a horizontal
 * track of their own, then down into the next slot. Each step crossing a gap gets a different
 * track, ordered so that steps heading the same way do not cross, so lines never lie on top of
 * one another.
 */
import dagre from "@dagrejs/dagre";
import { nodeStatus, type ReportIndex } from "./report";
import type { Interaction, NodeStatus } from "./types";

export const NODE_WIDTH = 216;
export const NODE_HEIGHT = 64;
/** A step's marker: a numbered circle on its line. Dagre reserves a slightly larger square. */
export const MARKER_SIZE = 26;
const MARKER_SLOT = 30;
/** Clearance kept above and below anything placed in a rank when a step crosses it. */
const BAND_PAD = 6;
/** Ports keep this far from a component's corners. */
const PORT_INSET = 24;

export interface Point {
  x: number;
  y: number;
}

export interface FlowNode {
  id: string;
  name: string;
  kind: string | null;
  /** Name of the enclosing component (the class of a method), when the report gives one. */
  parent: string | null;
  status: NodeStatus;
  /** False when a step names a component the report does not describe. */
  described: boolean;
  /** Top-left corner. */
  x: number;
  y: number;
}

export interface FlowEdge {
  /** Position of the step in the operation's flow. */
  index: number;
  step: Interaction;
  /** The route from the source component's port to the target's, as a polyline. */
  points: Point[];
  /** Centre of the step's numbered marker, on the route. */
  marker: Point;
}

export interface FlowLayout {
  nodes: FlowNode[];
  edges: FlowEdge[];
  width: number;
  height: number;
}

/** "all" shows what changed (both sides, marked); "before" and "after" show one side. */
export type FlowFilter = "all" | "before" | "after";

/** What the reader chose in the diagram: a component, or a step by its position in the flow. */
export type FlowSelection = { kind: "node"; id: string } | { kind: "step"; index: number } | null;

/** Whether a step takes part in the flow as shown. */
export function stepShown(step: Interaction, filter: FlowFilter): boolean {
  return filter === "all" || step.phase === "both" || step.phase === filter;
}

/** Step numbers as the reader sees them: shown steps are numbered 1, 2, 3 in flow order. */
export function stepNumbers(flow: Interaction[], filter: FlowFilter): Map<number, number> {
  const numbers = new Map<number, number>();
  flow.forEach((step, i) => {
    if (stepShown(step, filter)) numbers.set(i, numbers.size + 1);
  });
  return numbers;
}

/** Components that take part in the shown steps; the others are not drawn on that side. */
export function visibleNodeIds(flow: Interaction[], filter: FlowFilter): Set<string> {
  return new Set(flow.filter((step) => stepShown(step, filter)).flatMap((step) => [step.source, step.target]));
}

/**
 * A selection that is still visible on this side, or null. A component named only in the report
 * (not drawn) stays selectable from the details panel, so it counts as visible.
 */
export function visibleSelection(
  selection: FlowSelection,
  flow: Interaction[],
  filter: FlowFilter,
  drawnIds: Set<string>,
): FlowSelection {
  if (!selection) return null;
  if (selection.kind === "step") {
    const step = flow[selection.index];
    return step && stepShown(step, filter) ? selection : null;
  }
  if (!drawnIds.has(selection.id)) return selection;
  return visibleNodeIds(flow, filter).has(selection.id) ? selection : null;
}

/**
 * The word a component card carries on each side. "What changed" names every change; "Before"
 * says which of the components shown were later changed or removed; "After" which are new or
 * changed. Unchanged components carry no word.
 */
export function sideStatus(status: NodeStatus, filter: FlowFilter): string | null {
  const words: Record<FlowFilter, Partial<Record<NodeStatus, string>>> = {
    all: { added: "New", changed: "Changed", removed: "Removed" },
    before: { changed: "Changed", removed: "Removed" },
    after: { added: "New", changed: "Changed" },
  };
  return words[filter][status] ?? null;
}

/** Whether the flow has two sides to compare, rather than being entirely new or unchanged. */
export function hasTwoSides(flow: Interaction[]): boolean {
  return sideOptions(flow).length > 0;
}

/**
 * Plain words for the kinds of step a reader cannot tell from the arrow alone. A plain call needs
 * none, and neither does a response: its arrow already points back to the caller.
 */
export const KIND_TAGS: Partial<Record<string, string>> = {
  async: "Runs in the background",
  data: "Reads or writes data",
  failure: "Failure path",
};

/** One choice in the side switch: the filter it applies and what it is called. */
export interface SideOption {
  filter: FlowFilter;
  label: string;
}

/**
 * The sides worth offering. "What changed" (both sides, marked) differs from "After" only when
 * some step happened only before, and from "Before" only when some step is new; a choice that
 * would show the same diagram as another is not offered.
 */
export function sideOptions(flow: Interaction[]): SideOption[] {
  const removed = flow.some((step) => step.phase === "before");
  const added = flow.some((step) => step.phase === "after");
  const unchanged = flow.some((step) => step.phase === "both");
  if (removed && added) {
    return [
      { filter: "all", label: "What changed" },
      { filter: "before", label: "Before" },
      { filter: "after", label: "After" },
    ];
  }
  if (added && unchanged) return [{ filter: "before", label: "Before" }, { filter: "all", label: "After" }];
  if (removed && unchanged) return [{ filter: "all", label: "Before" }, { filter: "after", label: "After" }];
  return [];
}

/** The filter a requested side means here; a side the switch does not offer shows everything. */
export function effectiveFilter(flow: Interaction[], side: FlowFilter): FlowFilter {
  return sideOptions(flow).some((option) => option.filter === side) ? side : "all";
}

/** Components in order of first appearance in the flow. */
export function flowNodeIds(flow: Interaction[]): string[] {
  return [...new Set(flow.flatMap((step) => [step.source, step.target]))];
}

interface Box {
  x: number;
  y: number;
}

/**
 * Lay out a flow. Steps that return or fail lead back up to a component already in the flow, so
 * the components read top to bottom in the order the operation reaches them.
 */
export function layoutFlow(flow: Interaction[], index: ReportIndex): FlowLayout {
  const graph = new dagre.graphlib.Graph({ multigraph: true });
  graph.setGraph({ rankdir: "TB", nodesep: 64, edgesep: 32, ranksep: 100, marginx: 20, marginy: 20 });
  graph.setDefaultEdgeLabel(() => ({}));
  const ids = flowNodeIds(flow);
  for (const id of ids) graph.setNode(id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  flow.forEach((step, i) => {
    // Calls and hand-offs pull their target below; responses and failures go back up, so they
    // weigh less when Dagre chooses which way an edge points.
    const backwards = step.kind === "return" || step.kind === "failure";
    graph.setEdge(
      step.source,
      step.target,
      { width: MARKER_SLOT, height: MARKER_SLOT, labelpos: "c", weight: backwards ? 1 : 2 },
      `step-${i}`,
    );
  });
  dagre.layout(graph);

  const centre = new Map<string, Box>(ids.map((id) => [id, { x: graph.node(id).x ?? 0, y: graph.node(id).y ?? 0 }]));
  const nodeRows = [...new Set([...centre.values()].map((c) => Math.round(c.y)))];
  const bandHalf = (y: number) =>
    (nodeRows.some((row) => Math.abs(row - y) < 1) ? NODE_HEIGHT / 2 : MARKER_SLOT / 2) + BAND_PAD;

  // Where each step crosses the ranks between its ends (Dagre's dummy positions), in order.
  const placed = flow.map((step, i) => graph.edge(step.source, step.target, `step-${i}`));
  const via = flow.map((step, i) => {
    const points = (placed[i].points ?? []).map(({ x, y }: Point) => ({ x, y }));
    return step.source === step.target ? [] : points.slice(1, -1);
  });

  // Ports: each step gets its own place on the side of a component it leaves or enters, ordered
  // by where the step goes next, so steps fan out instead of meeting in one point.
  const down = flow.map((step) => (centre.get(step.target)!.y >= centre.get(step.source)!.y ? 1 : -1));
  const sides = new Map<string, { edge: number; end: "out" | "in"; toward: number }[]>();
  flow.forEach((step, i) => {
    if (step.source === step.target) return;
    const first = via[i][0] ?? centre.get(step.target)!;
    const last = via[i][via[i].length - 1] ?? centre.get(step.source)!;
    const outSide = `${step.source}:${down[i] > 0 ? "bottom" : "top"}`;
    const inSide = `${step.target}:${down[i] > 0 ? "top" : "bottom"}`;
    if (!sides.has(outSide)) sides.set(outSide, []);
    if (!sides.has(inSide)) sides.set(inSide, []);
    sides.get(outSide)!.push({ edge: i, end: "out", toward: first.x });
    sides.get(inSide)!.push({ edge: i, end: "in", toward: last.x });
  });
  const ports = new Map<string, number>();
  for (const [side, list] of sides) {
    const id = side.slice(0, side.lastIndexOf(":"));
    const left = centre.get(id)!.x - NODE_WIDTH / 2 + PORT_INSET;
    const span = NODE_WIDTH - 2 * PORT_INSET;
    list
      .sort((a, b) => a.toward - b.toward || a.edge - b.edge)
      .forEach((port, k) => ports.set(`${port.edge}:${port.end}`, left + (span * (k + 1)) / (list.length + 1)));
  }

  const nodes: FlowNode[] = ids.map((id) => {
    const node = index.nodeById.get(id);
    const parent = node?.parent_id ? (index.nodeById.get(node.parent_id)?.name ?? null) : null;
    return {
      id,
      name: node?.name ?? id,
      kind: node?.kind ?? null,
      parent,
      status: node ? nodeStatus(node) : "unchanged",
      described: Boolean(node),
      x: centre.get(id)!.x - NODE_WIDTH / 2,
      y: centre.get(id)!.y - NODE_HEIGHT / 2,
    };
  });

  // Each step as vertical runs: out of its source, through each rank it crosses, into its target.
  interface Run {
    x: number;
    /** Centre of the rank the run is in, and where the run starts and ends vertically. */
    rank: number;
    from: number;
    to: number;
  }
  const runs: (Run[] | null)[] = flow.map((step, i) => {
    if (step.source === step.target) return null;
    const from = centre.get(step.source)!;
    const to = centre.get(step.target)!;
    const dir = down[i];
    const list: Run[] = [];
    const startY = from.y + (dir * NODE_HEIGHT) / 2;
    list.push({ x: ports.get(`${i}:out`)!, rank: from.y, from: startY, to: startY });
    for (const point of via[i]) {
      const half = bandHalf(point.y);
      list.push({ x: point.x, rank: point.y, from: point.y - dir * half, to: point.y + dir * half });
    }
    const endY = to.y - (dir * NODE_HEIGHT) / 2;
    list.push({ x: ports.get(`${i}:in`)!, rank: to.y, from: endY, to: endY });
    return list;
  });

  // Tracks: every move sideways between two ranks gets its own height in the gap between them.
  interface Move {
    edge: number;
    hop: number;
    top: number;
    bottom: number;
  }
  const gaps = new Map<string, { upper: number; lower: number; moves: Move[] }>();
  runs.forEach((list, i) => {
    list?.slice(1).forEach((run, k) => {
      const prev = list[k];
      if (Math.abs(prev.x - run.x) < 1) return;
      const [upper, lower] = prev.rank < run.rank ? [prev, run] : [run, prev];
      const key = `${Math.round(upper.rank)}:${Math.round(lower.rank)}`;
      if (!gaps.has(key)) gaps.set(key, { upper: upper.rank, lower: lower.rank, moves: [] });
      gaps.get(key)!.moves.push({ edge: i, hop: k + 1, top: upper.x, bottom: lower.x });
    });
  });
  const trackY = new Map<string, number>();
  for (const gap of gaps.values()) {
    const top = gap.upper + bandHalf(gap.upper);
    const bottom = gap.lower - bandHalf(gap.lower);
    // Moves to the right that end further right take higher tracks, and moves to the left that
    // end further left do, so moves heading the same way never cross each other.
    const rightward = gap.moves.filter((m) => m.bottom > m.top).sort((a, b) => b.bottom - a.bottom || a.edge - b.edge);
    const leftward = gap.moves.filter((m) => m.bottom < m.top).sort((a, b) => a.bottom - b.bottom || a.edge - b.edge);
    const ordered = [...rightward, ...leftward];
    ordered.forEach((move, k) => trackY.set(`${move.edge}:${move.hop}`, top + ((bottom - top) * (k + 1)) / (ordered.length + 1)));
  }

  const edges: FlowEdge[] = flow.map((step, i) => {
    const from = centre.get(step.source)!;
    const label = { x: placed[i].x ?? from.x, y: placed[i].y ?? from.y };
    const list = runs[i];
    if (!list) {
      // A loop out of the right side, round the slot Dagre reserved beside the component.
      const right = from.x + NODE_WIDTH / 2;
      const top = from.y - NODE_HEIGHT / 4;
      const bottom = from.y + NODE_HEIGHT / 4;
      return {
        index: i,
        step,
        points: [
          { x: right, y: top },
          { x: label.x, y: top },
          { x: label.x, y: bottom },
          { x: right, y: bottom },
        ],
        marker: { x: label.x, y: from.y },
      };
    }
    const points: Point[] = [];
    list.forEach((run, k) => {
      if (k > 0) {
        const y = trackY.get(`${i}:${k}`);
        if (y !== undefined) points.push({ x: list[k - 1].x, y }, { x: run.x, y });
      }
      points.push({ x: run.x, y: run.from }, { x: run.x, y: run.to });
    });
    return { index: i, step, points: simplify(points), marker: label };
  });

  const box = graph.graph();
  return { nodes, edges, width: box.width ?? 0, height: box.height ?? 0 };
}

/** Drop repeated points and points in the middle of a straight run. */
function simplify(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const point of points) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - point.x) < 0.01 && Math.abs(last.y - point.y) < 0.01) continue;
    const before = out[out.length - 2];
    if (before && last) {
      const cross = (last.x - before.x) * (point.y - before.y) - (last.y - before.y) * (point.x - before.x);
      if (Math.abs(cross) < 0.01) out.pop();
    }
    out.push(point);
  }
  return out;
}

// -------------------------------------------------------------------------------------------------
// Drawing and geometry
// -------------------------------------------------------------------------------------------------

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * An SVG path along a route: straight runs joined by short rounded corners, so the line stays
 * within a few pixels of the route and never cuts across what the route goes round.
 */
export function edgePath(points: Point[], radius = 8): string {
  if (points.length === 0) return "";
  let d = `M${round(points[0].x)},${round(points[0].y)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const inLength = Math.hypot(b.x - a.x, b.y - a.y);
    const outLength = Math.hypot(c.x - b.x, c.y - b.y);
    const r = Math.min(radius, inLength / 2, outLength / 2);
    const p = { x: b.x - ((b.x - a.x) / inLength) * r, y: b.y - ((b.y - a.y) / inLength) * r };
    const q = { x: b.x + ((c.x - b.x) / outLength) * r, y: b.y + ((c.y - b.y) / outLength) * r };
    d += ` L${round(p.x)},${round(p.y)} Q${round(b.x)},${round(b.y)} ${round(q.x)},${round(q.y)}`;
  }
  const last = points[points.length - 1];
  return points.length > 1 ? `${d} L${round(last.x)},${round(last.y)}` : d;
}

/** A closed arrowhead at the end of the route, pointing along its last segment. */
export function arrowHead(points: Point[], size = 10): string {
  if (points.length < 2) return "";
  const tip = points[points.length - 1];
  const from = points[points.length - 2];
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const spread = Math.PI / 6;
  const a = { x: tip.x - size * Math.cos(angle - spread), y: tip.y - size * Math.sin(angle - spread) };
  const b = { x: tip.x - size * Math.cos(angle + spread), y: tip.y - size * Math.sin(angle + spread) };
  return `M${round(tip.x)},${round(tip.y)} L${round(a.x)},${round(a.y)} L${round(b.x)},${round(b.y)} Z`;
}

/** Whether the segment from a to b passes through the inside of a rectangle (edges excluded). */
export function segmentCrossesRect(a: Point, b: Point, rect: { x: number; y: number; width: number; height: number }): boolean {
  // Liang-Barsky clipping against the open rectangle.
  const [x0, y0, x1, y1] = [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height];
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [
    [-dx, a.x - x0],
    [dx, x1 - a.x],
    [-dy, a.y - y0],
    [dy, y1 - a.y],
  ]) {
    if (Math.abs(p) < 1e-9) {
      if (q <= 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 >= t1) return false;
  }
  return t1 - t0 > 1e-6;
}

/** Shortest distance from a point to a segment. */
export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
