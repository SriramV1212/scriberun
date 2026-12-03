/**
 * Tests, concerns and the activity log, shown on the overview: which tests ran and how they
 * ended, what needs attention, and every tool call (closed by default). ScribeRun does not re-run
 * anything and does not judge the agent's claims. The page is the agent's report, so anything
 * ScribeRun recorded itself carries an "Observed" mark.
 */
import { useState, type ReactNode } from "react";
import { ActivityList, EventResult } from "./Activity";
import { formatTime, stateNote } from "./format";
import { type ObservedChecks } from "./report";
import { Block, Disclosure, Notice, ObservedMark } from "./ui";
import type { ActivityEvent, EventList, RunDetail, RunReport } from "./types";

type Filter = "all" | "commands" | "edits" | "failed";

const FILTERS: { id: Filter; label: string; match: (event: ActivityEvent) => boolean }[] = [
  { id: "all", label: "All", match: () => true },
  { id: "commands", label: "Commands", match: (event) => event.tool_name === "Bash" },
  {
    id: "edits",
    label: "Edits",
    match: (event) => ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(event.tool_name ?? ""),
  },
  { id: "failed", label: "Failed", match: (event) => event.status !== "ok" },
];

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function CommandList({ events, label }: { events: ActivityEvent[]; label: string }) {
  return (
    <ul className="commands" aria-label={label}>
      {events.map((event) => (
        <li key={event.id}>
          <code className="commands__what">{event.summary}</code>
          <span className="commands__meta">
            <time dateTime={event.occurred_at}>{formatTime(event.occurred_at)}</time>
            <EventResult event={event} />
          </span>
        </li>
      ))}
    </ul>
  );
}

// -------------------------------------------------------------------------------------------------
// Tests
// -------------------------------------------------------------------------------------------------

function testOutcome(checks: ObservedChecks): ReactNode {
  const total = checks.tests.length;
  const failed = checks.failedTests;
  const passed = total - failed;
  if (failed === 0) {
    return (
      <>
        {plural(total, "test run")}, <span className="text-ok">{total === 1 ? "" : "all "}ended with exit 0</span>
      </>
    );
  }
  return (
    <>
      {plural(total, "test run")}: {passed > 0 && `${passed} ended with exit 0, `}
      <span className="text-bad">{failed} failed</span>
    </>
  );
}

function ObservedTests({
  events,
  error,
  checks,
}: {
  events: EventList | null;
  error: string | null;
  checks: ObservedChecks;
}) {
  let body: ReactNode;
  if (!events) {
    body = error ? (
      <Notice tone="error" role="alert">
        Cannot load activity: {error}
      </Notice>
    ) : (
      <p className="quiet" role="status">
        Loading…
      </p>
    );
  } else if (checks.tests.length === 0) {
    body = <p className="quiet">No test command was recognised in the shell commands.</p>;
  } else {
    body = (
      <>
        <p aria-label="Observed test runs">{testOutcome(checks)}</p>
        <Disclosure summary={`Show the ${plural(checks.tests.length, "command")}`}>
          <p className="quiet">An exit code shows how a command ended, not that the code is correct.</p>
          <CommandList events={checks.tests} label="Observed test commands" />
        </Disclosure>
      </>
    );
  }
  return (
    <div className="marked">
      <ObservedMark />
      <div className="marked__body">{body}</div>
    </div>
  );
}

/** The agent's word for how a check went. Plain text: only what ScribeRun recorded gets colour. */
const OUTCOME_LABEL = { passed: "Reported passed", failed: "Reported failed", unknown: "Outcome unknown" } as const;

