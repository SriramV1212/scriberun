/**
 * Overview: what was done, which operations it affects and which parts of the system it touches
 * (each linked to where Files explains it), then, compactly, what to review first, what is left
 * to do, how testing went and what to be careful about. Everything secondary (decisions, the
 * prompt, the activity log, run details, token usage and the raw report) sits in a quiet list at
 * the end.
 *
 * Most of this page is the agent's report; lines ScribeRun recorded itself are marked Observed.
 */
import { useMemo, useState, type ReactNode } from "react";
import { ActivityList } from "./Activity";
import { ActivityLog, ConcernsAndLimitations, Tests } from "./Checks";
import { BehaviorComparison } from "./Comparison";
import { RichText } from "./FileExplain";
import { formatAbsolute, formatDuration, IMPACT_LABELS, stateLabel, summaryAfterTitle } from "./format";
import {
  explanationCoverage,
  impactsOf,
  observedChecks,
  operationTarget,
  pathsOfNode,
  reviewPriorities,
  unattachedChanges,
  type ReportIndex,
  type ReviewPriority,
} from "./report";
import { runHref, useLinkHandler } from "./route";
import { UsageSection } from "./Usage";
import { Block, Disclosure, Notice, ObservedMark, PathText } from "./ui";
import type { ChangedFile, Decision, EventList, Impact, Operation, RunDetail } from "./types";

const LATEST_EVENTS = 6;
const PRIORITIES_SHOWN = 3;
const PROMPT_CLAMP = 320;

// -------------------------------------------------------------------------------------------------
// Affected operations and system impact
// -------------------------------------------------------------------------------------------------

/** A link to where Files explains an operation, or null when it names no file. */
function operationHref(runId: string, op: Operation, index: ReportIndex): string | null {
  const target = operationTarget(op, index);
  return target ? runHref(runId, "files", target) : null;
}

const STATUS_TAGS = { added: "New operation", removed: "Removed operation" } as const;

function AffectedOperations({ run, index }: { run: RunDetail; index: ReportIndex }) {
  const onClick = useLinkHandler();
  const operations = run.report?.operations ?? [];
  if (operations.length === 0) return null;
  return (
    <Block title="Affected operations" className="block--wide">
      <ul className="operations">
        {operations.map((op) => {
          const href = operationHref(run.run_id, op, index);
          const tag = op.status === "added" || op.status === "removed" ? STATUS_TAGS[op.status] : null;
          return (
            <li key={op.id} className="operation">
              <p className="operation__head">
                {href ? (
                  <a className="operation__title" href={href} onClick={onClick}>
                    {op.title}
                  </a>
                ) : (
                  <span className="operation__title">{op.title}</span>
                )}
                {tag && <span className={`operation__tag operation__tag--${op.status}`}>{tag}</span>}
              </p>
              <p className="operation__summary">
                <RichText text={op.summary} />
              </p>
            </li>
          );
        })}
      </ul>
    </Block>
  );
}

/** Where an impact points: its operations, its components' files, its files, all in Files. */
function ImpactLinks({ run, impact, index }: { run: RunDetail; impact: Impact; index: ReportIndex }) {
  const onClick = useLinkHandler();
  const links: { key: string; href: string; label: ReactNode }[] = [];
  for (const id of impact.operation_ids) {
    const op = run.report?.operations.find((candidate) => candidate.id === id);
    const href = op ? operationHref(run.run_id, op, index) : null;
    if (op && href) links.push({ key: `op:${id}`, href, label: op.title });
  }
  for (const id of impact.node_ids) {
    const node = index.nodeById.get(id);
    const path = node ? pathsOfNode(node)[0] : undefined;
    if (node && path) links.push({ key: `node:${id}`, href: runHref(run.run_id, "files", { file: path }), label: <code>{node.name}</code> });
  }
  for (const path of impact.paths) {
    links.push({ key: `path:${path}`, href: runHref(run.run_id, "files", { file: path }), label: <PathText path={path} /> });
  }
  if (links.length === 0) return null;
  return (
    <p className="impact__links">
      {links.map((link) => (
        <a key={link.key} href={link.href} onClick={onClick}>
          {link.label}
        </a>
      ))}
    </p>
  );
}

function SystemImpact({ run, index }: { run: RunDetail; index: ReportIndex }) {
  const impacts = impactsOf(run.report);
  if (impacts.length === 0) return null;
  return (
    <Block title="System impact" className="block--wide">
      <ul className="impacts">
        {impacts.map((impact, i) => (
          <li key={i} className={`impact${impact.high ? " impact--high" : ""}`}>
            <span className="impact__category">{IMPACT_LABELS[impact.category]}</span>
            <div className="impact__body">
              <p className="impact__summary">
                <RichText text={impact.summary} />
                {impact.high && <span className="impact__high">High</span>}
              </p>
              <ImpactLinks run={run} impact={impact} index={index} />
            </div>
          </li>
        ))}
      </ul>
    </Block>
  );
}

// -------------------------------------------------------------------------------------------------
// Review first
// -------------------------------------------------------------------------------------------------

function PriorityItem({ runId, item, filesLoaded }: { runId: string; item: ReviewPriority; filesLoaded: boolean }) {
  const onClick = useLinkHandler();
  return (
    <li className="priority">
      <div className="priority__head">
        <h3 className="priority__title">{item.title}</h3>
        {item.high && <span className="priority__high">High</span>}
      </div>
      {item.why && <p className="priority__why">{item.why}</p>}
      {item.check && (
        <p className="priority__check">
          <span className="priority__label">Check:</span> {item.check}
        </p>
      )}
      <a className="priority__where" href={runHref(runId, "files", { file: item.path })} onClick={onClick}>
        <PathText path={item.path} />
        {item.symbol && <span className="priority__symbol">{item.symbol}</span>}
        {filesLoaded && !item.file && <span className="quiet">· no change observed</span>}
      </a>
    </li>
  );
}

