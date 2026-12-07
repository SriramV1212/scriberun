/**
 * Overview: an engineering dashboard for one run. It answers, in order: what was implemented (the
 * summary as points), what needs the developer (required actions, concerns), how the application
 * behaves differently (behavioral changes, before and after) and which parts of the system that
 * touches (system impact). Every change and impact links to the files that implement it. Tests sit
 * in the header as one compact status; the prompt, activity, test commands, run details and the
 * raw report are in the Details panel. Sections with nothing to say are not shown.
 *
 * Most of this page is the agent's report; lines ScribeRun recorded itself are marked Observed.
 */
import { useEffect, useMemo, useState } from "react";
import { ActivityList } from "./Activity";
import { Concerns, followUpsOf, hasConcerns, type FollowUp } from "./Checks";
import { RichText } from "./FileExplain";
import { IMPACT_LABELS, runTitleOf } from "./format";
import {
  behaviorsOf,
  explanationCoverage,
  impactsOf,
  pathsOfNode,
  requiredActions,
  summaryPoints,
  type Behavior,
  type ObservedChecks,
  type ReportIndex,
} from "./report";
import { runHref, useLinkHandler } from "./route";
import { useRunSource } from "./source";
import { InfoTip, LineCounts, Notice, ObservedMark, PathText } from "./ui";
import type { ChangedFile, EventList, Impact, RunDetail } from "./types";

const LATEST_EVENTS = 6;

// -------------------------------------------------------------------------------------------------
// Links to files
// -------------------------------------------------------------------------------------------------

/**
 * Files as short links into Files, named by file name with the full path on hover. A file this run
 * did not change (for example one changed before an interruption) is marked as such.
 */
