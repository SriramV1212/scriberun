import { describe, expect, it } from "vitest";
import {
  arrowHead,
  distanceToSegment,
  edgePath,
  flowNodeIds,
  hasTwoSides,
  layoutFlow,
  MARKER_SIZE,
  NODE_HEIGHT,
  NODE_WIDTH,
  segmentCrossesRect,
  sideOptions,
  sideStatus,
  effectiveFilter,
  stepNumbers,
  stepShown,
  visibleNodeIds,
  visibleSelection,
  type FlowLayout,
  type Point,
} from "./flow";
import { indexReport } from "./report";
import { nodeOf, reportOf } from "./test-fixtures";
import type { Interaction } from "./types";

const ID = "11111111-1111-4111-8111-111111111111";

const step = (source: string, target: string, phase: Interaction["phase"], extra: Partial<Interaction> = {}): Interaction => ({
  source,
  target,
  action: `${source} to ${target}`,
  phase,
  ...extra,
});

// A payment consumer: one step only before, a failure path back up, and a component the report
// does not describe.
const FLOW: Interaction[] = [
  step("kafka", "handle", "both", { kind: "async" }),
  step("handle", "kafka", "before", { action: "commits the offset first" }),
  step("handle", "mark", "after"),
  step("mark", "table", "after", { kind: "data" }),
  step("handle", "apply", "both", { condition: "only if new" }),
  step("apply", "handle", "after", { kind: "failure" }),
  step("handle", "kafka", "after", { action: "commits the offset last" }),
  step("handle", "handle", "after", { action: "logs the outcome" }),
];

const index = indexReport(
  reportOf(ID, {
    nodes: [
      nodeOf("consumer", { name: "Consumer", kind: "class", status: "changed" }),
      nodeOf("handle", { name: "handle", kind: "method", parent_id: "consumer", status: "changed" }),
      nodeOf("mark", { name: "mark_processed", status: "added" }),
      nodeOf("table", { name: "processed_events", status: "added" }),
      nodeOf("apply", { name: "apply_payment", behavior_change: "unchanged" }),
    ],
  }),
);