function ReviewFirst({ run, files }: { run: RunDetail; files: ChangedFile[] | null }) {
  const items = useMemo(() => reviewPriorities(run.report, files ?? []), [run.report, files]);
  const [all, setAll] = useState(false);
  // Nothing reported means nothing to show; every change is still listed under Files.
  if (items.length === 0) return null;
  // The first few (high ones first) are what matters at a glance; the rest are one click away.
  const shown = all ? items : items.slice(0, PRIORITIES_SHOWN);
  return (
    <Block title="Review first">
      <ol className="priorities">
        {shown.map((item, i) => (
          <PriorityItem key={i} runId={run.run_id} item={item} filesLoaded={files !== null} />
        ))}
      </ol>
      {items.length > PRIORITIES_SHOWN && (
        <button type="button" className="text-button doc__more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      )}
    </Block>
  );
}

// -------------------------------------------------------------------------------------------------
// Details
// -------------------------------------------------------------------------------------------------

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
        <button type="button" className="link-button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show full prompt"}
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
      <Meta label="Recorded">{formatAbsolute(run.created_at)}</Meta>
      <Meta label="Updated">{formatAbsolute(run.updated_at)}</Meta>
      <Meta label="Observation">
        {run.state === "unobserved" ? "Report only (no activity observed)" : stateLabel(run.state)}
      </Meta>
      {run.stopped_at && <Meta label="Duration">{formatDuration(run.created_at, run.stopped_at)}</Meta>}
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

function Details({ run, events, eventsError }: { run: RunDetail; events: EventList | null; eventsError: string | null }) {
  const report = run.report;
  return (
    <Block title="Details" className="block--details">
      <div className="quiet-rows">
        {report && report.decisions.length > 0 && (
          <Disclosure
            summary={
              <>
                Decisions <span className="row-note">{report.decisions.length}</span>
              </>
            }
          >
            {report.decisions.map((decision, i) => (
              <DecisionItem key={i} decision={decision} />
            ))}
          </Disclosure>
        )}
        {run.prompt && (
          <Disclosure summary="Prompt">
            <PromptText prompt={run.prompt} />
          </Disclosure>
        )}
        {run.state !== "unobserved" && <ActivityLog events={events} error={eventsError} live={run.state === "running"} />}
        <Disclosure summary="Run details">
          <RunDetails run={run} />
        </Disclosure>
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
    </Block>
  );
}

// -------------------------------------------------------------------------------------------------
// The view
// -------------------------------------------------------------------------------------------------

export function Overview({
  run,
  index,
  files,
  events,
  eventsError,
}: {
  run: RunDetail;
  index: ReportIndex;
  files: ChangedFile[] | null;
  events: EventList | null;
  eventsError: string | null;
}) {
  const report = run.report;
  const live = run.state === "running";
  const list = events?.events ?? [];
  const checks = useMemo(() => observedChecks(list), [list]);
  const latest = list.slice(-LATEST_EVENTS);
  const actions = report?.review_guide.next_actions ?? [];
  // The first sentence is already the page title.
  const summary = report ? summaryAfterTitle(report.summary) : "";
  // Comparisons that name no file cannot be shown in Files, so they are kept here.
  const loose = useMemo(() => unattachedChanges(report, index), [report, index]);
  // Observed files against the report's file notes, counted by path.
  const coverage = run.state === "unobserved" ? null : explanationCoverage(report, files);

  return (
    <div className="doc">
      {report ? (
        <section className="doc__lead" aria-label="Summary">
          {summary && <p className="doc__summary">{summary}</p>}
          <p className="doc__source">
            Written by the agent. Anything marked <ObservedMark /> was recorded by ScribeRun.
            {coverage && (
              <>
                {" "}
                <span className="doc__coverage">
                  {coverage.explained} of {coverage.total} {coverage.total === 1 ? "file" : "files"} explained.
                </span>
              </>
            )}
          </p>
        </section>
      ) : (
        <Notice tone="info">
          {live
            ? "The agent has not reported yet. A report, if any, appears here when it calls record_run."
            : "No structured report was received for this run, so there is no analysis to show. ScribeRun does not fill the gap with guesses."}
          {run.state === "unobserved"
            ? " No activity was observed for this run either."
            : " The observed changes and diffs are under Files."}
        </Notice>
      )}

      {live && latest.length > 0 && (
        <Block title="Latest activity">
          <div className="marked">
            <ObservedMark />
            <div className="marked__body">
              <ActivityList events={latest} label="Latest tool activity" />
            </div>
          </div>
        </Block>
      )}

      {report && <AffectedOperations run={run} index={index} />}
      {report && <SystemImpact run={run} index={index} />}

      {/* Secondary: compact, side by side on wide screens. */}
      <div className="doc__secondary">
        {report && <ReviewFirst run={run} files={files} />}
        {actions.length > 0 && (
          <Block title="Next steps">
            <ol className="steps">
              {actions.map((action, i) => (
                <li key={i}>{action}</li>
              ))}
            </ol>
          </Block>
        )}
        <Tests run={run} events={events} error={eventsError} checks={checks} />
        <ConcernsAndLimitations run={run} checks={checks} />
      </div>

      {loose.length > 0 && (
        <Block title="Before and after">
          <div className="quiet-rows">
            {loose.map((change) => (
              <Disclosure key={change.id} summary={change.title}>
                <BehaviorComparison run={run} change={change} index={index} />
              </Disclosure>
            ))}
          </div>
        </Block>
      )}

      <Details run={run} events={events} eventsError={eventsError} />
    </div>
  );
}