function ReportedChecks({ report }: { report: RunReport }) {
  return (
    <section className="results" aria-label="Checks reported by the agent">
      {report.verification.length === 0 ? (
        <p className="quiet">The agent did not report running any check.</p>
      ) : (
        <ul className="results__list">
          {report.verification.map((item, i) => (
            <li key={i}>
              <span className="results__check">{item.check}</span>
              <span className="result">
                {OUTCOME_LABEL[item.outcome]}
                {item.evidence && ` · ${item.evidence}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Tests({
  run,
  events,
  error,
  checks,
}: {
  run: RunDetail;
  events: EventList | null;
  error: string | null;
  checks: ObservedChecks;
}) {
  return (
    <Block title="Tests">
      {/* A report-only run had nothing to observe; the header already says so. */}
      {run.state !== "unobserved" && <ObservedTests events={events} error={error} checks={checks} />}
      {run.report && <ReportedChecks report={run.report} />}
    </Block>
  );
}

// -------------------------------------------------------------------------------------------------
// Concerns and limitations
// -------------------------------------------------------------------------------------------------

interface Concern {
  source: "observed" | "agent";
  text: ReactNode;
  detail?: ReactNode;
}

const STATE_CONCERNS = new Set(["errored", "interrupted", "stale"]);

function concernsOf(run: RunDetail, report: RunReport | null, checks: ObservedChecks): Concern[] {
  const out: Concern[] = [];
  if (STATE_CONCERNS.has(run.state)) {
    out.push({ source: "observed", text: stateNote(run.state, run.stop_reason) });
  }
  if (checks.failedTests > 0) {
    out.push({
      source: "observed",
      text: `${checks.failedTests} of ${plural(checks.tests.length, "observed test run")} failed.`,
      detail: <CommandList events={checks.tests.filter((e) => e.status !== "ok")} label="Failed test commands" />,
    });
  }
  if (checks.errors.length > 0) {
    out.push({
      source: "observed",
      text: `${plural(checks.errors.length, "other tool call")} failed or ${checks.errors.length === 1 ? "was" : "were"} interrupted.`,
      detail: <CommandList events={checks.errors} label="Observed errors" />,
    });
  }
  if (report) {
    if (report.task_status === "failed" || report.task_status === "incomplete") {
      out.push({ source: "agent", text: `The agent reports the task as ${report.task_status}.` });
    }
    for (const item of report.verification) {
      if (item.outcome === "passed") continue;
      out.push({
        source: "agent",
        text: (
          <>
            {item.outcome === "failed" ? "Reported as failed: " : "Outcome unknown: "}
            <code>{item.check}</code>
            {item.evidence && <span className="quiet"> ({item.evidence})</span>}
          </>
        ),
      });
    }
    for (const item of report.incomplete_work) {
      out.push({ source: "agent", text: <>Incomplete: {item}</> });
    }
  }
  return out;
}

export function ConcernsAndLimitations({ run, checks }: { run: RunDetail; checks: ObservedChecks }) {
  const report = run.report;
  const concerns = concernsOf(run, report, checks);
  const limitations = report?.limitations ?? [];
  const invariants = report?.invariants ?? [];
  return (
    <Block title="Concerns and limitations">
      {concerns.length + limitations.length === 0 ? (
        <p className="quiet">Nothing was flagged by ScribeRun or the agent. That is not the same as the work being verified.</p>
      ) : (
        <ul className="flags">
          {concerns.map((concern, i) => (
            <li key={`c${i}`} className={`flag flag--${concern.source === "observed" ? "bad" : "warn"}`}>
              {concern.source === "observed" && <ObservedMark />}
              <div className="flag__body">
                <p>{concern.text}</p>
                {concern.detail && <Disclosure summary="Show commands">{concern.detail}</Disclosure>}
              </div>
            </li>
          ))}
          {limitations.map((item, i) => (
            <li key={`l${i}`} className="flag">
              <p className="flag__body">{item}</p>
            </li>
          ))}
        </ul>
      )}
      {invariants.length > 0 && (
        <>
          <h3 className="block__sub">Must stay true</h3>
          <ul className="flags">
            {invariants.map((item, i) => (
              <li key={i} className="flag">
                <p className="flag__body">{item}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </Block>
  );
}

// -------------------------------------------------------------------------------------------------
// Activity log
// -------------------------------------------------------------------------------------------------

export function ActivityLog({ events, error, live }: { events: EventList | null; error: string | null; live: boolean }) {
  const [filter, setFilter] = useState<Filter>("all");
  const all = events?.events ?? [];
  const shown = all.filter(FILTERS.find((f) => f.id === filter)!.match);
  return (
    <section className="log" aria-label="Activity">
      <Disclosure
        summary={
          <>
            Activity log{" "}
            <span className="row-note">
              {events ? plural(events.total, "tool call") : "loading"}
              {live ? ", updating live" : ""}
            </span>
          </>
        }
      >
        <p className="quiet">Tool calls seen by ScribeRun's hooks, oldest first. Only a one-line summary of each is stored.</p>
        {!events ? (
          error ? (
            <Notice tone="error" role="alert">
              Cannot load activity: {error}
            </Notice>
          ) : (
            <p className="quiet" role="status">
              Loading…
            </p>
          )
        ) : all.length === 0 ? (
          <p className="quiet">No tool activity recorded yet.</p>
        ) : (
          <>
            <div className="filters" role="group" aria-label="Filter activity">
              {FILTERS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className="filters__item"
                  aria-pressed={filter === option.id}
                  onClick={() => setFilter(option.id)}
                >
                  {option.label} <span className="segmented__count">{all.filter(option.match).length}</span>
                </button>
              ))}
            </div>
            {events.total > all.length && (
              <p className="quiet activity__count">
                Showing the latest {all.length} of {events.total} events.
              </p>
            )}
            {shown.length === 0 ? (
              <p className="quiet">No event matches this filter.</p>
            ) : (
              <ActivityList events={shown} label="Tool activity" />
            )}
          </>
        )}
      </Disclosure>
    </section>
  );
}
