/**
 * Export a run as a file. One small dialog: what to include (the agent's analysis, and the
 * activity log with shell commands and local paths), a warning about what the file contains, the
 * size, and Download. The run is read once, when the dialog opens, in one consistent snapshot
 * (the bundle); changing an option rebuilds the file from it without another request. The file is
 * made on this machine and nothing is uploaded.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { fetchRunBundle } from "./api";
import { downloadText } from "./download";
import { applyExportOptions, DEFAULT_EXPORT_OPTIONS, estimateSize, exportFileName } from "./exporting";
import { toMarkdown } from "./exportMarkdown";
import { runTitleOf } from "./format";
import { useModal } from "./hooks";
import { Notice } from "./ui";
import type { ExportOptions, RunBundle } from "./types";

type Loaded = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; bundle: RunBundle; readAt: string };

function Option({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint: string;
}) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span className="check__text">
        <span className="check__label">{label}</span>
        <span className="check__hint">{hint}</span>
      </span>
    </label>
  );
}

const kilobytes = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export function ExportDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useModal(panel, onClose);
  const [options, setOptions] = useState<ExportOptions>(DEFAULT_EXPORT_OPTIONS);
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetchRunBundle(runId, controller.signal).then(
      (bundle) => setLoaded({ status: "ready", bundle, readAt: new Date().toISOString() }),
      (error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ status: "error", message: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => controller.abort();
  }, [runId]);

  const prepared = useMemo(() => {
    if (loaded.status !== "ready") return null;
    const bundle = applyExportOptions(loaded.bundle, options, loaded.readAt);
    const title = runTitleOf({ title: bundle.run.report?.title, summary: bundle.run.summary, prompt: bundle.run.prompt }).title;
    const text = toMarkdown(bundle);
    return { text, fileName: exportFileName(bundle, title, "md"), size: estimateSize(text) };
  }, [loaded, options]);

  return (
    <div className="details-layer details-layer--centered">
      <div className="details-backdrop" onClick={onClose} aria-hidden="true" />
      <div className="export" role="dialog" aria-modal="true" aria-labelledby="export-heading" tabIndex={-1} ref={panel}>
        <header className="export__head">
          <h2 id="export-heading" className="details__heading">
            Export this run
          </h2>
          <button type="button" className="details__close" onClick={onClose} aria-label="Close (Escape)" title="Close (Escape)">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </header>
        <div className="export__body">
          <p className="export__lead">
            A Markdown file of this run for another model or coding agent: the prompt, the changes with their diffs, and test results. It is
            made on this machine from the stored run; nothing is uploaded.
          </p>
          <fieldset className="export__options">
            <legend className="sr-only">What to include</legend>
            <Option
              checked={options.analysis}
              onChange={(analysis) => setOptions({ ...options, analysis })}
              label="Include the agent's analysis"
              hint="Its summary, explanations, groupings, impacts and priorities. Turn this off to export only what ScribeRun observed, so a reviewer judges the changes without the agent's account."
            />
            <Option
              checked={options.activity}
              onChange={(activity) => setOptions({ ...options, activity })}
              label="Include the activity log, shell commands and local paths"
              hint="What the agent ran and where the repository is on this machine. Test results are listed either way."
            />
          </fieldset>
          <Notice tone="warn">
            The file contains your prompt and the captured diffs of the changed files. Your prompt, the diffs and the agent's analysis are
            copied as they are, so they can contain sensitive code, credentials, commands or local paths whichever options you choose.
            ScribeRun leaves out only the files it recognises as sensitive (such as .env). Review the file before you share it.
          </Notice>
          {loaded.status === "error" && (
            <Notice tone="error" role="alert">
              Cannot prepare the export: {loaded.message}
            </Notice>
          )}
        </div>
        <footer className="export__foot">
          <span className="export__size" role="status">
            {loaded.status === "loading"
              ? "Preparing…"
              : prepared
                ? `About ${kilobytes(prepared.size.bytes)}, roughly ${prepared.size.tokens.toLocaleString("en-US")} tokens`
                : ""}
          </span>
          <span className="export__actions">
            <button type="button" className="export__cancel" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="export__go"
              disabled={!prepared}
              onClick={() => {
                if (!prepared) return;
                downloadText(prepared.fileName, prepared.text, "text/markdown;charset=utf-8");
                onClose();
              }}
            >
              Download Markdown
            </button>
          </span>
        </footer>
      </div>
    </div>
  );
}
