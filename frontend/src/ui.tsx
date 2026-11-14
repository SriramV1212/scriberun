import { useId, type ReactNode } from "react";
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

const TASK_TONES: Record<string, Tone> = {
  completed: "ok",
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

/** A titled page section; the heading labels the region for assistive technology. */
export function Section({
  title,
  hint,
  tone,
  children,
}: {
  title: string;
  hint?: string;
  tone?: "warn";
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      className={`section${tone ? ` section--${tone}` : ""}`}
      aria-labelledby={headingId}
    >
      <div className="section__head">
        <h2 id={headingId} className="section__title">
          {title}
        </h2>
        {hint && <p className="section__hint">{hint}</p>}
      </div>
      {children}
    </section>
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
