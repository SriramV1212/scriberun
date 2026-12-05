/**
 * An operation's before and after steps side by side, as the agent described them. Steps that
 * read the same on both sides are quietened, so the difference is what the eye lands on; pointing
 * at one highlights its twin. This compares the agent's wording, not a recorded trace.
 */
import { useMemo, useState } from "react";
import { alignSteps, type StepMark } from "./report";

type Side = "before" | "after";

function StepList({
  side,
  steps,
  ordered,
  hideSame,
  active,
  onActive,
  empty,
}: {
  side: Side;
  steps: StepMark[];
  ordered: boolean;
  hideSame: boolean;
  /** Index (on the "before" side) of the matched pair being pointed at. */
  active: number | null;
  onActive: (beforeIndex: number | null) => void;
  /** What an empty side means, as the report allows us to say it. */
  empty: string;
}) {
  const List = ordered ? "ol" : "ul";
  const shown = steps.map((step, i) => ({ step, i })).filter(({ step }) => !(hideSame && step.pair !== null));
  return (
    <div className={`flow flow--${side}`}>
      <h3 className="flow__label">{side === "before" ? "Before" : "After"}</h3>
      {steps.length === 0 ? (
        <p className="muted">{empty}</p>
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
                {/* Unchanged steps are quietened, not labelled: only a difference gets a word. */}
                {state !== "same" && <span className="step__state">{state === "removed" ? "Only before" : "New"}</span>}
              </li>
            );
          })}
        </List>
      )}
    </div>
  );
}

export function StepsComparison({
  before,
  after,
  ordered,
  empty = { before: "Not reported: how this worked before is unknown.", after: "Not reported." },
}: {
  before: string[];
  after: string[];
  ordered: boolean;
  empty?: { before: string; after: string };
}) {
  const marks = useMemo(() => alignSteps(before, after), [before, after]);
  const [hideSame, setHideSame] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const same = marks.before.filter((step) => step.pair !== null).length;
  return (
    <div className="compare-steps">
      {same > 0 && (
        <div className="compare-steps__head">
          <label className="toggle">
            <input type="checkbox" checked={hideSame} onChange={(event) => setHideSame(event.target.checked)} />
            Show only what differs
          </label>
        </div>
      )}
      <div className="flows">
        <StepList side="before" steps={marks.before} ordered={ordered} hideSame={hideSame} active={active} onActive={setActive} empty={empty.before} />
        <StepList side="after" steps={marks.after} ordered={ordered} hideSame={hideSame} active={active} onActive={setActive} empty={empty.after} />
      </div>
    </div>
  );
}
