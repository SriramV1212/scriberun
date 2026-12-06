/**
 * Tool activity recorded by ScribeRun's hooks. Only a sanitized one-line summary and the outcome
 * are ever stored; a command's exit status shows that it ran, not that the code is correct.
 */
import { testOutcomeOf } from "./tests";
import { formatTime } from "./format";
import { Badge } from "./ui";
import type { ActivityEvent } from "./types";

export function EventResult({ event }: { event: ActivityEvent }) {
  const { exit_code: exit, subagent } = event.detail;
  // Only commands that really run tests, not ones that merely mention a test runner.
  const isTest = testOutcomeOf(event) !== null;
  return (
    <span className="activity__result">
      {subagent && <span className="tag">Subagent</span>}
      {isTest && <span className="tag">Test run</span>}
      {event.status === "failed" && (
        <Badge tone="bad">{exit != null ? `Failed · exit ${exit}` : "Failed"}</Badge>
      )}
      {event.status === "interrupted" && <Badge tone="warn">Interrupted</Badge>}
      {event.status === "ok" && exit === 0 && <Badge tone="ok">exit 0</Badge>}
    </span>
  );
}

export function ActivityList({ events, label }: { events: ActivityEvent[]; label: string }) {
  return (
    <ol className="activity" aria-label={label}>
      {events.map((event) => (
        <li key={event.id} className={`activity__item activity__item--${event.status}`}>
          <time dateTime={event.occurred_at}>{formatTime(event.occurred_at)}</time>
          <span className="tag tag--tool">{event.tool_name ?? event.type}</span>
          <span className="activity__summary">{event.summary}</span>
          <EventResult event={event} />
        </li>
      ))}
    </ol>
  );
}
