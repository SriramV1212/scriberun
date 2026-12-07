/**
 * The run workspace: a header that says what the run is and how it ended, and two views listed
 * in the sidebar: Overview and Files. Run data, changed files and activity are loaded once here
 * and shared, so the views can link to each other without refetching.
 */
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { testStatusOf, TestStatusButton } from "./Checks";
import { DetailsPanel } from "./DetailsPanel";
import { ExportBanner } from "./ExportBanner";
import { ExportDialog } from "./ExportDialog";
import { Files } from "./Files";
import { formatAbsolute, formatRelative, runTitleOf } from "./format";
import { useDocumentTitle, useHotkeys, usePolling } from "./hooks";
import { Overview } from "./Overview";
import { indexReport, observedChecks } from "./report";
import { navigate, runHref, useLinkHandler, VIEWS, type Route, type View } from "./route";
import { SidebarSlot } from "./Shell";
import { useRunSource } from "./source";
import { Kbd, LineCounts, Notice, RunStatus, runStatusOf } from "./ui";
import type { EventList, FileList, RunDetail } from "./types";

const NO_FILES: FileList = { files: [], total_changed: 0, truncated: false, taken_at: null };
const NO_EVENTS: EventList = { events: [], total: 0 };

const VIEW_LABELS: Record<View, string> = {
  overview: "Overview",
  files: "Files",
};

/** The report's title, else one derived from its summary or, without a report, the prompt. */
function runTitle(run: RunDetail): string {
  return runTitleOf({ title: run.report?.title, summary: run.report?.summary ?? null, prompt: run.prompt }).title;
}

/**
 * The views, placed in the sidebar. The marker slides to the current view. Below them is a place
 * for the Files list (`onFiles`), so the files sit where the navigation already is.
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
  const source = useRunSource();
  // A saved copy never changes, so it is read once and never polled.
  const offline = source.kind === "offline";
  const observed = run.state !== "unobserved";
  const live = run.state === "running" && !offline;
  const files = usePolling(
    (signal) => (observed ? source.fetchRunFiles(run.run_id, signal) : Promise.resolve(NO_FILES)),
    `files:${run.run_id}:${observed}`,
    live,
  );
  const events = usePolling(
    (signal) => (observed ? source.fetchRunEvents(run.run_id, signal) : Promise.resolve(NO_EVENTS)),
    `events:${run.run_id}:${observed}`,
    live,
  );
  const index = useMemo(() => indexReport(run.report), [run.report]);
  const [filesSlot, setFilesSlot] = useState<HTMLElement | null>(null);
  const [exporting, setExporting] = useState(false);
  const view = route.view;
  const onLink = useLinkHandler();

  // The Details panel is part of the address, so it can be linked and survives a reload.
  const details = route.params.details === "1";
  const paramsRef = useRef(route.params);
  paramsRef.current = route.params;
  const setDetails = useCallback(
    (next: boolean | ((open: boolean) => boolean)) => {
      const open = typeof next === "function" ? next(paramsRef.current.details === "1") : next;
      navigate(runHref(run.run_id, view, { ...paramsRef.current, details: open ? "1" : null }), { replace: true });
    },
    [run.run_id, view],
  );
  const closeDetails = useCallback(() => setDetails(false), [setDetails]);
  useHotkeys({
    "1": () => navigate(runHref(run.run_id, "overview")),
    "2": () => navigate(runHref(run.run_id, "files")),
    d: () => setDetails((open) => !open),
  });
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [run.run_id, view]);

  const eventList = events.data?.events;
  const checks = useMemo(() => observedChecks(eventList ?? []), [eventList]);
  const tests = testStatusOf(run, checks, events.data ? "ready" : events.error ? "error" : "loading");
  const counts: Partial<Record<View, number>> = {
    files: observed ? run.files_changed : undefined,
  };
  const fileList = files.data?.files ?? [];
  const additions = fileList.reduce((sum, file) => sum + file.additions, 0);
  const deletions = fileList.reduce((sum, file) => sum + file.deletions, 0);

  return (
    <>
      <ViewNav runId={run.run_id} view={view} counts={counts} onFiles={setFilesSlot} />
      {source.export && <ExportBanner info={source.export} run={run} />}
      <div className="run-head">
        <div className="run-head__text">
          <h1 className="page-title run-head__title">{title}</h1>
          <p className="run-head__meta" aria-label="Run status">
            <RunStatus status={runStatusOf(run, { analysisLeftOut: source.export ? !source.export.options.analysis : false, snapshot: offline })} />
            {/* On Files the repository is already established; the overview keeps it. */}
            {view !== "files" && <span>{run.repository.name}</span>}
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
            ) : null}
            {run.stopped_at ? (
              <time dateTime={run.stopped_at} title={`${run.state === "stopped" ? "Finished" : "Ended"} ${formatAbsolute(run.stopped_at)}`}>
                {run.state === "stopped" ? "Finished" : "Ended"} {formatRelative(run.stopped_at)}
              </time>
            ) : (
              <time dateTime={run.created_at} title={`Started ${formatAbsolute(run.created_at)}`}>
                Started {formatRelative(run.created_at)}
              </time>
            )}
            <span>
              <TestStatusButton status={tests} onOpen={() => setDetails(true)} />
            </span>
          </p>
        </div>
        <div className="run-head__actions">
          {/* A saved copy cannot be exported again: the bundle is read from the local API. */}
          {!offline && (
            <button
              type="button"
              className="run-head__details"
              aria-label="Export"
              aria-haspopup="dialog"
              title="Save this run as a file to share"
              onClick={() => setExporting(true)}
            >
              <svg className="icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
                <path d="M8 2.5v7.5M5 7.5l3 3 3-3M3 13h10" />
              </svg>
              <span className="run-head__details-label">Export</span>
            </button>
          )}
          <button
            type="button"
            className="run-head__details"
            aria-label="Details"
            aria-expanded={details}
            aria-keyshortcuts="d"
            title="Prompt, tests, activity, run details and raw report (d)"
            onClick={() => setDetails(true)}
          >
            <svg className="icon" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true" focusable="false">
              <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
              <path d="M10 2.5v11" />
            </svg>
            <span className="run-head__details-label">Details</span>
            <Kbd>d</Kbd>
          </button>
        </div>
      </div>
      {exporting && !offline && <ExportDialog runId={run.run_id} onClose={() => setExporting(false)} />}
      {details && (
        <DetailsPanel run={run} events={events.data} eventsError={events.error} checks={checks} onClose={closeDetails} />
      )}

      <div className="view" key={view} data-view={view}>
        {view === "overview" && (
          <Overview
            run={run}
            index={index}
            files={files.data?.files ?? null}
            events={events.data}
            checks={checks}
            focus={route.params.behavior ?? null}
          />
        )}
        {view === "files" && (
          <Files run={run} list={files.data} error={files.error} index={index} route={route} sidebar={filesSlot} />
        )}
      </div>
    </>
  );
}

export default function RunPage({ id, route }: { id: string; route: Route }) {
  const source = useRunSource();
  const { data: run, error } = usePolling((signal) => source.fetchRun(id, signal), id, source.kind === "live");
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
