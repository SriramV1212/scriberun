/**
 * Development-only token usage for a run. Rendered only when the server reports that development
 * metrics are enabled, so normal users never see it. Everything here is a count measured from
 * Claude Code's local transcript (no conversation content), and anything that is an estimate or an
 * incomplete measurement is labelled as such.
 */
import { Badge, Section } from "./ui";
import type { RunDetail, RunUsage, UsageNote } from "./types";

const NOTE_TEXT: Record<UsageNote, string> = {
  transcript_unavailable: "The transcript could not be read.",
  offset_unavailable:
    "The transcript position at prompt time was unknown, so the prompt was located by its id.",
  prompt_boundary_guessed:
    "The prompt could not be located exactly; the latest prompt in the transcript was used.",
  read_truncated: "Reading stopped at a size or time limit, so later messages may be missing.",
  unparseable_lines: "Some transcript lines could not be read and were skipped.",
  usage_without_message_id:
    "Some usage records had no message id, so they could not be deduplicated and were skipped.",
  subagents_used: "Subagents were used; their token usage is not included.",
};

const n = (value: number) => value.toLocaleString();

function Figures({ usage }: { usage: RunUsage }) {
  const { tokens } = usage;
  const rows: [string, number, string][] = [
    ["Input (fresh)", tokens.input, "Uncached input tokens"],
    ["Cache creation", tokens.cache_creation, "Tokens written to the prompt cache"],
    ["Cache read", tokens.cache_read, "Tokens re-read from the prompt cache"],
    ["Output", tokens.output, "Tokens the model wrote"],
  ];
  return (
    <dl className="usage__figures">
      {rows.map(([label, value, hint]) => (
        <div key={label} title={hint}>
          <dt>{label}</dt>
          <dd>{n(value)}</dd>
        </div>
      ))}
      <div title="Distinct model responses in this run">
        <dt>Model turns</dt>
        <dd>{n(usage.model_turns)}</dd>
      </div>
    </dl>
  );
}

function ReportCost({ usage }: { usage: RunUsage }) {
  const report = usage.report;
  if (!report) {
    return <p className="muted">No record_run call was made in this run.</p>;
  }
  const share = usage.tokens.output > 0 ? (report.estimated_tokens / usage.tokens.output) * 100 : null;
  return (
    <div className="usage__report">
      <p className="usage__report-title">
        record_run report <Badge tone="neutral">Estimate</Badge>
      </p>
      <p>
        About <strong>{n(report.estimated_tokens)}</strong> output tokens
        {share !== null && <> ({share.toFixed(1)}% of this run&apos;s output)</>}, estimated from the
        size of the call ({n(report.input_chars)} characters).
      </p>
      <p className="muted">
        The message that made the call wrote {n(report.message_output_tokens)} output tokens in total.
        That figure is exact but is an upper bound for the report, because the same message may also
        contain thinking or text.
        {report.calls > 1 && ` ${report.calls} calls were made; figures are summed.`}
      </p>
    </div>
  );
}

/** What the optional get_run_changes answers added to the context. Absent when not called. */
function LookupCost({ usage }: { usage: RunUsage }) {
  const lookups = usage.lookups;
  if (!lookups) return null;
  return (
    <div className="usage__report">
      <p className="usage__report-title">
        get_run_changes answers <Badge tone="neutral">Estimate</Badge>
      </p>
      <p>
        About <strong>{n(lookups.estimated_tokens)}</strong> input tokens from {n(lookups.calls)}{" "}
        {lookups.calls === 1 ? "call" : "calls"}, estimated from the size of the answers (
        {n(lookups.result_chars)} characters).
      </p>
      <p className="muted">
        Each answer enters the context once and is then re-read from the prompt cache on every later
        turn, so it is included in the cache figures above.
      </p>
    </div>
  );
}

function Completeness({ usage }: { usage: RunUsage }) {
  if (usage.completeness === "complete") return <Badge tone="ok">Measured</Badge>;
  return (
    <Badge tone="warn">
      {usage.completeness === "partial" ? "Partial measurement" : "Measurement unavailable"}
    </Badge>
  );
}

export function UsageSection({ run }: { run: RunDetail }) {
  if (!run.dev_metrics) return null; // absent unless the server enabled development metrics

  const title = "Token usage (development)";
  const usage = run.usage;
  if (!usage) {
    const message =
      run.state === "unobserved"
        ? "Measured only for runs observed by hooks."
        : run.state === "running"
          ? "Measured when the run ends."
          : "Not recorded for this run (the transcript was unavailable or collection failed). Run monitoring is unaffected.";
    return (
      <Section title={title}>
        <p className="muted">{message}</p>
      </Section>
    );
  }
  return (
    <Section
      title={title}
      hint="Counts measured from Claude Code's local transcript by development-only tooling. No conversation content is stored."
    >
      <div className="usage">
        <p className="usage__status">
          <Completeness usage={usage} />
          {usage.models.length > 0 && <span className="muted">{usage.models.join(", ")}</span>}
        </p>
        {usage.notes.length > 0 && (
          <ul className="usage__notes" aria-label="Measurement caveats">
            {usage.notes.map((note) => (
              <li key={note}>{NOTE_TEXT[note]}</li>
            ))}
          </ul>
        )}
        {usage.completeness !== "unavailable" && (
          <>
            <Figures usage={usage} />
            <ReportCost usage={usage} />
            <LookupCost usage={usage} />
          </>
        )}
        <p className="muted usage__footnote">
          Excludes subagent and side-call usage (for example other models), which is not in the main
          transcript. Tokens only: no dollar costs are calculated.
        </p>
      </div>
    </Section>
  );
}
