/**
 * An operation's flow, drawn with React Flow from the positions and routes in `flow.ts`. Each
 * component is a card that says what it is and, where it matters, what the run did to it; each
 * step is an arrow with a small numbered marker on it (the step's words are in the details panel,
 * and in the marker's tooltip). New steps are green, steps that only happened before are dashed
 * red, unchanged steps are grey, and a failure path is amber. "Before" and "After" show only the
 * components and steps of that side, in the same places, so the two can be compared. Choosing a
 * card or a marker selects it; what is not connected to the selection recedes a little.
 *
 * This is the agent's description of the source code, not a recorded trace.
 */
import {
  BaseEdge,
  ControlButton,
  Controls,
  EdgeLabelRenderer,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  arrowHead,
  edgePath,
  NODE_HEIGHT,
  NODE_WIDTH,
  sideStatus,
  stepShown,
  visibleNodeIds,
  type FlowEdge,
  type FlowFilter,
  type FlowLayout,
  type FlowNode,
  type FlowSelection,
} from "./flow";

export type { FlowSelection } from "./flow";

const Choose = createContext<(selection: FlowSelection) => void>(() => {});

type Emphasis = "normal" | "selected" | "dim";

interface NodeData extends Record<string, unknown> {
  node: FlowNode;
  status: string | null;
  emphasis: Emphasis;
}

interface EdgeData extends Record<string, unknown> {
  edge: FlowEdge;
  number: number;
  emphasis: Emphasis;
}

const PHASE_CLASS = { before: "removed", after: "added", both: "same" } as const;

const ComponentCard = memo(function ComponentCard({ data }: NodeProps<Node<NodeData, "component">>) {
  const choose = useContext(Choose);
  const { node, status, emphasis } = data;
  // "other" tells the reader nothing, so it is left out.
  const meta = [node.kind !== "other" && node.kind, node.parent && `in ${node.parent}`].filter(Boolean).join(" ");
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} className="fnode__handle" />
      <button
        type="button"
        // React Flow turns pointer events off on nodes that cannot be selected or dragged, so the
        // card takes them itself, and `nopan` keeps a click from starting a pan.
        className={`fnode fnode--${node.described ? node.status : "unknown"} is-${emphasis} nodrag nopan`}
        aria-pressed={emphasis === "selected"}
        title={node.name}
        aria-label={`${node.name}: show details`}
        onClick={(event) => {
          event.stopPropagation();
          choose(emphasis === "selected" ? null : { kind: "node", id: node.id });
        }}
      >
        <span className="fnode__name">{node.name}</span>
        <span className="fnode__meta">
          {meta && <span className="fnode__kind">{meta}</span>}
          {status && <span className="fnode__status">{status}</span>}
        </span>
      </button>
      <Handle type="source" position={Position.Bottom} isConnectable={false} className="fnode__handle" />
    </>
  );
});

function StepArrow({ id, data }: EdgeProps<Edge<EdgeData, "step">>) {
  const choose = useContext(Choose);
  if (!data) return null;
  const { edge, number, emphasis } = data;
  const { step, points, marker } = edge;
  const tone = step.kind === "failure" ? "failure" : PHASE_CLASS[step.phase];
  const className = `fedge fedge--${tone}${step.phase === "before" ? " fedge--before" : ""} is-${emphasis}`;
  return (
    <>
      <BaseEdge id={id} path={edgePath(points)} className={className} interactionWidth={16} />
      <path d={arrowHead(points)} className={`fedge__head fedge__head--${tone} is-${emphasis}`} />
      <EdgeLabelRenderer>
        <button
          type="button"
          className={`fmark fmark--${tone} is-${emphasis} nodrag nopan`}
          style={{ "--mx": `${marker.x}px`, "--my": `${marker.y}px` } as React.CSSProperties}
          aria-pressed={emphasis === "selected"}
          aria-label={`Step ${number}: ${step.action}`}
          title={step.action}
          onClick={(event) => {
            event.stopPropagation();
            choose(emphasis === "selected" ? null : { kind: "step", index: edge.index });
          }}
        >
          {number}
        </button>
      </EdgeLabelRenderer>
    </>
  );
}

const nodeTypes = { component: ComponentCard };
const edgeTypes = { step: StepArrow };

/** How a shown component reads given the selection: chosen, connected (normal) or receded. */
function nodeEmphasis(node: FlowNode, layout: FlowLayout, filter: FlowFilter, selection: FlowSelection): Emphasis {
  if (!selection) return "normal";
  const shown = layout.edges.filter((edge) => stepShown(edge.step, filter));
  if (selection.kind === "node") {
    if (selection.id === node.id) return "selected";
    const linked = shown.some(
      (edge) =>
        (edge.step.source === selection.id && edge.step.target === node.id) ||
        (edge.step.target === selection.id && edge.step.source === node.id),
    );
    return linked ? "normal" : "dim";
  }
  const step = layout.edges[selection.index]?.step;
  return step && (step.source === node.id || step.target === node.id) ? "normal" : "dim";
}

function edgeEmphasis(edge: FlowEdge, selection: FlowSelection): Emphasis {
  if (!selection) return "normal";
  if (selection.kind === "step") return selection.index === edge.index ? "selected" : "dim";
  return edge.step.source === selection.id || edge.step.target === selection.id ? "normal" : "dim";
}

const FIT_PADDING = 16;
/** Below this zoom card names get hard to read, so a large flow opens at it, from its entry point. */
const READABLE_ZOOM = 0.7;
/** A small flow is enlarged up to this, so it uses the canvas instead of floating in it. */
const MAX_FIT_ZOOM = 1.3;

