import { useId, useState, type ReactNode } from "react";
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

const STATE_TONES: Record<string, Tone> = {
  running: "live",
  stopped: "neutral",
  interrupted: "warn",
  errored: "bad",
  stale: "warn",
};

/** What ScribeRun itself observed (hooks), as opposed to what the agent reported. */
export function StateBadge({ run }: { run: Pick<RunSummary, "state"> & { stop_reason?: string | null } }) {
  return (
    <Badge tone={STATE_TONES[run.state] ?? "neutral"} title={stateNote(run.state, run.stop_reason ?? null)}>
      {stateLabel(run.state)}
    </Badge>
  );
}

/**
 * The agent-reported task status. Without a report: "Report pending" while the run is live,
 * otherwise "Analysis unavailable".
 */
export function RunStatusBadge({ run }: { run: RunSummary }) {
  if (run.report_status === "missing") {
    return run.state === "running" ? (
      <Badge tone="neutral">Report pending</Badge>
    ) : (
      <Badge tone="warn">Analysis unavailable</Badge>
    );
  }
  return (
    <Badge tone={taskTone(run.task_status)} title="Status reported by the agent">
      {statusLabel(run.task_status)}
    </Badge>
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
  tone: "error" | "info";
  role?: "alert" | "status";
  children: ReactNode;
}) {
  return (
    <div className={`notice notice--${tone}`} role={role}>
      {children}
    </div>
  );
}