function FileLinks({ runId, paths, label, changed }: { runId: string; paths: string[]; label: string; changed: Set<string> | null }) {
  const onClick = useLinkHandler();
  if (paths.length === 0) return null;
  return (
    <ul className="file-links" aria-label={label}>
      {paths.map((path) => {
        const elsewhere = changed !== null && !changed.has(path);
        return (
          <li key={path}>
            <a
              className={`file-link${elsewhere ? " file-link--elsewhere" : ""}`}
              href={runHref(runId, "files", { file: path })}
              onClick={onClick}
              title={elsewhere ? `${path} (not changed in this run)` : path}
            >
              {path.split("/").pop()}
              {elsewhere && <span className="sr-only">, not changed in this run</span>}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

// -------------------------------------------------------------------------------------------------
// Summary and required actions
// -------------------------------------------------------------------------------------------------

function Summary({ run, files }: { run: RunDetail; files: ChangedFile[] | null }) {
  const report = run.report!;
  // What the title already says is not repeated here.
  const points = summaryPoints(runTitleOf({ title: report.title, summary: report.summary }).rest);
  const coverage = run.state === "unobserved" ? null : explanationCoverage(report, files);
  const uncovered = coverage && coverage.explained < coverage.total;
  // A one-sentence summary is already the title: nothing more to say here.
  if (points.length === 0 && !uncovered) return null;
  return (
    <section className="summary" aria-labelledby="summary-title">
      <h2 className="section-title">
        <span id="summary-title">Summary</span>
        <InfoTip label="Where this comes from">
          The summary, changes and impacts are the agent's own report, written at the end of the run. Anything marked{" "}
          <ObservedMark /> was recorded independently by ScribeRun's hooks.
        </InfoTip>
      </h2>
      {points.length > 1 ? (
        <ul className="summary__points">
          {points.map((point, i) => (
            <li key={i}>
              <RichText text={point} />
            </li>
          ))}
        </ul>
      ) : points.length === 1 ? (
        <p className="summary__text">
          <RichText text={points[0]} />
        </p>
      ) : null}
      {uncovered && (
        <p className="summary__coverage">
          {coverage.total - coverage.explained} of {coverage.total} changed files have no explanation; their diffs are in
          Files.
        </p>
      )}
    </section>
  );
}

/** Failures and unfinished work first (observed ones marked), then the steps the report asks for. */
function ActionRequired({ followUps, actions }: { followUps: FollowUp[]; actions: string[] }) {
  if (followUps.length + actions.length === 0) return null;
  return (
    <section className="panel panel--action" aria-labelledby="actions-title">
      <h2 id="actions-title" className="panel__title">
        Action required
      </h2>
      <ul className="actions">
        {followUps.map((item, i) => (
          <li key={`f${i}`}>
            {item.source === "observed" && <ObservedMark />} {item.text}
          </li>
        ))}
        {actions.map((action, i) => (
          <li key={`a${i}`}>
            <RichText text={action} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The impacts the agent marked high risk, named at the top and linked to their cards below. */
function HighRisk({ run }: { run: RunDetail }) {
  const high = impactsOf(run.report).filter((impact) => impact.high);
  if (high.length === 0) return null;
  const jump = (event: React.MouseEvent<HTMLAnchorElement>, category: string) => {
    event.preventDefault();
    document.getElementById(`impact-${category}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  return (
    <section className="panel panel--risk" aria-labelledby="risk-title">
      <h2 id="risk-title" className="panel__title">
        High risk
      </h2>
      <ul className="risks">
        {high.map((impact, i) => (
          <li key={i}>
            <a href={`#impact-${impact.category}`} onClick={(event) => jump(event, impact.category)}>
              {IMPACT_LABELS[impact.category]}
            </a>
            {": "}
            <RichText text={impact.summary} />
          </li>
        ))}
      </ul>
    </section>
  );
}

// -------------------------------------------------------------------------------------------------
// Behavioral changes
// -------------------------------------------------------------------------------------------------

const STATUS_TAGS = { added: "New", removed: "Removed" } as const;

function Steps({ label, steps, tone }: { label: string; steps: string[]; tone: "before" | "after" }) {
  return (
    <div className={`bhv__side bhv__side--${tone}`}>
      <h4 className="bhv__label">{label}</h4>
      <ol className="bhv__steps">
        {steps.map((step, i) => (
          <li key={i}>
            <RichText text={step} />
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * One behavior change. A changed behavior shows before and now side by side; a new one shows only
 * how it works, a removed one only how it worked. Unreported earlier behavior is said, not guessed.
 */
function BehaviorItem({
  runId,
  behavior,
  changed,
  target,
}: {
  runId: string;
  behavior: Behavior;
  changed: Set<string> | null;
  /** Opened from a link in Files: brought into view and marked. */
  target: boolean;
}) {
  const { before, after, status } = behavior;
  const tag = status === "added" || status === "removed" ? STATUS_TAGS[status] : null;
  const compared = status !== "added" && status !== "removed" && before.length > 0 && after.length > 0;
  let sides = null;
  if (status === "added") {
    if (after.length > 0) sides = <Steps label="How it works" steps={after} tone="after" />;
  } else if (status === "removed") {
    if (before.length > 0) sides = <Steps label="How it worked" steps={before} tone="before" />;
  } else if (compared) {
    sides = (
      <>
        <Steps label="Before" steps={before} tone="before" />
        <Steps label="After" steps={after} tone="after" />
      </>
    );
  } else if (after.length > 0) {
    sides = <Steps label="After" steps={after} tone="after" />;
  } else if (before.length > 0) {
    sides = <Steps label="Before" steps={before} tone="before" />;
  }
  return (
    <li className={`bhv${target ? " bhv--target" : ""}`} id={`behavior-${behavior.id}`} tabIndex={target ? -1 : undefined}>
      <div className="bhv__head">
        <h3 className="bhv__title">{behavior.title}</h3>
        {tag && <span className={`bhv__tag bhv__tag--${status}`}>{tag}</span>}
        {behavior.trigger && <code className="bhv__trigger">{behavior.trigger}</code>}
      </div>
      <p className="bhv__summary">
        <RichText text={behavior.summary} />
      </p>
      {sides && <div className={`bhv__sides${compared ? "" : " bhv__sides--single"}`}>{sides}</div>}
      {status !== "added" && before.length === 0 && after.length > 0 && (
        <p className="bhv__note">The earlier behavior was not reported.</p>
      )}
      {behavior.why && (
        <p className="bhv__why">
          <span className="bhv__why-label">Why</span> <RichText text={behavior.why} />
        </p>
      )}
      {behavior.uncertainties.length > 0 && (
        <div className="bhv__uncertain">
          <span className="bhv__why-label">Not verified</span>
          <ul aria-label="Not verified">
            {behavior.uncertainties.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      <FileLinks runId={runId} paths={behavior.paths} label={`Files for ${behavior.title}`} changed={changed} />
    </li>
  );
}

function BehavioralChanges({
  run,
  behaviors,
  changed,
  focus,
}: {
  run: RunDetail;
  behaviors: Behavior[];
  changed: Set<string> | null;
  focus: string | null;
}) {
  const present = Boolean(focus && behaviors.some((behavior) => behavior.id === focus));
  useEffect(() => {
    if (!present || !focus) return;
    // After the page's own scroll to the top when a view opens.
    const frame = requestAnimationFrame(() => {
      const item = document.getElementById(`behavior-${focus}`);
      item?.scrollIntoView?.({ block: "start" });
      item?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [present, focus]);
  if (behaviors.length === 0) return null;
  return (
    <section className="dash-section" aria-labelledby="behaviors-title">
      <h2 className="section-title">
        <span id="behaviors-title">Behavioral changes</span> <span className="section-title__count">{behaviors.length}</span>
      </h2>
      <ul className="bhv-list">
        {behaviors.map((behavior) => (
          <BehaviorItem key={behavior.id} runId={run.run_id} behavior={behavior} changed={changed} target={behavior.id === focus} />
        ))}
      </ul>
    </section>
  );
}

// -------------------------------------------------------------------------------------------------
// Changes, for reports without behavioral changes
// -------------------------------------------------------------------------------------------------

const CHANGES_SHOWN = 8;

/**
 * A small or mechanical run has no behavioral changes to show, so its changed files and the
 * agent's one line about each stand in for them. Never shown next to behavioral changes.
 */
function ChangedFiles({ run, files }: { run: RunDetail; files: ChangedFile[] | null }) {
  const onClick = useLinkHandler();
  const [all, setAll] = useState(false);
  const notes = new Map((run.report?.file_notes ?? []).map((note) => [note.path, note]));
  const list = files ?? [];
  if (list.length === 0) return null;
  const shown = all ? list : list.slice(0, CHANGES_SHOWN);
  return (
    <section className="dash-section" aria-labelledby="changes-title">
      <h2 className="section-title">
        <span id="changes-title">Changes</span> <span className="section-title__count">{list.length}</span>
      </h2>
      <ul className="change-list">
        {shown.map((file) => {
          const note = notes.get(file.path);
          return (
            <li key={file.path}>
              <a className="change-row" href={runHref(run.run_id, "files", { file: file.path })} onClick={onClick}>
                <span className="change-row__path">
                  <PathText path={file.path} />
                </span>
                <span className={`change-row__note${note ? "" : " change-row__note--none"}`}>
                  {note ? (note.change ?? note.role) : "No explanation"}
                </span>
                {file.content === "text" && <LineCounts additions={file.additions} deletions={file.deletions} />}
              </a>
            </li>
          );
        })}
      </ul>
      {list.length > CHANGES_SHOWN && (
        <button type="button" className="text-button text-button--accent doc__more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${list.length}`}
        </button>
      )}
    </section>
  );
}

// -------------------------------------------------------------------------------------------------
// System impact
// -------------------------------------------------------------------------------------------------

/** The files an impact names directly, through its components or through its changes. */
function impactPaths(impact: Impact, index: ReportIndex, behaviors: Behavior[]): string[] {
  const paths = [
    ...impact.paths,
    ...impact.node_ids.flatMap((id) => {
      const node = index.nodeById.get(id);
      return node ? pathsOfNode(node) : [];
    }),
    ...impact.operation_ids.flatMap((id) => behaviors.find((b) => b.id === id)?.paths ?? []),
  ];
  return [...new Set(paths)];
}

function SystemImpact({
  run,
  index,
  behaviors,
  changed,
}: {
  run: RunDetail;
  index: ReportIndex;
  behaviors: Behavior[];
  changed: Set<string> | null;
}) {
  const impacts = impactsOf(run.report);
  if (impacts.length === 0) return null;
  const titleOf = (id: string) => behaviors.find((b) => b.id === id)?.title;
  return (
    <section className="dash-section" aria-labelledby="impact-title">
      <h2 id="impact-title" className="section-title">
        System impact
      </h2>
      <ul className="impact-grid">
        {impacts.map((impact, i) => {
          const changes = impact.operation_ids.map(titleOf).filter((title): title is string => Boolean(title));
          const label = IMPACT_LABELS[impact.category];
          return (
            <li key={i} id={`impact-${impact.category}`} className={`impact-card${impact.high ? " impact-card--high" : ""}`}>
              <p className="impact-card__head">
                <span className="impact-card__category">{label}</span>
                {impact.high && <span className="impact-card__high">High risk</span>}
              </p>
              <p className="impact-card__text">
                <RichText text={impact.summary} />
              </p>
              {changes.length > 0 && <p className="impact-card__changes">Through {changes.join(", ")}</p>}
              <FileLinks runId={run.run_id} paths={impactPaths(impact, index, behaviors)} label={`Files for ${label}`} changed={changed} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function hasSummary(run: RunDetail, files: ChangedFile[] | null): boolean {
  const report = run.report;
  if (!report) return false;
  const coverage = run.state === "unobserved" ? null : explanationCoverage(report, files);
  return summaryPoints(runTitleOf({ title: report.title, summary: report.summary }).rest).length > 0 || Boolean(coverage && coverage.explained < coverage.total);
}

// -------------------------------------------------------------------------------------------------
// The view
// -------------------------------------------------------------------------------------------------

export function Overview({
  run,
  index,
  files,
  events,
  checks,
  focus = null,
}: {
  run: RunDetail;
  index: ReportIndex;
  files: ChangedFile[] | null;
  events: EventList | null;
  checks: ObservedChecks;
  /** A behavioral change to bring into view (from a link in Files). */
  focus?: string | null;
}) {
  const onLink = useLinkHandler();
  const report = run.report;
  const source = useRunSource();
  const left = source.export && !source.export.options.analysis;
  const live = run.state === "running" && source.kind === "live";
  const latest = (events?.events ?? []).slice(-LATEST_EVENTS);
  const actions = requiredActions(report);
  const followUps = followUpsOf(run, checks);
  const highRisk = impactsOf(report).some((impact) => impact.high);
  const behaviors = useMemo(() => behaviorsOf(report, index), [report, index]);
  const attention = actions.length + followUps.length > 0 || highRisk || hasConcerns(run);
  // Which files this run changed; unknown until the list loads, and meaningless without hooks.
  const changed = useMemo(
    () => (files && run.state !== "unobserved" ? new Set(files.map((file) => file.path)) : null),
    [files, run.state],
  );

  return (
    <div className="dashboard">
      {(!report || attention || hasSummary(run, files)) && (
        <div className={`dashboard__top${attention ? "" : " dashboard__top--single"}`}>
          {report ? (
            <Summary run={run} files={files} />
          ) : (
            <Notice tone="info">
              {left
                ? "The agent's analysis was left out of this export, so there is no summary or explanation here."
                : live
                  ? "The agent has not reported yet. A report, if any, appears here when it calls record_run."
                  : "No report was received for this run, so there is no analysis to show. ScribeRun does not fill the gap with guesses."}
              {run.state === "unobserved" ? (
                " No activity was observed for this run either."
              ) : (
                <>
                  {" "}
                  The observed changes and diffs are in{" "}
                  <a href={runHref(run.run_id, "files")} onClick={onLink}>
                    Files
                  </a>
                  .
                </>
              )}
            </Notice>
          )}
          {attention && (
            <div className="dashboard__attention">
              <ActionRequired followUps={followUps} actions={actions} />
              <HighRisk run={run} />
              <Concerns run={run} />
            </div>
          )}
        </div>
      )}

      {live && latest.length > 0 && (
        <section className="dash-section" aria-labelledby="latest-title">
          <h2 className="section-title">
            <span id="latest-title">Latest activity</span> <ObservedMark />
          </h2>
          <ActivityList events={latest} label="Latest tool activity" />
        </section>
      )}

      <BehavioralChanges run={run} behaviors={behaviors} changed={changed} focus={focus} />
      {report && behaviors.length === 0 && <ChangedFiles run={run} files={files} />}
      <SystemImpact run={run} index={index} behaviors={behaviors} changed={changed} />
    </div>
  );
}
