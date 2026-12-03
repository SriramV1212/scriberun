/**
 * A behavior change that spans files, as the agent described it: the calls between components
 * drawn as an interaction diagram when the report lists them, otherwise the before and after
 * steps side by side. What stayed the same is quietened so the difference is what the eye lands
 * on. This is the agent's description, not a recorded trace.
 */
import { useMemo, useState, type CSSProperties } from "react";
import {
  alignSteps,
  interactionsIn,
  participants,
  pathsOfNode,
  type PhaseFilter,
  type ReportIndex,
  type StepMark,
} from "./report";
import { runHref, useLinkHandler } from "./route";
import type { BehaviorChange, Interaction, RunDetail } from "./types";

// -------------------------------------------------------------------------------------------------
// Interaction diagram
// -------------------------------------------------------------------------------------------------

const PHASE_FILTERS: { id: PhaseFilter; label: string }[] = [
  { id: "all", label: "What changed" },
  { id: "before", label: "Before" },
  { id: "after", label: "After" },
];

const PHASE_STATE = { before: "removed", after: "added", both: "same" } as const;
const STATE_LABEL = { removed: "Only before", added: "New", same: "Unchanged", plain: "" } as const;

function InteractionDiagram({ run, change, index }: { run: RunDetail; change: BehaviorChange; index: ReportIndex }) {
  const onLink = useLinkHandler();
  const [filter, setFilter] = useState<PhaseFilter>("all");
  const [pointed, setPointed] = useState<string | null>(null);
  const lanes = useMemo(() => participants(change.interactions, index), [change, index]);
  const rows = interactionsIn(change.interactions, filter);
  const lane = (id: string) => lanes.findIndex((node) => node.id === id);
  const name = (id: string) => index.nodeById.get(id)?.name ?? id;
  const mixed = change.interactions.some((step) => step.phase !== "after");
  const style = { "--lanes": lanes.length } as CSSProperties;

  const row = (step: Interaction, i: number) => {
    const a = lane(step.source);
    const b = lane(step.target);
    const first = Math.min(a, b);
    const last = Math.max(a, b);
    const state = filter === "all" && mixed ? PHASE_STATE[step.phase] : "plain";
    const direction = a === b ? "self" : a < b ? "right" : "left";
    const dim = pointed !== null && step.source !== pointed && step.target !== pointed;
    return (
      <li key={i} className={`seq__row seq__row--${state}${dim ? " seq__row--dim" : ""}`}>
        {lanes.map((node, k) => (
          <span key={node.id} className="seq__lifeline" style={{ gridColumn: k + 1 }} aria-hidden="true" />
        ))}
        <span
          className={`seq__msg seq__msg--${direction}`}
          style={{ gridColumn: `${first + 1} / ${last + 2}`, "--span": last - first + 1 } as CSSProperties}
        >
          <span className="sr-only">
            {a === b ? `${name(step.source)}: ` : `${name(step.source)} to ${name(step.target)}: `}
          </span>
          <span className="seq__action">{step.action}</span>
          <span className="seq__line" aria-hidden="true" />
        </span>
        <span className="seq__phase" style={{ gridColumn: lanes.length + 1 }}>
          {STATE_LABEL[state]}
        </span>
      </li>
    );
  };

  return (
    <section className="seq" aria-label="Component interactions">
      <div className="seq__head">
        <h3 className="seq__title">Interactions</h3>
        {mixed ? (
          <div className="segmented segmented--inline" role="group" aria-label="Show interactions">
            {PHASE_FILTERS.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={filter === option.id}
                onClick={() => setFilter(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : (
          <span className="muted">All of these are new with this change.</span>
        )}
      </div>
      <div className="seq__scroll" tabIndex={0} role="group" aria-label="Interaction diagram">
        <div className="seq__grid" style={style}>
          <div className="seq__lanes">
            {lanes.map((node) => (
              <a
                key={node.id}
                className={`seq__lane${pointed === node.id ? " seq__lane--pointed" : ""}`}
                href={runHref(run.run_id, "changes", { file: pathsOfNode(node)[0] })}
                title={node.responsibility}
                onClick={onLink}
                onMouseEnter={() => setPointed(node.id)}
                onMouseLeave={() => setPointed(null)}
                onFocus={() => setPointed(node.id)}
                onBlur={() => setPointed(null)}
              >
                <span className="seq__lane-name">{node.name}</span>
                <span className="seq__lane-kind">{node.kind}</span>
              </a>
            ))}
          </div>
          {rows.length === 0 ? (
            <p className="muted seq__empty">No interaction was reported for this side.</p>
          ) : (
            <ol className="seq__rows" aria-label="Interactions in order">
              {rows.map(row)}
            </ol>
          )}
        </div>
      </div>
      <p className="seq__legend muted">
        Point at a component to see only the calls it takes part in. Click it to open its file.
      </p>
    </section>
  );
}

// -------------------------------------------------------------------------------------------------
// Before / after steps
// -------------------------------------------------------------------------------------------------

type Side = "before" | "after";

function StepList({
  side,
  steps,
  ordered,
  hideSame,
  active,
  onActive,
}: {
  side: Side;
  steps: StepMark[];
  ordered: boolean;
  hideSame: boolean;
  /** Index (on the "before" side) of the matched pair being pointed at. */
  active: number | null;
  onActive: (beforeIndex: number | null) => void;
}) {
  const List = ordered ? "ol" : "ul";
  const shown = steps.map((step, i) => ({ step, i })).filter(({ step }) => !(hideSame && step.pair !== null));
  return (
    <div className={`flow flow--${side}`}>
      <h3 className="flow__label">{side === "before" ? "Before" : "After"}</h3>
      {steps.length === 0 ? (
        <p className="muted">Unknown — not reported.</p>
      ) : shown.length === 0 ? (
        <p className="muted">Nothing differs on this side.</p>
      ) : (
        <List className={`flow__steps${ordered ? " flow__steps--ordered" : ""}`}>
          {shown.map(({ step, i }) => {
            const same = step.pair !== null;
            const pairKey = same ? (side === "before" ? i : step.pair) : null;
            const state = same ? "same" : side === "before" ? "removed" : "added";
            return (
              <li
                key={i}
                className={`step step--${state}${pairKey !== null && pairKey === active ? " step--active" : ""}`}
                tabIndex={same ? 0 : undefined}
                onMouseEnter={same ? () => onActive(pairKey) : undefined}
                onMouseLeave={same ? () => onActive(null) : undefined}
                onFocus={same ? () => onActive(pairKey) : undefined}
                onBlur={same ? () => onActive(null) : undefined}
              >
                {ordered && (
                  <span className="step__no" aria-hidden="true">
                    {i + 1}
                  </span>
                )}
                <span className="step__text">{step.text}</span>
                <span className="step__state">
                  {state === "same" ? "Unchanged" : state === "removed" ? "Only before" : "New"}
                </span>
              </li>
            );
          })}
        </List>
      )}
    </div>
  );
}

function Steps({ change }: { change: BehaviorChange }) {
  const ordered = change.representation === "flow";
  const marks = useMemo(() => alignSteps(change.before_steps, change.after_steps), [change]);
  const [hideSame, setHideSame] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const same = marks.before.filter((step) => step.pair !== null).length;
  const removed = marks.before.length - same;
  const added = marks.after.length - same;
  return (
    <section className="steps" aria-label="Before and after">
      <div className="steps__head">
        <p className="steps__tally" aria-label="Summary of the difference">
          {removed > 0 && <span className="tally tally--removed">{removed} only before</span>}
          {added > 0 && <span className="tally tally--added">{added} new</span>}
          {same > 0 && <span className="tally">{same} unchanged</span>}
        </p>
        {same > 0 && (
          <label className="toggle">
            <input type="checkbox" checked={hideSame} onChange={(event) => setHideSame(event.target.checked)} />
            Show only what differs
          </label>
        )}
      </div>
      <div className="flows">
        <StepList side="before" steps={marks.before} ordered={ordered} hideSame={hideSame} active={active} onActive={setActive} />
        <StepList side="after" steps={marks.after} ordered={ordered} hideSame={hideSame} active={active} onActive={setActive} />
      </div>
    </section>
  );
}

// -------------------------------------------------------------------------------------------------
// One behavior change
// -------------------------------------------------------------------------------------------------

/** The diagram when calls were reported, else the steps; uncertainties last. */
export function BehaviorComparison({ run, change, index }: { run: RunDetail; change: BehaviorChange; index: ReportIndex }) {
  const hasSteps = change.before_steps.length > 0 || change.after_steps.length > 0;
  const hasDiagram = change.interactions.length > 0;
  return (
    <div className="behavior">
      <p className="behavior__description">{change.description}</p>
      {hasDiagram && <InteractionDiagram run={run} change={change} index={index} />}
      {(hasSteps || !hasDiagram) && <Steps change={change} />}
      {change.uncertainties.length > 0 && (
        <div className="callout callout--uncertain">
          <p className="callout__label">Uncertainty</p>
          <ul>
            {change.uncertainties.map((u, i) => (
              <li key={i}>{u}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
