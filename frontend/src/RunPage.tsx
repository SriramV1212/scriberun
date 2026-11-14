import { useEffect, type ReactNode } from "react";
import { fetchRun } from "./api";
import { formatAbsolute, formatDuration, formatRelative, stateLabel, stateNote, titleFromSummary } from "./format";
import { useDocumentTitle, usePolling } from "./hooks";
import { ActivitySection, ChangesSection, GroupLabel, PromptSection } from "./Observed";
import { UsageSection } from "./Usage";
import { Badge, Notice, OutcomeBadge, RunStatusBadge, Section, StateBadge } from "./ui";
import type { BehaviorChange, Decision, ReportNode, RunDetail, RunReport } from "./types";

function Steps({ side, steps, ordered }: { side: "before" | "after"; steps: string[]; ordered: boolean }) {
  const List = ordered ? "ol" : "ul";
  return (
    <div className={`compare__side compare__side--${side}`}>
      <h4 className="compare__label">{side === "before" ? "Before" : "After"}</h4>
      {steps.length === 0 ? (
        <p className="muted">Unknown — not reported.</p>
      ) : (
        <List className="compare__steps">
          {steps.map((step, i) => (
            <li key={i}>{step}</li>
          ))}
        </List>
      )}
    </div>
  );
}

function ChangeCard({ change }: { change: BehaviorChange }) {
  const ordered = change.representation === "flow";
  return (
    <article className="card change">
      <header className="card__head">
        <h3 className="card__title">{change.title}</h3>
        <span className="tag">{ordered ? "Flow" : "Comparison"}</span>
      </header>
      <p>{change.description}</p>
      <div className="compare">
        <Steps side="before" steps={change.before_steps} ordered={ordered} />
        <Steps side="after" steps={change.after_steps} ordered={ordered} />
      </div>
      {change.uncertainties.length > 0 && (
        <div className="callout callout--uncertain">
          <p className="callout__label">Uncertainty</p>
          <ul>
            {change.uncertainties.map((u, i) => (
              <li key={i}>{u}</li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}

function NodeCard({ node, names }: { node: ReportNode; names: Map<string, string> }) {
  const parent = node.parent_id ? names.get(node.parent_id) : undefined;
  const related = node.related_node_ids.map((id) => names.get(id)).filter(Boolean) as string[];
  return (
    <article className="card node">
      <header className="card__head">
        <h3 className="card__title card__title--code">{node.name}</h3>
        <span className="tag">{node.kind}</span>
      </header>
      {parent && <p className="node__context">Inside {parent}</p>}
      <dl className="node__facts">
        <div>
          <dt>Responsibility</dt>
          <dd>{node.responsibility}</dd>
        </div>
        <div>
          <dt>What changed</dt>
          <dd>{node.behavior_change}</dd>
        </div>
      </dl>
      {related.length > 0 && (
        <p className="node__context">
          Related: {related.join(", ")}
        </p>
      )}
      {node.source_refs.length > 0 && (
        <ul className="refs" aria-label={`Source references for ${node.name}`}>
          {node.source_refs.map((ref, i) => (
            <li key={i}>
              <code>{ref.path}</code>
              {ref.symbol && <span className="refs__symbol">{ref.symbol}</span>}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

function DecisionCard({ decision }: { decision: Decision }) {
  return (
    <article className="card decision">
      <h3 className="card__title">{decision.choice}</h3>
      <p>{decision.reason}</p>
      <p className="decision__alternatives">
        <span className="muted">Alternatives recorded: </span>
        {decision.alternatives_recorded.length > 0 ? (
          decision.alternatives_recorded.join("; ")
        ) : (
          <span className="muted">none</span>
        )}
      </p>
    </article>
  );
}

function BulletList({ items }: { items: string[] }) {
  return (
    <ul className="bullets">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

function ReportView({ report }: { report: RunReport }) {
  const names = new Map(report.nodes.map((n) => [n.id, n.name]));
  return (
    <>
      <Section title="Summary">
        <p className="summary">{report.summary}</p>
      </Section>

      {report.behavior_changes.length > 0 && (
        <Section title="Behavior changes" hint="How behavior differs before and after, as described by the agent.">
          <div className="stack">
            {report.behavior_changes.map((change) => (
              <ChangeCard key={change.id} change={change} />
            ))}
          </div>
        </Section>
      )}

      {report.nodes.length > 0 && (
        <Section title="Affected components">
          <div className="grid">
            {report.nodes.map((node) => (
              <NodeCard key={node.id} node={node} names={names} />
            ))}
          </div>
        </Section>
      )}

      {report.decisions.length > 0 && (
        <Section title="Decisions" hint="Choices the agent reports having made, and why.">
          <div className="stack">
            {report.decisions.map((d, i) => (
              <DecisionCard key={i} decision={d} />
            ))}
          </div>
        </Section>
      )}

      {report.verification.length > 0 && (
        <Section title="Checks reported by the agent" hint="Outcomes are the agent's own claims; ScribeRun did not re-run them.">
          <ul className="checks">
            {report.verification.map((v, i) => (
              <li key={i}>
                <OutcomeBadge outcome={v.outcome} />
                <code>{v.check}</code>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {report.incomplete_work.length > 0 && (
        <Section title="Incomplete work" tone="warn">
          <BulletList items={report.incomplete_work} />
        </Section>
      )}

      {report.limitations.length > 0 && (
        <Section title="Limitations" hint="What the agent says it could not confirm or did not cover.">
          <div className="callout callout--neutral">
            <BulletList items={report.limitations} />
          </div>
        </Section>
      )}

      <details className="tech">
        <summary>Technical details: raw report JSON</summary>
        <pre tabIndex={0} aria-label="Raw report JSON">
          {JSON.stringify(report, null, 2)}
        </pre>
      </details>
    </>
  );
}

function StatusStrip({ run }: { run: RunDetail }) {
  const observed = run.state !== "unobserved";
  return (
    <div className="status-strip">
      {observed && (
        <div className="panel">
          <p className="panel__label">Run state</p>
          <StateBadge run={run} />
          <p className="panel__note">Observed by ScribeRun. {stateNote(run.state, run.stop_reason)}</p>
        </div>
      )}
      <div className="panel">
        <p className="panel__label">Task status</p>
        <RunStatusBadge run={run} />
        <p className="panel__note">
          {run.report ? "Reported by the agent." : "No report was received."}
        </p>
      </div>
      <div className="panel">
        <p className="panel__label">Independent verification</p>
        <Badge tone="neutral">Not verified</Badge>
        <p className="panel__note">
          ScribeRun has not verified this report against observed code changes.{" "}
          {observed
            ? "Observed activity and file changes are shown separately and do not verify it."
            : "No activity was observed for this run."}
        </p>
      </div>
    </div>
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

function observationLabel(state: string): string {
  return state === "unobserved" ? "Report only (no activity observed)" : stateLabel(state);
}

function MetaPanel({ run }: { run: RunDetail }) {
  return (
    <aside className="meta" aria-label="Run details">
      <h2 className="meta__title">Run details</h2>
      <dl>
        <Meta label="Repository">{run.repository.name}</Meta>
        <Meta label="Path">
          <code>{run.repository.path}</code>
        </Meta>
        <Meta label="Run ID">
          <code>{run.run_id}</code>
        </Meta>
        <Meta label="Recorded">{formatAbsolute(run.created_at)}</Meta>
        <Meta label="Updated">{formatAbsolute(run.updated_at)}</Meta>
        <Meta label="Observation">{observationLabel(run.state)}</Meta>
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
    </aside>
  );
}

function RunDetailView({ run, title }: { run: RunDetail; title: string }) {
  return (
    <>
      <nav className="breadcrumb" aria-label="Breadcrumb">
        <a href="#">Runs</a>
        <span aria-hidden="true">/</span>
        <span aria-current="page">{run.repository.name}</span>
      </nav>

      <header className="run-head">
        <h1 className="page-title run-head__title">{title}</h1>
        <p className="run-head__context">
          <span className="run-head__repo">{run.repository.name}</span>
          <span aria-hidden="true">·</span>
          <time dateTime={run.created_at} title={formatAbsolute(run.created_at)}>
            {formatRelative(run.created_at)}
          </time>
        </p>
      </header>

      <div className="detail">
        <div className="detail__main">
          <StatusStrip run={run} />
          {run.state === "unobserved" && <UsageSection run={run} />}
          {run.state !== "unobserved" && (
            <>
              <GroupLabel
                title="Observed by ScribeRun"
                note="Recorded by hooks while Claude Code worked, independent of the agent's report."
              />
              {run.prompt && <PromptSection prompt={run.prompt} />}
              <ActivitySection run={run} />
              <ChangesSection run={run} />
              <UsageSection run={run} />
              <GroupLabel
                title="Reported by the agent"
                note="The agent's own explanation. It is a claim, not verified evidence."
              />
            </>
          )}
          {run.report ? (
            <ReportView report={run.report} />
          ) : (
            <Notice tone="info">
              {run.state === "running"
                ? "The agent has not reported yet. A report, if any, appears here when it calls record_run."
                : "No structured report was received for this run, so there is no analysis to show. ScribeRun does not fill the gap with guesses."}
            </Notice>
          )}
        </div>
        <MetaPanel run={run} />
      </div>
    </>
  );
}

/**
 * The report has no task title of its own, so use the first sentence of its summary; without a
 * report fall back to the observed prompt.
 */
function runTitle(run: RunDetail): string {
  if (run.report) return titleFromSummary(run.report.summary);
  if (run.prompt) return titleFromSummary(run.prompt);
  return "Analysis unavailable";
}

export default function RunPage({ id }: { id: string }) {
  const { data: run, error } = usePolling((signal) => fetchRun(id, signal), id);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [id]);
  const title = run ? runTitle(run) : "Run";
  useDocumentTitle(title);

  if (!run) {
    return (
      <>
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <a href="#">Runs</a>
        </nav>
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
  return <RunDetailView run={run} title={title} />;
}
