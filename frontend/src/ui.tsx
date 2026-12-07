import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { stateLabel, stateNote, statusLabel } from "./format";
import type { RunSummary } from "./types";

export type Tone = "ok" | "warn" | "bad" | "neutral" | "live";

/** Status pill. Always carries a text label, so meaning never depends on colour alone. */
export function Badge({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`badge badge--${tone}`} title={title}>
      <span className="badge__dot" aria-hidden="true" />
      {children}
    </span>
  );
}

/**
 * The task status is the agent's claim. Its good news stays neutral, so it never looks like a
 * verified result; a reported failure or unfinished task still stands out.
 */
const TASK_TONES: Record<string, Tone> = {
  completed: "neutral",
  incomplete: "warn",
  failed: "bad",
  unknown: "neutral",
};

export function taskTone(status: string | null): Tone {
  return (status && TASK_TONES[status]) || "neutral";
}

/** Observed endings worth a word. A normal stop is the expected end, so it adds nothing. */
const ABNORMAL_STATES = new Set(["interrupted", "errored", "stale"]);

export interface RunStatusInfo {
  /** One word or short phrase: the run's status. */
  label: string;
  tone: Tone;
  /** What ScribeRun observed, only when it adds something to the label (an abnormal ending). */
  note: string | null;
  /** Says where the status comes from. */
  hint: string;
}

/**
 * One status per run. Two facts feed it: how the session ended, which ScribeRun observes
 * (running, stopped, interrupted, errored, stale), and how the agent says the task went
 * (completed, incomplete, failed). While a run is running that is its status; afterwards the
 * agent's outcome is, or "Analysis unavailable" without a report. "Stopped" is the normal end and
 * is never shown; an abnormal ending is added as a note.
 */
export function runStatusOf(
  run: Pick<RunSummary, "state" | "report_status" | "task_status"> & { stop_reason?: string | null },
  options: { analysisLeftOut?: boolean; snapshot?: boolean } = {},
): RunStatusInfo {
  const observed = stateNote(run.state, run.stop_reason ?? null);
  const note = ABNORMAL_STATES.has(run.state) ? stateLabel(run.state) : run.state === "unobserved" ? "Report only" : null;
  if (run.state === "running" && options.snapshot) {
    // A saved copy of a run that had not finished: it will never update.
    return { label: "In progress when exported", tone: "neutral", note: null, hint: "The run was still in progress when this copy was made, so it shows the run only up to then." };
  }
  if (run.state === "running") {
    return {
      label: "Running",
      tone: "live",
      note: null,
      hint: `${observed}${run.report_status === "missing" ? " The agent has not reported yet." : ""}`,
    };
  }
  if (options.analysisLeftOut) {
    return { label: "Analysis not included", tone: "neutral", note, hint: `The agent's analysis was left out of this export. ${observed}` };
  }
  if (run.report_status === "missing") {
    return { label: "Analysis unavailable", tone: "warn", note, hint: `The agent sent no report. ${observed}` };
  }
  return {
    label: statusLabel(run.task_status),
    tone: taskTone(run.task_status),
    note,
    hint: `Reported by the agent, not verified. ${observed}`,
  };
}

/** The run's status as a dot and a word, with the observed note beside it when there is one. */
export function RunStatus({ status, className }: { status: RunStatusInfo; className?: string }) {
  return (
    <span className={`run-status${className ? ` ${className}` : ""}`} title={status.hint}>
      <span className={`status status--${status.tone}`}>{status.label}</span>
      {status.note && <span className="run-status__note">{status.note}</span>}
    </span>
  );
}

export function OutcomeBadge({ outcome }: { outcome: "passed" | "failed" | "unknown" }) {
  const tone: Tone = outcome === "passed" ? "ok" : outcome === "failed" ? "bad" : "neutral";
  return <Badge tone={tone}>{outcome.charAt(0).toUpperCase() + outcome.slice(1)}</Badge>;
}

/**
 * Says where a piece of content comes from: recorded by ScribeRun's hooks, or written by the
 * agent in its report. The two are never mixed without this marker.
 */
export function Source({ from }: { from: "observed" | "agent" }) {
  return from === "observed" ? (
    <span className="source source--observed" title="Recorded by ScribeRun's hooks, independent of the agent.">
      Observed
    </span>
  ) : (
    <span className="source source--agent" title="Written by the agent in its report. A claim, not verified evidence.">
      Agent
    </span>
  );
}

/** A titled page section; the heading labels the region for assistive technology. */
export function Section({
  title,
  hint,
  tone,
  source,
  count,
  action,
  children,
}: {
  title: string;
  hint?: string;
  tone?: "warn";
  source?: "observed" | "agent";
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      className={`section${tone ? ` section--${tone}` : ""}`}
      aria-labelledby={headingId}
    >
      <div className="section__head">
        <div className="section__titles">
          <h2 id={headingId} className="section__title">
            {title}
          </h2>
          {count !== undefined && <span className="section__count">{count}</span>}
          {source && <Source from={source} />}
          {action && <span className="section__action">{action}</span>}
        </div>
        {hint && <p className="section__hint">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

/** A section of a reading page: a heading and its content, with no frame around it. */
export function Block({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section className={`block${className ? ` ${className}` : ""}`} aria-labelledby={headingId}>
      <h2 id={headingId} className="block__title">
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * On a page that is otherwise the agent's report, marks a line ScribeRun recorded itself, so the
 * two sources never blur.
 */
export function ObservedMark() {
  return (
    <span className="observed-mark" title="Recorded by ScribeRun's hooks, independent of the agent.">
      Observed
    </span>
  );
}

/** A row that opens in place to show detail the reader asked for. */
export function Disclosure({
  summary,
  children,
  defaultOpen = false,
}: {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  return (
    <div className={`disclosure${open ? " disclosure--open" : ""}`}>
      <button
        type="button"
        className="disclosure__toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="disclosure__chevron" aria-hidden="true" />
        <span className="disclosure__summary">{summary}</span>
      </button>
      <div id={panelId} className="disclosure__panel" hidden={!open}>
        <div className="disclosure__body">{children}</div>
      </div>
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/** Added / removed line counts. The signs stay in the text, so colour is never the only cue. */
export function LineCounts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className="counts">
      <span className="count count--add">+{additions}</span>{" "}
      <span className="count count--del">−{deletions}</span>
    </span>
  );
}

/** A repository path with the directory quietened so the file name reads first. */
export function PathText({ path }: { path: string }) {
  const cut = path.lastIndexOf("/") + 1;
  return (
    <span className="path" title={path}>
      {cut > 0 && <span className="path__dir">{path.slice(0, cut)}</span>}
      <span className="path__name">{path.slice(cut)}</span>
    </span>
  );
}

export function Notice({
  tone,
  role,
  children,
}: {
  tone: "error" | "info" | "warn";
  role?: "alert" | "status";
  children: ReactNode;
}) {
  return (
    <div className={`notice notice--${tone}`} role={role}>
      {children}
    </div>
  );
}

/**
 * Background that helps but is not needed to act: behind a small "i" button, opened by click,
 * tap or keyboard (never hover only), closed by Escape or a click elsewhere.
 */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <span className="info" ref={ref}>
      <button
        type="button"
        className="info__button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
          <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path d="M8 7.2v3.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="8" cy="5" r="0.9" fill="currentColor" />
        </svg>
      </button>
      {open && (
        <span id={panelId} role="note" className="info__panel">
          {children}
        </span>
      )}
    </span>
  );
}
