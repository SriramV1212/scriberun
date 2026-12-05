/**
 * The run workspace: a header that says what the run is and how it ended, and three views listed
 * in the sidebar: Overview, Review (the affected operations) and Files. Run data, changed files
 * and activity are loaded once here and shared, so the views can link to each other without
 * refetching.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fetchRun, fetchRunEvents, fetchRunFiles } from "./api";
import { Files } from "./Files";
import { formatAbsolute, formatRelative, stateLabel, stateNote, statusLabel, titleFromSummary } from "./format";
import { useDocumentTitle, useHotkeys, usePolling } from "./hooks";
import { Overview } from "./Overview";
import { Review } from "./Review";
import { indexReport, observedChecks } from "./report";
import { navigate, runHref, useLinkHandler, VIEWS, type Route, type View } from "./route";
import { SidebarSlot } from "./Shell";
import { Kbd, LineCounts, Notice, taskTone } from "./ui";
import type { EventList, FileList, RunDetail } from "./types";

const NO_FILES: FileList = { files: [], total_changed: 0, truncated: false, taken_at: null };
const NO_EVENTS: EventList = { events: [], total: 0 };

const VIEW_LABELS: Record<View, string> = {
  overview: "Overview",
  review: "Review",
  files: "Files",
};

/**
 * The report has no task title of its own, so use the first sentence of its summary; without a
 * report fall back to the observed prompt.
 */
function runTitle(run: RunDetail): string {
  if (run.report) return titleFromSummary(run.report.summary);
  if (run.prompt) return titleFromSummary(run.prompt);
  return "Analysis unavailable";
}

const STATE_TONES: Record<string, string> = {
  running: "live",
  interrupted: "warn",
  errored: "bad",
  stale: "warn",
};

/**
 * One status, not two pills. A normal stop is not worth a word, so the observed state appears only
 * while running or when the run ended abnormally. The task status is the agent's claim, and its
 * tooltip says so; without a report a stopped run reads "Analysis unavailable".
 */
function RunStatus({ run }: { run: RunDetail }) {
  const stateTone = STATE_TONES[run.state];
  const reported = run.report_status !== "missing";
  return (
    <>
      {stateTone && (
        <span className={`status status--${stateTone}`} title={stateNote(run.state, run.stop_reason)}>
          {stateLabel(run.state)}
        </span>
      )}
      {reported ? (
        <span className={`status status--${taskTone(run.task_status)}`} title="Task status reported by the agent">
          {statusLabel(run.task_status)}
        </span>
      ) : (
        run.state !== "running" && (
          <span className="status status--warn" title="The agent did not send a report for this run.">
            Analysis unavailable
          </span>
        )
      )}
    </>
  );
}

/**
 * The views, placed in the sidebar. The marker slides to the current view. Below them is a place
 * for the view's own list (`onFiles`): the files in Files, the operations in Review.
 */
function ViewNav({
  runId,
  view,
  counts,
  onFiles,
}: {
  runId: string;
  view: View;
  counts: Partial<Record<View, number>>;
  onFiles?: (element: HTMLElement | null) => void;
}) {
  const slot = useContext(SidebarSlot);
  const onLink = useLinkHandler();
  const navRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !active) return;
    nav.style.setProperty("--marker-top", `${active.offsetTop}px`);
    nav.style.setProperty("--marker-height", `${active.offsetHeight}px`);
  }, [view, slot]);
  if (!slot) return null;
  return createPortal(
    <>
    <nav className="sidenav sidenav--views" aria-label="Run views" ref={navRef}>
      {VIEWS.map((id, i) => (
        <a
          key={id}
          className="sidenav__item"
          href={runHref(runId, id)}
          aria-current={id === view ? "page" : undefined}
          onClick={onLink}
        >
          <span className="sidenav__text">{VIEW_LABELS[id]}</span>
          {counts[id] !== undefined && <span className="sidenav__count">{counts[id]}</span>}
          <Kbd>{i + 1}</Kbd>
        </a>
      ))}
      <span className="sidenav__marker" aria-hidden="true" />
    </nav>
    {onFiles && <div className="sidebar__files" ref={onFiles} />}
    </>,
    slot,
  );
}

