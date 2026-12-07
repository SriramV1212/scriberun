/**
 * Tests, concerns and the activity log: a compact test status for the dashboard, the concerns
 * worth a reader's attention, and the full test commands and tool calls for the Details panel.
 * ScribeRun does not re-run anything and does not judge the agent's claims; anything it recorded
 * itself carries an "Observed" mark.
 */
import { useState, type ReactNode } from "react";
import { ActivityList } from "./Activity";
import { formatTime, stateNote } from "./format";
import { type ObservedChecks, type TestRun } from "./report";
import { commandOf } from "./tests";
import { Badge, Notice, ObservedMark } from "./ui";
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

// -------------------------------------------------------------------------------------------------
// Test status: one compact indicator on the dashboard, the details in the Details panel
// -------------------------------------------------------------------------------------------------

export interface TestStatus {
  tone: "ok" | "bad" | "warn" | "neutral";
  label: string;
  /** Says where the status comes from and what it does not prove. */
  hint: string;
}

/**
 * How testing went, in one phrase. Observed outcomes (exit codes ScribeRun recorded) come first;
 * the agent's reports are named as reports. Passing only ever covers the commands that ran: the
 * label counts runs and never claims a whole suite passed.
 */
export function testStatusOf(
  run: RunDetail,
  checks: ObservedChecks,
  activity: "loading" | "error" | "ready" = "ready",
): TestStatus {
  const reported = run.report?.verification ?? [];
  // Without the activity log, observed test runs are unknown: never report "no tests" then.
  if (run.state !== "unobserved" && activity !== "ready") {
    return activity === "loading"
      ? { tone: "neutral", label: "Checking tests…", hint: "Loading the recorded activity." }
      : { tone: "neutral", label: "Test status unavailable", hint: "The recorded activity could not be loaded." };
  }
  const reportedFailed = reported.filter((item) => item.outcome === "failed").length;
  const reportedPassed = reported.filter((item) => item.outcome === "passed").length;
  const { passedTests: passed, unclearTests: unclear, unresolved, resolved } = checks;
  const failed = unresolved.filter((item) => item.outcome === "failed").length;
  const notRun = unresolved.filter((item) => item.outcome === "not_run").length;
  const commands = checks.latest.length;
  const subset = "Only the commands listed in Details ran, and a successful exit does not prove the code is correct.";
  const why =
    "ScribeRun saw test commands run, but their exit codes cannot confirm the result: another command in the same line (for example a pipe into tail or grep) decided it.";
  if (failed > 0 || notRun > 0) {
    const parts = [
      failed > 0 && `${failed} of ${plural(commands, "test command")} failed`,
      notRun > 0 && (failed > 0 ? `${notRun} could not run` : `${notRun} of ${plural(commands, "test command")} could not run`),
    ].filter(Boolean);
    return {
      tone: failed > 0 ? "bad" : "warn",
      label: parts.join(", "),
      hint:
        "Observed by ScribeRun: the last run of each ended " +
        (failed > 0 ? "with a non-zero exit code from the tests" : "without starting") +
        ". No later passing run is shown to cover " +
        (failed + notRun > 1 ? "them" : "it") +
        (notRun > 0 ? "; a command that could not run did not execute its tests." : "."),
    };
  }
  if (reportedFailed > 0) {
    return { tone: "bad", label: `${plural(reportedFailed, "check")} reported failed`, hint: "Reported by the agent; not observed by ScribeRun." };
  }
  if (passed > 0) {
    return {
      tone: "ok",
      label: `${passed === 1 ? "1 test command" : `${passed} test commands`} succeeded${unclear > 0 ? `, ${unclear} unclear` : ""}${resolved.length > 0 ? `, ${resolved.length} failed earlier` : ""}`,
      hint: `Observed by ScribeRun: the last run of each ended with exit 0, and nothing else in the command could hide a failure.${resolved.length > 0 ? " A command that failed earlier was covered by a later passing run (see Details)." : ""} ${subset}`,
    };
  }
  if (reportedPassed > 0) {
    return {
      tone: "neutral",
      label: `${plural(reportedPassed, "check")} reported passed`,
      hint: `Reported by the agent, not confirmed. ${unclear > 0 ? why : "ScribeRun saw no test command run."}`,
    };
  }
  if (unclear > 0) {
    return { tone: "neutral", label: "Test result unclear", hint: why };
  }
  if (reported.length > 0) {
    return { tone: "neutral", label: "Test outcome unknown", hint: "The agent reported checks without an outcome." };
  }
  return {
    tone: "neutral",
    label: run.state === "unobserved" ? "No tests reported" : "No tests run",
    hint: run.state === "unobserved" ? "The report lists no checks." : "ScribeRun saw no test command, and the report lists no checks.",
  };
}

