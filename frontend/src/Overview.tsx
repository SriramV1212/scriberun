/**
 * Overview: where to start with a run, read top to bottom in a few seconds. What was achieved
 * (Summary), which parts of the system it touches and where (System impact), what the developer
 * has to do (Next steps), what to know before relying on it (Caveats and limitations) and every
 * file that changed, each opening in Files, where the implementation is explained. Sections with
 * nothing to say are not shown. While a run is live, its latest activity sits under the summary.
 * Tests sit in the header as one compact status; the prompt, activity, test commands, run details
 * and the raw report are in the Details panel.
 *
 * Most of this page is the agent's report; lines ScribeRun recorded itself are marked Observed.
 */
import { useMemo } from "react";
import { ActivityList } from "./Activity";
import { Caveats } from "./Caveats";
import { caveatsOf } from "./Checks";
import { RichText } from "./FileExplain";
import { NextSteps } from "./NextSteps";
import { Section } from "./Section";
import { SystemImpact } from "./SystemImpact";
import { CHANGE_LABELS, runTitleOf } from "./format";
import { behaviorsOf, requiredActions, summaryPoints, type ObservedChecks, type ReportIndex } from "./report";
import { runHref, useLinkHandler } from "./route";
import { useRunSource } from "./source";
import { InfoTip, LineCounts, Notice, ObservedMark, PathText } from "./ui";
import type { ChangedFile, EventList, RunDetail } from "./types";

const LATEST_EVENTS = 6;

// -------------------------------------------------------------------------------------------------
// Summary
// -------------------------------------------------------------------------------------------------

function Summary({ run }: { run: RunDetail }) {
  const report = run.report!;
  // What the title already says is not repeated here. A title cut in the middle of a sentence
  // leaves a fragment that means nothing alone, so the whole summary is shown instead.
  const { rest } = runTitleOf({ title: report.title, summary: report.summary });
  const points = summaryPoints(rest.startsWith("…") ? report.summary : rest);
  // A one-sentence summary is already the title: nothing more to say here.
  if (points.length === 0) return null;
  return (
    <Section
      labelledBy="summary-title"
      title="Summary"
      aside={
        <InfoTip label="Where this comes from">
          The summary, impact and caveats are the agent's own report, written at the end of the run. Anything marked{" "}
          <ObservedMark /> was recorded independently by ScribeRun's hooks.
        </InfoTip>
      }
    >
      {points.length > 1 ? (
        <ul className="points points--lead">
          {points.map((point, i) => (
            <li key={i}>
              <RichText text={point} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="summary__text">
          <RichText text={points[0]} />
        </p>
      )}
    </Section>
  );
}

// -------------------------------------------------------------------------------------------------
// Changed files
// -------------------------------------------------------------------------------------------------

/**
 * Every file the run changed, with what ScribeRun observed (added, modified or deleted, and the
 * line counts) and the agent's one line on what changed in it. A file the agent said nothing
 * about says so; its responsibility is never put in the place of a description of the change.
 */
function ChangedFiles({ run, files }: { run: RunDetail; files: ChangedFile[] | null }) {
  const onClick = useLinkHandler();
  const notes = new Map((run.report?.file_notes ?? []).map((note) => [note.path, note]));
  const list = files ?? [];
  if (list.length === 0) return null;
  return (
    <Section labelledBy="files-title" title="Changed files" count={`${list.length} ${list.length === 1 ? "file" : "files"}`}>
      <ul className="change-list">
        {list.map((file) => {
          const change = notes.get(file.path)?.change;
          return (
            <li key={file.path}>
              <a className="change-row" href={runHref(run.run_id, "files", { file: file.path })} onClick={onClick}>
                <span className={`change-row__status change-row__status--${file.change_type}`}>{CHANGE_LABELS[file.change_type]}</span>
                <span className="change-row__path">
                  <PathText path={file.path} />
                </span>
                <span className={`change-row__note${change ? "" : " change-row__note--none"}`}>
                  {change ? <RichText text={change} /> : "No explanation of what changed"}
                </span>
                {file.content === "text" ? <LineCounts additions={file.additions} deletions={file.deletions} /> : <span />}
              </a>
            </li>
          );
        })}
      </ul>
    </Section>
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
  checks,
}: {
  run: RunDetail;
  index: ReportIndex;
  files: ChangedFile[] | null;
  events: EventList | null;
  checks: ObservedChecks;
}) {
  const onLink = useLinkHandler();
  const report = run.report;
  const source = useRunSource();
  const left = source.export && !source.export.options.analysis;
  const live = run.state === "running" && source.kind === "live";
  const latest = (events?.events ?? []).slice(-LATEST_EVENTS);
  const behaviors = useMemo(() => behaviorsOf(report, index), [report, index]);
  // Which files this run changed; unknown until the list loads, and meaningless without hooks.
  const changed = useMemo(
    () => (files && run.state !== "unobserved" ? new Set(files.map((file) => file.path)) : null),
    [files, run.state],
  );

  return (
    <div className="dashboard">
      {report ? (
        <Summary run={run} />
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

      {live && latest.length > 0 && (
        <Section labelledBy="latest-title" title="Latest activity" aside={<ObservedMark />}>
          <ActivityList events={latest} label="Latest tool activity" />
        </Section>
      )}

      <SystemImpact run={run} index={index} behaviors={behaviors} changed={changed} />
      <NextSteps steps={requiredActions(report)} />
      <Caveats items={caveatsOf(run, checks)} />
      <ChangedFiles run={run} files={files} />
    </div>
  );
}
