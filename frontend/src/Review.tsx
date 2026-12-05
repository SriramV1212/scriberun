/**
 * Review: the run organised around the application operations whose behavior changed, not around
 * files. The operations are listed in the sidebar. Each one reads top to bottom: what changed,
 * why, the before and after steps, and the flow between components as an interactive diagram with
 * a resizable details panel beside it, then its system impact and the files that implement it.
 *
 * Everything here is the agent's description of the source code, not a recorded trace. Selections
 * live in the URL (`op`, `node`, `step`), so any of them can be linked to and reloaded.
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { StepsComparison } from "./Comparison";
import { RichText } from "./FileExplain";
import type { FlowSelection } from "./FlowDiagram";
import {
  effectiveFilter,
  KIND_TAGS,
  layoutFlow,
  sideOptions,
  stepNumbers,
  visibleNodeIds,
  visibleSelection,
  type FlowFilter,
  type FlowLayout,
} from "./flow";
import { CHANGE_LABELS, IMPACT_LABELS, NODE_STATUS_LABELS } from "./format";
import { useHotkeys, useMediaQuery } from "./hooks";
import {
  impactsOf,
  isDetailed,
  logicChangesForNode,
  nodeStatus,
  operationNodeIds,
  pathsForOperation,
  type ReportIndex,
  type ReviewOperation,
} from "./report";
import { navigate, runHref, useLinkHandler, type Route } from "./route";
import { Disclosure, Kbd, LineCounts, Notice, PathText } from "./ui";
import type { ChangedFile, Interaction, ReportNode, RunDetail } from "./types";

// React Flow is only needed here, so it loads with the first diagram rather than with the app.
const FlowDiagram = lazy(() => import("./FlowDiagram"));

/** Only what differs gets a word: an unchanged step is the norm and is left unmarked. */
const PHASE_TAGS = { before: "Only before", after: "New", both: null } as const;

const PANEL_KEY = "scriberun.flowPanelWidth.v2";
const PANEL_DEFAULT = 460;
const PANEL_MIN = 320;
const PANEL_MAX = 680;

function storedPanelWidth(): number {
  try {
    const value = Number(window.localStorage.getItem(PANEL_KEY));
    return value >= PANEL_MIN && value <= PANEL_MAX ? value : PANEL_DEFAULT;
  } catch {
    return PANEL_DEFAULT;
  }
}