describe("layoutFlow", () => {
  const layout = layoutFlow(FLOW, index);

  it("draws every component the flow names once, in order of first appearance", () => {
    expect(flowNodeIds(FLOW)).toEqual(["kafka", "handle", "mark", "table", "apply"]);
    expect(layout.nodes.map((n) => n.id)).toEqual(["kafka", "handle", "mark", "table", "apply"]);
  });

  it("labels components from the report, and says when the report does not describe one", () => {
    const byId = new Map(layout.nodes.map((n) => [n.id, n]));
    expect(byId.get("handle")).toMatchObject({ name: "handle", kind: "method", parent: "Consumer", status: "changed", described: true });
    expect(byId.get("apply")).toMatchObject({ status: "unchanged" });
    expect(byId.get("kafka")).toMatchObject({ name: "kafka", described: false, kind: null });
  });

  it("places components top to bottom without overlap, inside the graph's bounds", () => {
    const byId = new Map(layout.nodes.map((n) => [n.id, n]));
    expect(byId.get("kafka")!.y).toBeLessThan(byId.get("handle")!.y);
    expect(byId.get("handle")!.y).toBeLessThan(byId.get("mark")!.y);
    expect(byId.get("mark")!.y).toBeLessThan(byId.get("table")!.y);
    for (const a of layout.nodes) {
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.y).toBeGreaterThanOrEqual(0);
      expect(a.x + NODE_WIDTH).toBeLessThanOrEqual(layout.width + 0.5);
      expect(a.y + NODE_HEIGHT).toBeLessThanOrEqual(layout.height + 0.5);
      for (const b of layout.nodes) {
        if (a === b) continue;
        const apart = a.x + NODE_WIDTH <= b.x || b.x + NODE_WIDTH <= a.x || a.y + NODE_HEIGHT <= b.y || b.y + NODE_HEIGHT <= a.y;
        expect(apart, `${a.id} overlaps ${b.id}`).toBe(true);
      }
    }
  });

  it("routes every step, including parallel steps, steps back up and a step to itself", () => {
    expect(layout.edges.map((e) => e.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    for (const edge of layout.edges) {
      expect(edge.points.length, `step ${edge.index}`).toBeGreaterThanOrEqual(2);
      expect(edge.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    }
    // Two steps between the same pair (before and after) get their own markers.
    const [before, after] = [layout.edges[1].marker, layout.edges[6].marker];
    expect(before.x !== after.x || before.y !== after.y).toBe(true);
    // A step back up the flow ends at the upper component.
    const back = layout.edges[5].points;
    expect(back[back.length - 1].y).toBeLessThan(back[0].y);
  });

  it("handles an empty flow", () => {
    expect(layoutFlow([], index)).toMatchObject({ nodes: [], edges: [] });
  });
});

describe("showing one side of the flow", () => {
  it("shows unchanged steps on both sides and numbers what is shown from 1", () => {
    expect(FLOW.filter((s) => stepShown(s, "before")).map((s) => s.action)).toEqual([
      "kafka to handle",
      "commits the offset first",
      "handle to apply",
    ]);
    expect([...stepNumbers(FLOW, "before")]).toEqual([
      [0, 1],
      [1, 2],
      [4, 3],
    ]);
    expect(stepNumbers(FLOW, "all").get(7)).toBe(8);
    expect(stepNumbers(FLOW, "after").has(1)).toBe(false);
  });

  it("offers a side only when it shows something the others do not", () => {
    const labels = (flow: Interaction[]) => sideOptions(flow).map((o) => `${o.label}=${o.filter}`);
    expect(labels(FLOW)).toEqual(["What changed=all", "Before=before", "After=after"]);
    expect(labels([step("a", "b", "both"), step("b", "c", "after")])).toEqual(["Before=before", "After=all"]);
    expect(labels([step("a", "b", "both"), step("b", "c", "before")])).toEqual(["Before=all", "After=after"]);
    expect(labels([step("a", "b", "after")])).toEqual([]);
    // A side the switch does not offer shows the whole flow.
    expect(effectiveFilter([step("a", "b", "both"), step("b", "c", "after")], "after")).toBe("all");
    expect(effectiveFilter(FLOW, "after")).toBe("after");
  });

  it("knows when there are two sides to compare", () => {
    expect(hasTwoSides(FLOW)).toBe(true);
    expect(hasTwoSides([step("a", "b", "after")])).toBe(false); // all new
    expect(hasTwoSides([step("a", "b", "both")])).toBe(false); // nothing differs
  });
});

// -------------------------------------------------------------------------------------------------
// Geometry: what the reader sees must be unambiguous
// -------------------------------------------------------------------------------------------------

const step2 = (source: string, target: string, phase: Interaction["phase"], kind: Interaction["kind"] = "call"): Interaction => ({
  source,
  target,
  action: `${source} ${kind} ${target}`,
  phase,
  kind,
});

// An order placement: HTTP entry, validation branch, payment with retry and failure, a queue
// hand-off to async workers, a cache, and responses back up.
const ORDER: Interaction[] = [
  step2("client", "api", "both"),
  step2("api", "auth", "both"),
  step2("auth", "api", "both", "return"),
  step2("api", "validator", "after"),
  step2("validator", "api", "after", "failure"),
  step2("api", "orders", "both"),
  step2("orders", "inventory", "both"),
  step2("inventory", "db", "both", "data"),
  step2("orders", "payments", "both"),
  step2("payments", "gateway", "both"),
  step2("gateway", "payments", "after", "failure"),
  step2("payments", "payments", "after"),
  step2("payments", "gateway", "after"),
  step2("payments", "orders", "both", "return"),
  step2("orders", "db", "both", "data"),
  step2("orders", "cache", "after", "data"),
  step2("orders", "queue", "after", "async"),
  step2("orders", "mailer", "before"),
  step2("queue", "worker", "after", "async"),
  step2("worker", "mailer", "after"),
  step2("worker", "analytics", "after", "async"),
  step2("mailer", "smtp", "both"),
  step2("smtp", "mailer", "both", "failure"),
  step2("orders", "api", "both", "return"),
  step2("api", "client", "both", "return"),
  step2("worker", "queue", "after", "failure"),
];

// One coordinator calling six services and hearing back from each.
const FAN: Interaction[] = ["a", "b", "c", "d", "e", "f"].flatMap((id) => [step2("hub", id, "both"), step2(id, "hub", "after", "return")]);

const rectOf = (n: { x: number; y: number }) => ({ x: n.x, y: n.y, width: NODE_WIDTH, height: NODE_HEIGHT });
const segments = (points: Point[]) => points.slice(1).map((b, i) => [points[i], b] as const);

/** Every geometric promise the diagram makes, checked on one layout. */
function checkGeometry(layout: FlowLayout) {
  const problems: string[] = [];
  const nodes = layout.nodes;
  for (const a of nodes) {
    for (const b of nodes) {
      if (a.id < b.id) {
        const apart = a.x + NODE_WIDTH + 20 <= b.x || b.x + NODE_WIDTH + 20 <= a.x || a.y + NODE_HEIGHT + 20 <= b.y || b.y + NODE_HEIGHT + 20 <= a.y;
        if (!apart) problems.push(`${a.id} is too close to ${b.id}`);
      }
    }
  }
  for (const edge of layout.edges) {
    const name = `step ${edge.index + 1} (${edge.step.source} to ${edge.step.target})`;
    // No route passes through any component card, its own included.
    for (const node of nodes) {
      if (segments(edge.points).some(([a, b]) => segmentCrossesRect(a, b, rectOf(node)))) problems.push(`${name} crosses ${node.id}`);
    }
    // Its marker sits on its own line, and on no other.
    const own = Math.min(...segments(edge.points).map(([a, b]) => distanceToSegment(edge.marker, a, b)));
    if (own > 0.5) problems.push(`${name}: marker is ${own.toFixed(1)}px off its line`);
    for (const other of layout.edges) {
      if (other === edge) continue;
      const near = Math.min(...segments(other.points).map(([a, b]) => distanceToSegment(edge.marker, a, b)));
      if (near < MARKER_SIZE / 2 + 2) problems.push(`step ${other.index + 1} runs through the marker of ${name}`);
      if (Math.hypot(edge.marker.x - other.marker.x, edge.marker.y - other.marker.y) < MARKER_SIZE + 2 && edge.index < other.index) {
        problems.push(`markers of ${name} and step ${other.index + 1} overlap`);
      }
    }
    // Markers never sit on a card.
    for (const node of nodes) {
      const r = rectOf(node);
      const m = edge.marker;
      if (m.x > r.x - MARKER_SIZE / 2 && m.x < r.x + r.width + MARKER_SIZE / 2 && m.y > r.y - MARKER_SIZE / 2 && m.y < r.y + r.height + MARKER_SIZE / 2) {
        problems.push(`${name}: marker touches ${node.id}`);
      }
    }
    // Arrows meet a component squarely, on its border.
    const end = edge.points[edge.points.length - 1];
    const before = edge.points[edge.points.length - 2];
    const target = rectOf(nodes.find((n) => n.id === edge.step.target)!);
    const onBorder =
      edge.step.source === edge.step.target
        ? Math.abs(end.x - (target.x + NODE_WIDTH)) < 0.5
        : Math.abs(end.y - target.y) < 0.5 || Math.abs(end.y - (target.y + NODE_HEIGHT)) < 0.5;
    if (!onBorder) problems.push(`${name} does not end on its target's border`);
    if (edge.step.source !== edge.step.target && Math.abs(end.x - before.x) > 0.5) problems.push(`${name} arrives at an angle`);
    // No stretch of this line lies on top of another step's line.
    for (const other of layout.edges) {
      if (other.index <= edge.index) continue;
      for (const [a, b] of segments(edge.points)) {
        for (const [c, d] of segments(other.points)) {
          const flat = Math.abs(a.y - b.y) < 0.5 && Math.abs(c.y - d.y) < 0.5 && Math.abs(a.y - c.y) < 0.5;
          const upright = Math.abs(a.x - b.x) < 0.5 && Math.abs(c.x - d.x) < 0.5 && Math.abs(a.x - c.x) < 0.5;
          const shared = flat
            ? Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x))
            : upright
              ? Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y))
              : 0;
          if (shared > 1) problems.push(`${name} runs along step ${other.index + 1}`);
        }
      }
    }
  }
  return problems;
}

