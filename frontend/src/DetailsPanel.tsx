/**
 * Details: everything about a run that is useful but not part of understanding the change — the
 * prompt, test commands and reported checks, the activity log, decisions, run metadata, token
 * usage and the raw report — in one side panel opened from the run header. It slides over the
 * page, keeps focus inside while open, and closes with Escape, the close button or a click
 * outside, returning focus to where it was.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityLog, TestDetails } from "./Checks";
import { formatAbsolute, formatDuration, stateLabel } from "./format";
import { type ObservedChecks } from "./report";
import { UsageSection } from "./Usage";
import { Disclosure } from "./ui";
import type { Decision, EventList, RunDetail } from "./types";

const PROMPT_CLAMP = 600;

function DecisionItem({ decision }: { decision: Decision }) {
  return (
    <div className="decision">
      <p className="decision__choice">{decision.choice}</p>
      <p>{decision.reason}</p>
      {decision.alternatives_recorded.length > 0 && (
        <p className="quiet">Alternatives considered: {decision.alternatives_recorded.join("; ")}</p>
      )}
    </div>
  );
}

function PromptText({ prompt }: { prompt: string }) {
  const long = prompt.length > PROMPT_CLAMP;
  const [open, setOpen] = useState(false);
  return (
    <>
      <p className="prompt" tabIndex={0} aria-label="Prompt text">
        {long && !open ? `${prompt.slice(0, PROMPT_CLAMP).trimEnd()}…` : prompt}
      </p>
      {long && (
        <button type="button" className="text-button text-button--accent" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show the full prompt"}
        </button>
      )}
    </>
  );
}

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="meta__row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function RunDetails({ run }: { run: RunDetail }) {
  return (
    <dl className="meta" aria-label="Run details">
      <Meta label="Repository">{run.repository.name}</Meta>
      <Meta label="Path">
        <code>{run.repository.path}</code>
      </Meta>
      <Meta label="Run ID">
        <code>{run.run_id}</code>
      </Meta>
      <Meta label="Started">{formatAbsolute(run.created_at)}</Meta>
      {run.stopped_at && <Meta label="Finished">{formatAbsolute(run.stopped_at)}</Meta>}
      {run.stopped_at && <Meta label="Duration">{formatDuration(run.created_at, run.stopped_at)}</Meta>}
      <Meta label="Observation">
        {run.state === "unobserved" ? "Report only (no activity observed)" : stateLabel(run.state)}
      </Meta>
      {run.claude_session_id && (
        <Meta label="Session">
          <code>{run.claude_session_id}</code>
        </Meta>
      )}
      {run.baseline && (
        <Meta label="Starting state">
          {run.baseline.tracked_files} files tracked
          {run.baseline.status === "complete" ? "" : ` (${run.baseline.status})`}
        </Meta>
      )}
      {run.report && <Meta label="Report schema">v{run.report.schema_version}</Meta>}
    </dl>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="details__part" aria-label={title}>
      <h3 className="details__title">{title}</h3>
      {children}
    </section>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function DetailsPanel({
  run,
  events,
  eventsError,
  checks,
  onClose,
}: {
  run: RunDetail;
  events: EventList | null;
  eventsError: string | null;
  checks: ObservedChecks;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const report = run.report;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      // Keep Tab inside the panel while it is open.
      const items = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    document.body.classList.add("has-panel");
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("has-panel");
      previous?.focus?.();
    };
  }, [onClose]);

  return (
    <div className="details-layer">
      <div className="details-backdrop" onClick={onClose} aria-hidden="true" />
      <div className="details" role="dialog" aria-modal="true" aria-labelledby="details-heading" tabIndex={-1} ref={panelRef}>
        <header className="details__head">
          <h2 id="details-heading" className="details__heading">
            Run details
          </h2>
          <button type="button" className="details__close" onClick={onClose} aria-label="Close details (Escape)" title="Close (Escape)">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className="details__body">
          {run.prompt && (
            <Part title="Prompt">
              <PromptText prompt={run.prompt} />
            </Part>
          )}
          <Part title="Tests and checks">
            <TestDetails run={run} events={events} error={eventsError} checks={checks} />
          </Part>
          {run.state !== "unobserved" && (
            <Part title="Activity">
              <ActivityLog events={events} error={eventsError} live={run.state === "running"} />
            </Part>
          )}
          {report && report.decisions.length > 0 && (
            <Part title="Decisions">
              {report.decisions.map((decision, i) => (
                <DecisionItem key={i} decision={decision} />
              ))}
            </Part>
          )}
          <Part title="Run">
            <RunDetails run={run} />
            <p className="details__note">
              Changes are compared with the repository as it was when this run's prompt was submitted. Edits made by you or
              other tools during the run are included: ScribeRun records what changed, not who changed it.
            </p>
          </Part>
          {(run.dev_metrics || report) && (
            <Part title="Raw data">
              <div className="quiet-rows">
                {run.dev_metrics && (
                  <Disclosure summary="Token usage (development only)">
                    <UsageSection run={run} />
                  </Disclosure>
                )}
                {report && (
                  <Disclosure summary="Raw report JSON">
                    <pre className="raw" tabIndex={0} aria-label="Raw report JSON">
                      {JSON.stringify(report, null, 2)}
                    </pre>
                  </Disclosure>
                )}
              </div>
            </Part>
          )}
        </div>
      </div>
    </div>
  );
}