function storePanelWidth(width: number) {
  try {
    window.localStorage.setItem(PANEL_KEY, String(Math.round(width)));
  } catch {
    // Private windows may refuse; the width still applies for this visit.
  }
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** A node's name, or its id when the report does not describe it. */
const nameOf = (index: ReportIndex, id: string) => index.nodeById.get(id)?.name ?? id;

function Part({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="op__part" aria-label={title}>
      <div className="op__part-head">
        <h3 className="op__part-title">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

const ArrowIcon = () => (
  <svg className="icon icon--arrow" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
    <path d="M3 8h9.5M9 4.5 12.5 8 9 11.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

// -------------------------------------------------------------------------------------------------
// Details panel
// -------------------------------------------------------------------------------------------------

function StepTags({ step, twoSides }: { step: Interaction; twoSides: boolean }) {
  const phase = twoSides ? PHASE_TAGS[step.phase] : null;
  const kind = step.kind ? KIND_TAGS[step.kind] : undefined;
  if (!phase && !kind) return null;
  return (
    <span className="ftags">
      {phase && <span className={`ftag ftag--${step.phase}`}>{phase}</span>}
      {kind && <span className={`ftag ftag--kind${step.kind === "failure" ? " ftag--failure" : ""}`}>{kind}</span>}
    </span>
  );
}

/** A component's kind, unless it says nothing ("other"). */
const kindWord = (kind: string | null | undefined) => (kind && kind !== "other" ? kind : null);

/** A button that selects a component in the diagram, or plain text when it is not drawn. */
function NodeLink({
  id,
  index,
  drawn,
  onSelect,
}: {
  id: string;
  index: ReportIndex;
  drawn: Set<string>;
  onSelect: (selection: FlowSelection) => void;
}) {
  if (!drawn.has(id)) return <span className="fdetail__name">{nameOf(index, id)}</span>;
  return (
    <button type="button" className="link-button fdetail__name" onClick={() => onSelect({ kind: "node", id })}>
      {nameOf(index, id)}
    </button>
  );
}

function FileLink({ runId, path, observed }: { runId: string; path: string; observed: Map<string, ChangedFile> | null }) {
  const onLink = useLinkHandler();
  const file = observed?.get(path);
  return (
    <li className="fdetail__file">
      <a href={runHref(runId, "files", { file: path })} onClick={onLink}>
        <PathText path={path} />
      </a>
      {observed && (
        <span className="fdetail__file-state">
          {file ? (
            <>
              {CHANGE_LABELS[file.change_type]}
              {file.content === "text" && (
                <>
                  {" "}
                  <LineCounts additions={file.additions} deletions={file.deletions} />
                </>
              )}
            </>
          ) : (
            "Not changed in this run"
          )}
        </span>
      )}
    </li>
  );
}

function NodeDetails({
  id,
  op,
  numbers,
  drawn,
  runId,
  index,
  observed,
  onSelect,
}: {
  id: string;
  op: ReviewOperation;
  numbers: Map<number, number>;
  drawn: Set<string>;
  runId: string;
  index: ReportIndex;
  observed: Map<string, ChangedFile> | null;
  onSelect: (selection: FlowSelection) => void;
}) {
  const onLink = useLinkHandler();
  const node: ReportNode | undefined = index.nodeById.get(id);
  const steps = op.flow
    .map((step, i) => ({ step, i }))
    .filter(({ step, i }) => numbers.has(i) && (step.source === id || step.target === id));
  if (!node) {
    return (
      <div className="fdetail">
        <h3 className="fdetail__title">{id}</h3>
        <p className="fdetail__note">The report names this component in the flow but does not describe it.</p>
      </div>
    );
  }
  const status = nodeStatus(node);
  const parent = node.parent_id ? index.nodeById.get(node.parent_id) : undefined;
  const logic = logicChangesForNode(node, index);
  const paths = [...new Set(node.source_refs.map((ref) => ref.path))];
  const symbols = [...new Set(node.source_refs.map((ref) => ref.symbol).filter((s): s is string => Boolean(s)))];
  return (
    <div className="fdetail">
      <h3 className="fdetail__title">{node.name}</h3>
      <p className="fdetail__meta">
        {kindWord(node.kind) && <span>{kindWord(node.kind)}</span>}
        {parent && (
          <span>
            in <NodeLink id={parent.id} index={index} drawn={drawn} onSelect={onSelect} />
          </span>
        )}
        <span className={`fdetail__status fdetail__status--${status}`}>{NODE_STATUS_LABELS[status]}</span>
      </p>
      <section className="fdetail__part" aria-label="Responsibility">
        <h4>Responsibility</h4>
        <p>
          <RichText text={node.responsibility} />
        </p>
      </section>
      {status !== "unchanged" && (
        <section className="fdetail__part" aria-label="What changed">
          <h4>What changed</h4>
          <p>
            <RichText text={node.behavior_change} />
          </p>
        </section>
      )}
      {logic.length > 0 && (
        <section className="fdetail__part" aria-label="Logic changes">
          <h4>Logic changes</h4>
          <ul className="fdetail__logic">
            {logic.map(({ path, change, n }, i) => (
              <li key={i}>
                <p className="fdetail__logic-title">{change.title}</p>
                <p>
                  <RichText text={change.after} />
                </p>
                {change.why && (
                  <p className="fdetail__why">
                    <RichText text={change.why} />
                  </p>
                )}
                <a className="fdetail__open" href={runHref(runId, "files", { file: path, logic: String(n + 1) })} onClick={onLink}>
                  Explanation and diff
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(symbols.length > 0 || paths.length > 0) && (
        <section className="fdetail__part" aria-label="Where in the code">
          <h4>Where in the code</h4>
          {symbols.length > 0 && (
            <p className="fdetail__symbols">
              {symbols.map((symbol) => (
                <code key={symbol}>{symbol}</code>
              ))}
            </p>
          )}
          {paths.length > 0 && (
            <ul className="fdetail__files">
              {paths.map((path) => (
                <FileLink key={path} runId={runId} path={path} observed={observed} />
              ))}
            </ul>
          )}
        </section>
      )}
      {node.relations.length > 0 && (
        <section className="fdetail__part" aria-label="Depends on">
          <h4>Depends on</h4>
          <ul className="fdetail__relations">
            {node.relations.map((relation, i) => (
              <li key={i}>
                <span className="fdetail__verb">{relation.label}</span>{" "}
                <NodeLink id={relation.target} index={index} drawn={drawn} onSelect={onSelect} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {steps.length > 0 && (
        <section className="fdetail__part" aria-label="Steps it takes part in">
          <h4>Steps it takes part in</h4>
          <ol className="fsteps fsteps--compact">
            {steps.map(({ step, i }) => (
              <li key={i}>
                <button type="button" className="fsteps__item" onClick={() => onSelect({ kind: "step", index: i })}>
                  <span className="fsteps__no">{numbers.get(i)}</span>
                  <span className="fsteps__text">{step.action}</span>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function StepDetails({
  i,
  op,
  numbers,
  twoSides,
  drawn,
  index,
  onSelect,
}: {
  i: number;
  op: ReviewOperation;
  numbers: Map<number, number>;
  twoSides: boolean;
  drawn: Set<string>;
  index: ReportIndex;
  onSelect: (selection: FlowSelection) => void;
}) {
  const step = op.flow[i];
  // Its number is in the pager above, so the details start with what happens.
  return (
    <div className="fdetail" aria-label={`Step ${numbers.get(i) ?? i + 1}`}>
      <p className="fdetail__route">
        <NodeLink id={step.source} index={index} drawn={drawn} onSelect={onSelect} />
        <ArrowIcon />
        <span className="sr-only">to</span>
        <NodeLink id={step.target} index={index} drawn={drawn} onSelect={onSelect} />
      </p>
      <p className="fdetail__action">
        <RichText text={step.action} />
      </p>
      <StepTags step={step} twoSides={twoSides} />
      {step.condition && (
        <section className="fdetail__part" aria-label="When">
          <h4>When</h4>
          <p>
            <RichText text={step.condition} />
          </p>
        </section>
      )}
      {step.data && (
        <section className="fdetail__part" aria-label="Data passed">
          <h4>Data passed</h4>
          <p>
            <RichText text={step.data} />
          </p>
        </section>
      )}
    </div>
  );
}

/** With nothing chosen: every step in order, so the flow can be read (and chosen) as a list. */
function StepIndex({
  op,
  numbers,
  twoSides,
  index,
  current,
  onSelect,
}: {
  op: ReviewOperation;
  numbers: Map<number, number>;
  twoSides: boolean;
  index: ReportIndex;
  /** The step chosen, if any, marked in the list. */
  current: number | null;
  onSelect: (selection: FlowSelection) => void;
}) {
  return (
    <div className="fdetail">
      <ol className="fsteps" aria-label="Steps in order">
        {op.flow.map((step, i) =>
          numbers.has(i) ? (
            <li key={i}>
              <button
                type="button"
                className="fsteps__item"
                aria-current={i === current ? "step" : undefined}
                onClick={() => onSelect({ kind: "step", index: i })}
              >
                <span className="fsteps__no">{numbers.get(i)}</span>
                <span className="fsteps__body">
                  <span className="fsteps__route">
                    {nameOf(index, step.source)}
                    {step.target !== step.source && (
                      <>
                        <ArrowIcon />
                        <span className="sr-only"> to </span>
                        {nameOf(index, step.target)}
                      </>
                    )}
                  </span>
                  <span className="fsteps__text">{step.action}</span>
                  <StepTags step={step} twoSides={twoSides} />
                </span>
              </button>
            </li>
          ) : null,
        )}
      </ol>
    </div>
  );
}

// -------------------------------------------------------------------------------------------------
// The flow: diagram and details side by side
// -------------------------------------------------------------------------------------------------

/** The details panel's width, dragged or set with the arrow keys, and remembered on this device. */
function usePanelWidth() {
  const [width, setWidthState] = useState(storedPanelWidth);
  const setWidth = useCallback((next: number) => {
    const value = clamp(next, PANEL_MIN, PANEL_MAX);
    setWidthState(value);
    storePanelWidth(value);
  }, []);
  return [width, setWidth] as const;
}

function Splitter({ width, onWidth }: { width: number; onWidth: (width: number) => void }) {
  const start = useRef<{ x: number; width: number } | null>(null);
  return (
    <div
      className="flowsec__splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the details panel"
      aria-valuemin={PANEL_MIN}
      aria-valuemax={PANEL_MAX}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      onPointerDown={(event) => {
        start.current = { x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (start.current) onWidth(start.current.width + start.current.x - event.clientX);
      }}
      onPointerUp={() => {
        start.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") onWidth(width + 24);
        else if (event.key === "ArrowRight") onWidth(width - 24);
        else return;
        event.preventDefault();
      }}
    />
  );
}

/** What the flow note says when there are not two sides to switch between. */
function oneSideNote(op: ReviewOperation): string {
  if (op.status === "added") return "A new operation: every step is new.";
  if (op.flow.every((step) => step.phase === "after")) {
    return "Every step is marked new; how this worked before was not reported.";
  }
  if (op.flow.every((step) => step.phase === "before")) return "Every step existed only before this change.";
  return "No step differs between before and after.";
}

type PanelTab = "steps" | "details";

/**
 * The bar under the panel's tabs. It never moves: whatever the panel shows below it, Previous and
 * Next stay in the same place, so the reader can walk the whole flow without moving the pointer.
 */
function Pager({
  numbers,
  current,
  onSelect,
}: {
  numbers: Map<number, number>;
  current: FlowSelection;
  onSelect: (selection: FlowSelection) => void;
}) {
  const shown = [...numbers.keys()];
  const at = current?.kind === "step" ? shown.indexOf(current.index) : -1;
  const previous = at > 0 ? shown[at - 1] : null;
  // With no step chosen, Next starts at the first one.
  const next = at < shown.length - 1 ? shown[at + 1] : null;
  return (
    <div className="fpager" role="group" aria-label="Walk through the steps">
      <button
        type="button"
        className="fpager__button"
        disabled={previous === null}
        onClick={() => previous !== null && onSelect({ kind: "step", index: previous })}
      >
        <ChevronIcon direction="left" />
        Previous
      </button>
      <span className="fpager__where" aria-live="polite">
        {at >= 0 ? `Step ${at + 1} of ${shown.length}` : shown.length === 1 ? "1 step" : `${shown.length} steps`}
      </span>
      <button
        type="button"
        className="fpager__button"
        disabled={next === null}
        onClick={() => next !== null && onSelect({ kind: "step", index: next })}
      >
        Next
        <ChevronIcon direction="right" />
      </button>
    </div>
  );
}

function ChevronIcon({ direction }: { direction: "left" | "right" }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path
        d={direction === "left" ? "M10 3.5 5.5 8l4.5 4.5" : "M6 3.5 10.5 8 6 12.5"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function FlowSection({
  op,
  runId,
  index,
  observed,
  side,
  selection,
  onChange,
}: {
  op: ReviewOperation;
  runId: string;
  index: ReportIndex;
  observed: Map<string, ChangedFile> | null;
  side: FlowFilter;
  selection: FlowSelection;
  onChange: (side: FlowFilter, selection: FlowSelection) => void;
}) {
  const options = useMemo(() => sideOptions(op.flow), [op.flow]);
  const twoSides = options.length > 0;
  const filter = effectiveFilter(op.flow, side);
  const layout: FlowLayout = useMemo(() => layoutFlow(op.flow, index), [op.flow, index]);
  const numbers = useMemo(() => stepNumbers(op.flow, filter), [op.flow, filter]);
  const allDrawn = useMemo(() => new Set(layout.nodes.map((node) => node.id)), [layout]);
  // Only what this side shows can be chosen, or linked to from the details.
  const drawn = useMemo(() => visibleNodeIds(op.flow, filter), [op.flow, filter]);
  const [width, setWidth] = usePanelWidth();
  // One fixed height for the diagram and the panel together, set once from the window: choosing
  // something, or switching tabs, never resizes either. The panel scrolls inside it.
  const [height] = useState(() => clamp((typeof window === "undefined" ? 900 : window.innerHeight) - 260, 480, 640));

  // A selection the current side hides is not shown as chosen, and leaves the URL.
  const visible = visibleSelection(selection, op.flow, filter, allDrawn);
  // An id that is neither drawn nor described in the report cannot be shown at all.
  const chosen = visible?.kind === "node" && !allDrawn.has(visible.id) && !index.nodeById.has(visible.id) ? null : visible;
  useEffect(() => {
    if (selection && !chosen) onChange(filter, null);
  }, [selection, chosen, filter, onChange]);
  const onSelect = useCallback((next: FlowSelection) => onChange(filter, next), [filter, onChange]);
  const [partial, setPartial] = useState(false);
  const shownSteps = op.flow.filter((_, i) => numbers.has(i));
  const showSide = (next: FlowFilter) => onChange(next, visibleSelection(chosen, op.flow, next, allDrawn));

  // Choosing something opens its details; clearing the choice goes back to the list.
  const chosenKey = chosen ? (chosen.kind === "node" ? `node:${chosen.id}` : `step:${chosen.index}`) : null;
  const [tab, setTab] = useState<PanelTab>(chosen ? "details" : "steps");
  useEffect(() => setTab(chosenKey ? "details" : "steps"), [chosenKey]);

  // The arrow keys walk the steps too, unless something else on the page used them.
  const shown = [...numbers.keys()];
  const at = chosen?.kind === "step" ? shown.indexOf(chosen.index) : -1;
  useHotkeys({
    ArrowRight: (event) => {
      if (event.defaultPrevented || at >= shown.length - 1) return;
      event.preventDefault();
      onSelect({ kind: "step", index: shown[at + 1] });
    },
    ArrowLeft: (event) => {
      if (event.defaultPrevented || at <= 0) return;
      event.preventDefault();
      onSelect({ kind: "step", index: shown[at - 1] });
    },
  });

  // Legend: only what the diagram on screen actually contains, and only where there is a contrast.
  const has = (phase: "before" | "after" | "both") => shownSteps.some((step) => step.phase === phase);
  const marked = twoSides && (has("before") || has("after"));

  return (
    <Part
      title="Flow"
      action={
        twoSides ? (
          <div className="segmented segmented--inline" role="group" aria-label="Show steps">
            {options.map((option) => (
              <button key={option.filter} type="button" aria-pressed={filter === option.filter} onClick={() => showSide(option.filter)}>
                {option.label}
              </button>
            ))}
          </div>
        ) : (
          <span className="op__part-note">{oneSideNote(op)}</span>
        )
      }
    >
      <div className="flowsec" style={{ "--panel-w": `${width}px`, "--flow-h": `${height}px` } as React.CSSProperties}>
        <div className="flowsec__canvas">
          <Suspense fallback={<div className="flowmap flowmap--loading" style={{ height }} />}>
            <FlowDiagram
              layout={layout}
              filter={filter}
              numbers={numbers}
              selection={chosen}
              onSelect={onSelect}
              height={height}
              label={`Flow of ${op.title}`}
              onPartial={setPartial}
            />
          </Suspense>
        </div>
        <Splitter width={width} onWidth={setWidth} />
        <aside className="flowsec__panel fpanel" aria-label="Flow details">
          <div className="fpanel__tabs" role="tablist" aria-label="Flow details">
            {(["steps", "details"] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`fpanel-tab-${id}`}
                aria-selected={tab === id}
                aria-controls="fpanel-body"
                className="fpanel__tab"
                onClick={() => setTab(id)}
              >
                {id === "steps" ? "Steps" : "Details"}
              </button>
            ))}
          </div>
          <Pager numbers={numbers} current={chosen} onSelect={onSelect} />
          <div className="fpanel__body" id="fpanel-body" role="tabpanel" aria-labelledby={`fpanel-tab-${tab}`}>
            {tab === "steps" ? (
              <>
                <p className="fpanel__hint">
                  Click a numbered step or a component in the diagram, or a step below, to see its details. Walk
                  through the steps with Previous and Next or the <Kbd>←</Kbd> <Kbd>→</Kbd> keys. Drag the diagram to
                  move it, and zoom with <Kbd>+</Kbd> and <Kbd>−</Kbd>.
                </p>
                <StepIndex
                  op={op}
                  numbers={numbers}
                  twoSides={twoSides}
                  index={index}
                  current={chosen?.kind === "step" ? chosen.index : null}
                  onSelect={onSelect}
                />
              </>
            ) : chosen?.kind === "node" ? (
              <NodeDetails
                key={chosen.id}
                id={chosen.id}
                op={op}
                numbers={numbers}
                drawn={drawn}
                runId={runId}
                index={index}
                observed={observed}
                onSelect={onSelect}
              />
            ) : chosen?.kind === "step" ? (
              <StepDetails key={chosen.index} i={chosen.index} op={op} numbers={numbers} twoSides={twoSides} drawn={drawn} index={index} onSelect={onSelect} />
            ) : (
              <p className="fpanel__hint">
                Nothing chosen yet. Click a numbered step or a component in the diagram, or press Next to start
                with the first step.
              </p>
            )}
          </div>
        </aside>
      </div>
      <div className="flowsec__legend" aria-label="Legend">
        {marked && has("after") && <span className="legend legend--added">New</span>}
        {marked && has("before") && <span className="legend legend--removed">Only before</span>}
        {marked && has("both") && <span className="legend legend--same">Unchanged</span>}
        {shownSteps.some((step) => step.kind === "failure") && <span className="legend legend--failure">Failure path</span>}
        {partial && <span className="flowsec__partial">Part of the flow is out of view: drag to move, or fit it all.</span>}
        <span className="flowsec__source">Drawn from the agent's reading of the source code, not a recorded trace.</span>
      </div>
    </Part>
  );
}

// -------------------------------------------------------------------------------------------------
// One operation
// -------------------------------------------------------------------------------------------------

/**
 * For an operation without a flow: the components it names, each with its role and status. Their
 * files are listed once, under Files.
 */
function Components({ op, index }: { op: ReviewOperation; index: ReportIndex }) {
  const ids = operationNodeIds(op);
  if (ids.length === 0) return null;
  return (
    <Part title="Components">
      <ul className="op-nodes">
        {ids.map((id) => {
          const node = index.nodeById.get(id);
          if (!node) return null;
          const status = nodeStatus(node);
          return (
            <li key={id} className="op-nodes__item">
              <p className="op-nodes__head">
                <span className="op-nodes__name">{node.name}</span>
                {kindWord(node.kind) && <span className="op-nodes__kind">{kindWord(node.kind)}</span>}
                <span className={`fdetail__status fdetail__status--${status}`}>{NODE_STATUS_LABELS[status]}</span>
              </p>
              <p className="op-nodes__text">
                <RichText text={status === "unchanged" ? node.responsibility : node.behavior_change} />
              </p>
            </li>
          );
        })}
      </ul>
    </Part>
  );
}

const STATUS_TAGS = { added: "New operation", removed: "Removed operation", changed: null } as const;

/**
 * What an empty side of the step lists means. Only the report can say an operation is new; an
 * empty "before" otherwise means it was not reported, and is never filled in.
 */
function emptySides(op: ReviewOperation): { before: string; after: string } {
  return {
    before: op.status === "added" ? "New in this run: there was no earlier behavior." : "Not reported: how this worked before is unknown.",
    after: op.status === "removed" ? "Removed in this run." : "Not reported.",
  };
}

function OperationPage({
  run,
  op,
  index,
  observed,
  side,
  selection,
  onChange,
}: {
  run: RunDetail;
  op: ReviewOperation;
  index: ReportIndex;
  observed: Map<string, ChangedFile> | null;
  side: FlowFilter;
  selection: FlowSelection;
  onChange: (side: FlowFilter, selection: FlowSelection) => void;
}) {
  const impacts = impactsOf(run.report).filter((impact) => impact.operation_ids.includes(op.id));
  const paths = pathsForOperation(index, op);
  const hasSteps = op.before.length > 0 || op.after.length > 0;
  const hasFlow = op.flow.length > 0;
  const tag = op.status ? STATUS_TAGS[op.status] : null;
  const steps = <StepsComparison before={op.before} after={op.after} ordered={op.ordered} empty={emptySides(op)} />;
  return (
    <article className="op" aria-labelledby="op-title">
      <header className="op__head">
        <h2 id="op-title" className="op__title">
          {op.title}
          {tag && <span className={`op__tag op__tag--${op.status}`}>{tag}</span>}
        </h2>
        {op.trigger && (
          <p className="op__trigger">
            <span className="op__label">Trigger</span> <RichText text={op.trigger} />
          </p>
        )}
        <div className="op__lead">
          <section aria-label="What changed">
            <p className="op__summary">
              <RichText text={op.summary} />
            </p>
          </section>
          {op.why && (
            <section aria-label="Why" className="op__why">
              <span className="op__label">Why</span> <RichText text={op.why} />
            </section>
          )}
        </div>
      </header>
      {hasFlow ? (
        <>
          <FlowSection op={op} runId={run.run_id} index={index} observed={observed} side={side} selection={selection} onChange={onChange} />
          {hasSteps && (
            <div className="op__more">
              <Disclosure summary="Before and after, as steps">{steps}</Disclosure>
            </div>
          )}
        </>
      ) : (
        <>
          {hasSteps && <Part title="Before and after">{steps}</Part>}
          <Components op={op} index={index} />
        </>
      )}
      {!isDetailed(op) && (
        <p className="op__note">The agent listed this operation briefly, without before and after steps or a flow.</p>
      )}
      {impacts.length > 0 && (
        <Part title="System impact">
          <ul className="impacts impacts--compact">
            {impacts.map((impact, i) => (
              <li key={i} className="impact">
                <span className="impact__category">{IMPACT_LABELS[impact.category]}</span>
                <span className="impact__summary">
                  <RichText text={impact.summary} />
                  {impact.high && <span className="impact__high">High</span>}
                </span>
              </li>
            ))}
          </ul>
        </Part>
      )}
      {op.uncertainties.length > 0 && (
        <div className="callout callout--uncertain">
          <p className="callout__label">Uncertain</p>
          <ul>
            {op.uncertainties.map((text, i) => (
              <li key={i}>
                <RichText text={text} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {paths.length > 0 && (
        <Part title="Files">
          <ul className="fdetail__files op__files">
            {paths.map((path) => (
              <FileLink key={path} runId={run.run_id} path={path} observed={observed} />
            ))}
          </ul>
        </Part>
      )}
    </article>
  );
}

// -------------------------------------------------------------------------------------------------
// The view
// -------------------------------------------------------------------------------------------------

function OperationList({ runId, operations, current }: { runId: string; operations: ReviewOperation[]; current: string }) {
  const onLink = useLinkHandler();
  return (
    <nav className="ops" aria-label="Operations">
      <p className="ops__head">
        Operations <span className="sidenav__count">{operations.length}</span>
      </p>
      <ul className="ops__list">
        {operations.map((op) => (
          <li key={op.id}>
            <a
              className={`ops__item${isDetailed(op) ? "" : " ops__item--brief"}`}
              href={runHref(runId, "review", { op: op.id })}
              aria-current={op.id === current ? "true" : undefined}
              onClick={onLink}
            >
              {op.title}
            </a>
          </li>
        ))}
      </ul>
      {operations.length > 1 && (
        <p className="ops__keys">
          <Kbd>j</Kbd> <Kbd>k</Kbd> next and previous
        </p>
      )}
    </nav>
  );
}

function parseSelection(route: Route, op: ReviewOperation): FlowSelection {
  if (route.params.node) return { kind: "node", id: route.params.node };
  const step = Number(route.params.step);
  if (Number.isInteger(step) && step >= 1 && step <= op.flow.length) return { kind: "step", index: step - 1 };
  return null;
}

export function Review({
  run,
  index,
  files,
  route,
  sidebar,
}: {
  run: RunDetail;
  index: ReportIndex;
  files: ChangedFile[] | null;
  route: Route;
  /** Where the operation list goes on wide screens: the app sidebar, under the run's views. */
  sidebar: HTMLElement | null;
}) {
  const operations = index.operations;
  const narrow = useMediaQuery("(max-width: 1080px)");
  // Older links name a behavior change (`change`); operations keep those ids.
  const requested = route.params.op ?? route.params.change;
  const op = operations.find((candidate) => candidate.id === requested) ?? operations[0];
  const observed = useMemo(() => (files ? new Map(files.map((file) => [file.path, file])) : null), [files]);
  const selection = op ? parseSelection(route, op) : null;
  const side: FlowFilter = route.params.side === "before" || route.params.side === "after" ? route.params.side : "all";

  /** The side shown and the selection live in the URL, so each view of a flow can be linked to. */
  const change = useCallback(
    (nextSide: FlowFilter, next: FlowSelection) => {
      if (!op) return;
      const params: Record<string, string | null> = { op: op.id, side: nextSide === "all" ? null : nextSide };
      if (next?.kind === "node") params.node = next.id;
      if (next?.kind === "step") params.step = String(next.index + 1);
      navigate(runHref(run.run_id, "review", params), { replace: true });
    },
    [op, run.run_id],
  );
  const select = (next: FlowSelection) => change(side, next);
  const go = (step: number) => {
    if (!op) return;
    const at = operations.indexOf(op);
    const next = operations[clamp(at + step, 0, operations.length - 1)];
    if (next !== op) navigate(runHref(run.run_id, "review", { op: next.id }), { replace: true });
  };
  useHotkeys({
    j: () => go(1),
    k: () => go(-1),
    Escape: () => selection && select(null),
  });
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    top.current?.scrollIntoView?.({ block: "start" });
  }, [op?.id]);

  if (!run.report) {
    return (
      <Notice tone="info">
        {run.state === "running"
          ? "The agent has not reported yet. Affected operations appear here when it calls record_run."
          : "No structured report was received for this run, so there are no operations to review. The observed changes are under Files."}
      </Notice>
    );
  }
  if (!op) {
    return (
      <Notice tone="info">
        The agent's report names no affected operations. Its explanation of each changed file is under Files.
      </Notice>
    );
  }

  const list = <OperationList runId={run.run_id} operations={operations} current={op.id} />;
  return (
    <div className="review-view" ref={top}>
      {sidebar && !narrow ? createPortal(list, sidebar) : operations.length > 1 && <div className="ops-inline">{list}</div>}
      <OperationPage
        key={op.id}
        run={run}
        op={op}
        index={index}
        observed={observed}
        side={side}
        selection={selection}
        onChange={change}
      />
    </div>
  );
}