describe("flow geometry", () => {
  it.each([
    ["a payment consumer with a self-step, a failure path and parallel steps", FLOW],
    ["a 26-step order placement with branches, async work, retries and failures", ORDER],
    ["a coordinator fanning out to six services and hearing back", FAN],
  ])("keeps %s readable", (_, flow) => {
    const layout = layoutFlow(flow, index);
    expect(checkGeometry(layout)).toEqual([]);
  });

  it("gives every step leaving or entering a component its own port", () => {
    const layout = layoutFlow(FAN, index);
    const hub = layout.nodes.find((n) => n.id === "hub")!;
    const atHub = layout.edges.flatMap((e) =>
      [e.points[0], e.points[e.points.length - 1]].filter((p) => p.x >= hub.x && p.x <= hub.x + NODE_WIDTH && Math.abs(p.y - (hub.y + NODE_HEIGHT)) < 0.5),
    );
    expect(atHub).toHaveLength(12);
    expect(new Set(atHub.map((p) => Math.round(p.x))).size).toBe(12);
  });

  it("reads in execution order: the entry point first, what it calls below it", () => {
    const layout = layoutFlow(ORDER, index);
    const y = (id: string) => layout.nodes.find((n) => n.id === id)!.y;
    expect(y("client")).toBeLessThan(y("api"));
    expect(y("api")).toBeLessThan(y("orders"));
    expect(y("orders")).toBeLessThan(y("payments"));
    expect(y("payments")).toBeLessThan(y("gateway"));
    expect(y("queue")).toBeLessThan(y("worker"));
  });

  it("detects a route that would cross a card or miss its marker", () => {
    expect(segmentCrossesRect({ x: 0, y: 50 }, { x: 100, y: 50 }, { x: 40, y: 0, width: 20, height: 100 })).toBe(true);
    expect(segmentCrossesRect({ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 0, y: 0, width: 20, height: 100 })).toBe(false); // along an edge
    const layout = layoutFlow(FLOW, index);
    layout.edges[2].marker = { x: layout.edges[2].marker.x + 40, y: layout.edges[2].marker.y };
    expect(checkGeometry(layout).some((p) => p.includes("off its line"))).toBe(true);
  });
});

