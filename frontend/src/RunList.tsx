import { fetchRuns } from "./api";
import { formatAbsolute, formatRelative } from "./format";
import { useDocumentTitle, usePolling } from "./hooks";
import { Notice, RunStatusBadge } from "./ui";
import type { RunSummary } from "./types";

function RunRow({ run, onSelect }: { run: RunSummary; onSelect: (id: string) => void }) {
  const hasReport = run.report_status === "received";
  return (
    <li>
      <a
        className="run-row"
        href={`#/runs/${run.run_id}`}
        onClick={(e) => {
          e.preventDefault();
          onSelect(run.run_id);
        }}
      >
        <span className="run-row__repo" title={run.repository.path}>
          {run.repository.name}
        </span>
        {/* Clamped to two lines; the full text is in the tooltip and on the run page. */}
        <span
          className={`run-row__summary${hasReport ? "" : " run-row__summary--empty"}`}
          title={run.summary ?? undefined}
        >
          {run.summary ?? "No report was received for this run."}
        </span>
        <span className="run-row__status">
          <RunStatusBadge run={run} />
          <time className="run-row__time" dateTime={run.created_at} title={formatAbsolute(run.created_at)}>
            {formatRelative(run.created_at)}
          </time>
        </span>
      </a>
    </li>
  );
}

export default function RunList({ onSelect }: { onSelect: (id: string) => void }) {
  useDocumentTitle(null);
  const { data: runs, error } = usePolling(fetchRuns, "runs");

  return (
    <>
      <div className="page-head">
        <h1 className="page-title">Runs</h1>
        {runs && runs.length > 0 && (
          <p className="page-subtitle">
            {runs.length} recorded {runs.length === 1 ? "run" : "runs"}, newest first. Status is
            what the agent reported.
          </p>
        )}
      </div>

      {!runs ? (
        error ? (
          <Notice tone="error" role="alert">
            Cannot reach the ScribeRun API: {error}
          </Notice>
        ) : (
          <p className="muted" role="status">
            Loading…
          </p>
        )
      ) : (
        <>
          {error && (
            <Notice tone="error" role="alert">
              Refresh failed: {error}
            </Notice>
          )}
          {runs.length === 0 ? (
            <div className="empty">
              <p className="empty__title">No runs yet</p>
              <p>
                Once Claude Code calls <code>record_run</code> in a repository where the ScribeRun
                MCP server is configured, the run appears here.
              </p>
            </div>
          ) : (
            <ul className="run-list">
              {runs.map((run) => (
                <RunRow key={run.run_id} run={run} onSelect={onSelect} />
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