/** The status as a dot and a phrase; it opens the test details. */
export function TestStatusButton({ status, onOpen }: { status: TestStatus; onOpen: () => void }) {
  return (
    <button type="button" className={`test-status test-status--${status.tone}`} onClick={onOpen} title={`${status.hint} Show test details.`}>
      <span className="test-status__dot" aria-hidden="true" />
      {status.label}
    </button>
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
        <p aria-label="Observed test runs">{testSummary(checks)}</p>
        <TestRunList runs={checks.tests} />
        {checks.resolved.length > 0 && (
          <ul className="quiet" aria-label="Failures covered by a later run">
            {checks.resolved.map(({ run, by }) => (
              <li key={run.event.id}>
                <code>{commandOf(run.event)}</code> {run.outcome === "not_run" ? "could not run" : "failed"}; a later passing run of{" "}
                <code>{commandOf(by.event)}</code> runs the same tests under the same conditions.
              </li>
            ))}
          </ul>
        )}
        <p className="quiet">
          {checks.tests.some((run) => run.outcome === "unclear") &&
            "Unclear: another command on the same line decided the exit code (for example a pipe into tail or grep), or the command was cut short, so it does not show whether the tests passed. "}
          {checks.tests.some((run) => run.outcome === "not_run") &&
            "Could not run: the shell could not start the command, so its tests did not run. "}
          An exit code shows how a command ended, not that the code is correct.
        </p>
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

const RESULT: Record<TestRun["outcome"], { tone: "ok" | "bad" | "warn" | "neutral"; label: (exit: number | null | undefined) => string; title?: string }> = {
  passed: { tone: "ok", label: () => "Succeeded · exit 0" },
  failed: { tone: "bad", label: (exit) => (exit != null ? `Failed · exit ${exit}` : "Failed") },
  not_run: {
    tone: "warn",
    label: (exit) => (exit != null ? `Could not run · exit ${exit}` : "Could not run"),
    title: "The shell could not start this command (not found or not executable), so its tests did not run.",
  },
  unclear: {
    tone: "neutral",
    label: (exit) => (exit != null ? `Result unclear · exit ${exit}` : "Result unclear"),
    title: "Another command on the same line decided the exit code, so it does not show whether the tests passed.",
  },
  interrupted: { tone: "warn", label: () => "Interrupted" },
};

function TestRunList({ runs }: { runs: TestRun[] }) {
  return (
    <ul className="commands" aria-label="Observed test commands">
      {runs.map(({ event, outcome }) => (
        <li key={event.id}>
          <code className="commands__what">{event.summary}</code>
          <span className="commands__meta">
            <time dateTime={event.occurred_at}>{formatTime(event.occurred_at)}</time>
            <Badge tone={RESULT[outcome].tone} title={RESULT[outcome].title}>
              {RESULT[outcome].label(event.detail.exit_code)}
            </Badge>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One line: how many test runs, and how the last run of each command went. */
function testSummary(checks: ObservedChecks): ReactNode {
  const runs = checks.tests.length;
  const commands = checks.latest.length;
  const parts = [
    checks.passedTests > 0 && <span key="p" className="text-ok">{checks.passedTests} succeeded</span>,
    checks.failedTests > 0 && <span key="f" className="text-bad">{checks.failedTests} failed</span>,
    checks.notRunTests > 0 && <span key="n">{checks.notRunTests} could not run</span>,
    checks.unclearTests > 0 && <span key="u">{checks.unclearTests} unclear</span>,
  ].filter(Boolean);
  return (
    <>
      {plural(runs, "test run")}
      {commands < runs && ` of ${plural(commands, "command")}`}. Last run of each: {parts.map((part, i) => (
        <span key={i}>
          {i > 0 && ", "}
          {part}
        </span>
      ))}
      .
    </>
  );
}

/** The agent's word for how a check went. Plain text: only what ScribeRun recorded gets colour. */
const OUTCOME_LABEL = { passed: "Passed", failed: "Failed", unknown: "Outcome unknown" } as const;

/** Checks the agent says it ran, beside a "Reported" label so they line up with what was observed. */
function ReportedChecks({ report }: { report: RunReport }) {
  return (
    <section className="results marked" aria-label="Checks reported by the agent">
      <span className="reported-mark" title="Written by the agent in its report; ScribeRun did not verify it.">
        Reported
      </span>
      <div className="marked__body">
        {report.verification.length === 0 ? (
          <p className="quiet">The agent did not report running any check.</p>
        ) : (
          <ul className="results__list">
            {report.verification.map((item, i) => (
              <li key={i}>
                <code className="results__check commands__what">{item.check}</code>
                <span className="result">
                  {OUTCOME_LABEL[item.outcome]}
                  {item.evidence && ` · ${item.evidence}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Every test command ScribeRun saw and every check the agent reported, for the Details panel. */
export function TestDetails({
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
    <>
      {run.state !== "unobserved" && <ObservedTests events={events} error={error} checks={checks} />}
      {run.report && <ReportedChecks report={run.report} />}
    </>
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

/**
 * What deserves attention beyond the actions: an abnormal ending and the agent's own verdict.
 * Failed tests and unfinished work are actions (see followUpsOf); failed tool calls other than
 * tests are left to the activity log, since in a coding session most are harmless.
 */
function concernsOf(run: RunDetail, report: RunReport | null): Concern[] {
  const out: Concern[] = [];
  if (STATE_CONCERNS.has(run.state)) {
    out.push({ source: "observed", text: stateNote(run.state, run.stop_reason) });
  }
  // Failed tests and unfinished work are actions for the developer, listed under Action required.
  if (report && (report.task_status === "failed" || report.task_status === "incomplete")) {
    out.push({ source: "agent", text: `The agent reports the task as ${report.task_status}.` });
  }
  return out;
}

export interface FollowUp {
  source: "observed" | "agent";
  text: ReactNode;
}

/**
 * What a failed or unfinished run leaves for the developer: each observed failed test command,
 * each check the agent reports as failed, and each piece of work it says is not done.
 */
export function followUpsOf(run: RunDetail, checks: ObservedChecks): FollowUp[] {
  const out: FollowUp[] = [];
  // Only results no later run is shown to cover; recovery is neither assumed nor denied.
  for (const { event, outcome } of checks.unresolved) {
    const exit = event.detail.exit_code;
    out.push({
      source: "observed",
      text: (
        <>
          {outcome === "not_run"
            ? "A test command could not run, so its tests did not execute: "
            : "A test command failed and no later run is shown to cover it: "}
          <code>{commandOf(event)}</code>
          {exit != null && ` (exit ${exit})`}
        </>
      ),
    });
  }
  for (const item of run.report?.verification ?? []) {
    if (item.outcome !== "failed") continue;
    out.push({
      source: "agent",
      text: (
        <>
          Fix the check the agent reports as failed: <code>{item.check}</code>
          {item.evidence && ` (${item.evidence})`}
        </>
      ),
    });
  }
  for (const item of run.report?.incomplete_work ?? []) {
    out.push({ source: "agent", text: <>Finish: {item}</> });
  }
  return out;
}

/** Whether there is any concern, limitation or assumption worth showing. */
export function hasConcerns(run: RunDetail): boolean {
  const report = run.report;
  return concernsOf(run, report).length + (report?.limitations.length ?? 0) + (report?.invariants.length ?? 0) > 0;
}

/** Risks, unfinished work and limitations; nothing at all when there is nothing to say. */
export function Concerns({ run }: { run: RunDetail }) {
  const report = run.report;
  const concerns = concernsOf(run, report);
  const limitations = report?.limitations ?? [];
  const invariants = report?.invariants ?? [];
  if (!hasConcerns(run)) return null;
  return (
    <section className="panel panel--concerns" aria-labelledby="concerns-title">
      <h2 id="concerns-title" className="panel__title">
        Concerns and limitations
      </h2>
      {concerns.length + limitations.length > 0 && (
        <ul className="flags">
          {concerns.map((concern, i) => (
            <li key={`c${i}`} className="flag flag--warn">
              <div className="flag__body">
                <p>
                  {concern.source === "observed" && <ObservedMark />} {concern.text}
                </p>
                {concern.detail}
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
          <h3 className="panel__sub">Relies on</h3>
          <ul className="flags">
            {invariants.map((item, i) => (
              <li key={i} className="flag">
                <p className="flag__body">{item}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// -------------------------------------------------------------------------------------------------
// Activity log
// -------------------------------------------------------------------------------------------------

/** Every tool call ScribeRun recorded, with filters. Shown in the Details panel. */
export function ActivityLog({ events, error, live }: { events: EventList | null; error: string | null; live: boolean }) {
  const [filter, setFilter] = useState<Filter>("all");
  const all = events?.events ?? [];
  const shown = all.filter(FILTERS.find((f) => f.id === filter)!.match);
  return (
    <section className="log">
      <p className="quiet activity__intro">
        {events ? plural(events.total, "tool call") : "Loading"}
        {live ? ", updating live" : ""}. Only a one-line summary of each is stored.
      </p>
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
            {FILTERS.filter((option) => option.id === "all" || all.some(option.match)).map((option) => (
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
    </section>
  );
}