describe("one side at a time", () => {
  it("shows only the components that take part in that side", () => {
    expect([...visibleNodeIds(FLOW, "before")].sort()).toEqual(["apply", "handle", "kafka"]);
    expect([...visibleNodeIds(FLOW, "after")].sort()).toEqual(["apply", "handle", "kafka", "mark", "table"]);
  });

  it("drops a selection the side hides, and keeps one it shows", () => {
    const drawn = new Set(flowNodeIds(FLOW));
    expect(visibleSelection({ kind: "node", id: "mark" }, FLOW, "before", drawn)).toBeNull();
    expect(visibleSelection({ kind: "node", id: "mark" }, FLOW, "after", drawn)).toEqual({ kind: "node", id: "mark" });
    expect(visibleSelection({ kind: "step", index: 1 }, FLOW, "after", drawn)).toBeNull();
    expect(visibleSelection({ kind: "step", index: 1 }, FLOW, "before", drawn)).toEqual({ kind: "step", index: 1 });
    expect(visibleSelection({ kind: "step", index: 99 }, FLOW, "all", drawn)).toBeNull();
    // A component only the report describes (like a method's class) stays selectable.
    expect(visibleSelection({ kind: "node", id: "consumer" }, FLOW, "before", drawn)).toEqual({ kind: "node", id: "consumer" });
  });

  it("words a component's status for the side shown", () => {
    expect(sideStatus("added", "all")).toBe("New");
    expect(sideStatus("added", "before")).toBeNull();
    expect(sideStatus("removed", "after")).toBeNull();
    expect(sideStatus("removed", "before")).toBe("Removed");
    expect(sideStatus("unchanged", "all")).toBeNull();
  });
});

describe("drawing helpers", () => {
  it("runs orthogonally between ranks, so steps leaving one component never lie on top of each other", () => {
    for (const edge of layoutFlow(ORDER, index).edges) {
      if (edge.step.source === edge.step.target) continue;
      for (const [a, b] of segments(edge.points)) {
        expect(Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01, `step ${edge.index + 1}`).toBe(true);
      }
    }
  });

  it("draws straight runs joined by small rounded corners", () => {
    expect(edgePath([{ x: 0, y: 0 }, { x: 0, y: 10 }])).toBe("M0,0 L0,10");
    expect(edgePath([{ x: 0, y: 0 }, { x: 0, y: 40 }, { x: 40, y: 40 }])).toBe("M0,0 L0,32 Q0,40 8,40 L40,40");
    expect(edgePath([])).toBe("");
  });

  it("points the arrowhead along the last segment", () => {
    const head = arrowHead([{ x: 0, y: 0 }, { x: 0, y: 10 }]);
    expect(head.startsWith("M0,10 ")).toBe(true);
    // Both back corners sit above the tip for a downward arrow.
    const ys = head.match(/L[\d.-]+,([\d.-]+)/g)!.map((part) => Number(part.split(",")[1]));
    expect(ys.every((y) => y < 10)).toBe(true);
    expect(arrowHead([{ x: 0, y: 0 }])).toBe("");
  });
});
