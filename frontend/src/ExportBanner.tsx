/**
 * The first thing on a saved copy: that it is a copy, when it was made, that it does not update,
 * and what the exporter left out, so a missing explanation or log is never mistaken for a missing
 * report or an idle run.
 */
import { formatAbsolute } from "./format";
import type { ExportInfo, RunDetail } from "./types";

export function ExportBanner({ info, run }: { info: ExportInfo; run: RunDetail }) {
  const leftOut = [
    !info.options.analysis && "the agent's analysis",
    !info.options.activity && "the activity log, shell commands and local paths",
  ].filter(Boolean);
  return (
    <section className="export-banner" aria-label="About this export">
      <p className="export-banner__lead">
        <span className="export-banner__tag">Saved copy</span>
        Exported <time dateTime={info.exported_at}>{formatAbsolute(info.exported_at)}</time>. It is a snapshot: it does not update and it
        holds only this run.
        {run.state === "running" && " The run was still in progress when it was exported."}
      </p>
      {leftOut.length > 0 && <p className="export-banner__left">Left out of this export: {leftOut.join("; ")}.</p>}
    </section>
  );
}