export default function FlowDiagram({
  layout,
  filter,
  numbers,
  selection,
  onSelect,
  height,
  label,
  onPartial,
}: {
  layout: FlowLayout;
  filter: FlowFilter;
  /** Step numbers as shown (see `stepNumbers`). */
  numbers: Map<number, number>;
  selection: FlowSelection;
  onSelect: (selection: FlowSelection) => void;
  /** The canvas height: the same as the details panel beside it, whatever either shows. */
  height: number;
  label: string;
  /** Told whether part of the flow is out of view, so the page can say so. */
  onPartial?: (partial: boolean) => void;
}) {
  const visible = useMemo(() => visibleNodeIds(layout.edges.map((edge) => edge.step), filter), [layout, filter]);
  const nodes = useMemo<Node<NodeData, "component">[]>(
    () =>
      layout.nodes.filter((node) => visible.has(node.id)).map((node) => ({
        id: node.id,
        type: "component",
        position: { x: node.x, y: node.y },
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        // Known handle places let edges render before the browser measures the cards.
        handles: [
          { type: "target", position: Position.Top, x: NODE_WIDTH / 2, y: 0, width: 1, height: 1, id: null },
          { type: "source", position: Position.Bottom, x: NODE_WIDTH / 2, y: NODE_HEIGHT, width: 1, height: 1, id: null },
        ],
        data: {
          node,
          status: node.described ? sideStatus(node.status, filter) : "Not described",
          emphasis: nodeEmphasis(node, layout, filter, selection),
        },
        ariaLabel: node.name,
        draggable: false,
        connectable: false,
        selectable: false,
        focusable: false,
      })),
    [layout, filter, selection, visible],
  );
  const edges = useMemo<Edge<EdgeData, "step">[]>(
    () =>
      layout.edges
        .filter((edge) => numbers.has(edge.index))
        .map((edge): Edge<EdgeData, "step"> => {
          const emphasis = edgeEmphasis(edge, selection);
          return {
            id: `step-${edge.index}`,
            type: "step",
            source: edge.step.source,
            target: edge.step.target,
            data: { edge, number: numbers.get(edge.index)!, emphasis },
            // No zIndex: React Flow would lift such edges above the marker layer, and the lines
            // would then show through the numbers. Order alone puts the chosen step on top.
            selectable: false,
            focusable: false,
          };
        })
        .sort((a, b) => Number(a.data?.emphasis === "selected") - Number(b.data?.emphasis === "selected")),
    [layout, selection, numbers],
  );

  // Fit the whole layout, markers and loops included (React Flow's own fit only sees the cards),
  // and again whenever the canvas changes size (window or panel dragged). The canvas itself is
  // always the full height it is given, so the diagram can use all of it.
  const frame = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<Node<NodeData, "component">, Edge<EdgeData, "step">> | null>(null);
  const whole = useRef(false);
  const [partial, setPartial] = useState(false);
  /**
   * Show the whole flow when it fits at a readable size. A larger one opens at a readable zoom
   * from its entry point (the first component), and the fit button shows all of it.
   */
  const fit = useCallback(
    (all = whole.current) => {
      const box = frame.current?.getBoundingClientRect();
      if (!box || !flow.current || box.width === 0 || layout.width === 0) return;
      whole.current = all;
      const fits = Math.min(
        MAX_FIT_ZOOM,
        (box.width - 2 * FIT_PADDING) / layout.width,
        (box.height - 2 * FIT_PADDING) / layout.height,
      );
      if (all || fits >= READABLE_ZOOM) {
        const zoom = Math.max(0.2, fits);
        flow.current.setViewport({
          x: (box.width - layout.width * zoom) / 2,
          y: Math.max(FIT_PADDING, (box.height - layout.height * zoom) / 2),
          zoom,
        });
        setPartial(false);
        return;
      }
      const zoom = READABLE_ZOOM;
      const entry = layout.nodes[0];
      const centreX = entry ? entry.x + NODE_WIDTH / 2 : layout.width / 2;
      const wide = layout.width * zoom > box.width - 2 * FIT_PADDING;
      flow.current.setViewport({
        x: wide
          ? Math.min(FIT_PADDING, Math.max(box.width - FIT_PADDING - layout.width * zoom, box.width / 2 - centreX * zoom))
          : (box.width - layout.width * zoom) / 2,
        y: FIT_PADDING,
        zoom,
      });
      setPartial(true);
    },
    [layout],
  );
  useEffect(() => onPartial?.(partial), [partial, onPartial]);
  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => fit());
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit]);

  return (
    <Choose.Provider value={onSelect}>
      <div className="flowmap" style={{ height }} role="group" aria-label={label} ref={frame}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onInit={(instance) => {
            flow.current = instance;
            fit(false);
          }}
          onMoveStart={(event) => {
            // The reader moved the view themselves (not a fit), so the hint has done its job.
            if (event) setPartial(false);
          }}
          minZoom={0.2}
          maxZoom={1.6}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          panOnScroll={false}
          preventScrolling={false}
          onPaneClick={() => onSelect(null)}
          onEdgeClick={(_, edge) => {
            const chosen = edge.data && edge.data.emphasis === "selected";
            onSelect(chosen || !edge.data ? null : { kind: "step", index: edge.data.edge.index });
          }}
          proOptions={{ hideAttribution: true }}
        >
          <Controls showInteractive={false} showFitView={false} position="bottom-right">
            <ControlButton onClick={() => fit(true)} title="Fit the whole flow" aria-label="Fit the whole flow">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" style={{ fill: "none" }} stroke="currentColor" strokeWidth="1.6" />
              </svg>
            </ControlButton>
          </Controls>

        </ReactFlow>
      </div>
    </Choose.Provider>
  );
}