function Workspace({ run, route, title }: { run: RunDetail; route: Route; title: string }) {
  const observed = run.state !== "unobserved";
  const live = run.state === "running";
  const files = usePolling(
    (signal) => (observed ? fetchRunFiles(run.run_id, signal) : Promise.resolve(NO_FILES)),
    `files:${run.run_id}:${observed}`,
    live,
  );
  const events = usePolling(
    (signal) => (observed ? fetchRunEvents(run.run_id, signal) : Promise.resolve(NO_EVENTS)),
    `events:${run.run_id}:${observed}`,
    live,
  );
  const index = useMemo(() => indexReport(run.report), [run.report]);
  const [filesSlot, setFilesSlot] = useState<HTMLElement | null>(null);
  const view = route.view;
  const onLink = useLinkHandler();

  useHotkeys({
    "1": () => navigate(runHref(run.run_id, "overview")),
    "2": () => navigate(runHref(run.run_id, "review")),
    "3": () => navigate(runHref(run.run_id, "files")),
  });
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [run.run_id, view]);

  const failedTests = observedChecks(events.data?.events ?? []).failedTests;
  const counts: Partial<Record<View, number>> = {
    review: run.report ? index.operations.length : undefined,
    files: observed ? run.files_changed : undefined,
  };
  const fileList = files.data?.files ?? [];
  const additions = fileList.reduce((sum, file) => sum + file.additions, 0);
  const deletions = fileList.reduce((sum, file) => sum + file.deletions, 0);

  return (
    <>
      <ViewNav runId={run.run_id} view={view} counts={counts} onFiles={setFilesSlot} />
      <div className="run-head">
        <h1 className="page-title run-head__title">{title}</h1>
        <p className="run-head__meta" aria-label="Run status">
          <RunStatus run={run} />
          {/* On Files and Review the repository is already established; the overview keeps it. */}
          {view === "overview" && <span>{run.repository.name}</span>}
          {observed ? (
            <span>
              <a href={runHref(run.run_id, "files")} onClick={onLink}>
                {run.files_changed === 1 ? "1 file changed" : `${run.files_changed} files changed`}
              </a>
              {fileList.length > 0 && (
                <>
                  {" "}
                  <LineCounts additions={additions} deletions={deletions} />
                </>
              )}
            </span>
          ) : (
            <span title="No activity was observed for this run.">Report only</span>
          )}
          {failedTests > 0 && (
            <span className="text-bad">
              {failedTests === 1 ? "1 observed test run failed" : `${failedTests} observed test runs failed`}
            </span>
          )}
          <time dateTime={run.created_at} title={formatAbsolute(run.created_at)}>
            {formatRelative(run.created_at)}
          </time>
        </p>
      </div>

      <div className="view" key={view} data-view={view}>
        {view === "overview" && (
          <Overview run={run} index={index} files={files.data?.files ?? null} events={events.data} eventsError={events.error} />
        )}
        {view === "files" && (
          <Files run={run} list={files.data} error={files.error} index={index} route={route} sidebar={filesSlot} />
        )}
        {view === "review" && (
          <Review run={run} index={index} files={files.data?.files ?? null} route={route} sidebar={filesSlot} />
        )}
      </div>
    </>
  );
}

export default function RunPage({ id, route }: { id: string; route: Route }) {
  const { data: run, error } = usePolling((signal) => fetchRun(id, signal), id);
  const title = run ? runTitle(run) : "Run";
  useDocumentTitle(title);

  if (!run) {
    return (
      <>
        <ViewNav runId={id} view={route.view} counts={{}} />
        {error ? (
          <Notice tone="error" role="alert">
            {error}
          </Notice>
        ) : (
          <p className="muted" role="status">
            Loading…
          </p>
        )}
      </>
    );
  }
  return <Workspace run={run} route={route} title={title} />;
}
