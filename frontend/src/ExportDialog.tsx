/**
 * Export a run as a file. One small dialog: the format, what to include (the agent's analysis, and
 * the activity log with shell commands and local paths), a warning about what the file contains,
 * the size, and Download. The run is read once, when the dialog opens, in one consistent snapshot
 * (the bundle); changing an option or the format rebuilds the file from it without another request
 * for the run. The interactive HTML format also needs the viewer page, fetched once from the
 * dashboard's own files when it is first chosen. The file is made on this machine and nothing is
 * uploaded.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { fetchRunBundle } from "./api";
import { downloadText } from "./download";
import { embedBundle, hasDataElement } from "./embed";
import { applyExportOptions, DEFAULT_EXPORT_OPTIONS, estimateSize, exportFileName } from "./exporting";
import { toMarkdown } from "./exportMarkdown";
import { runTitleOf } from "./format";
import { useModal } from "./hooks";
import { Notice } from "./ui";
import type { ExportOptions, RunBundle } from "./types";

type Format = "markdown" | "html";

const FORMATS: Record<Format, { label: string; extension: string; mime: string; lead: string; button: string }> = {
  markdown: {
    label: "Markdown",
    extension: "md",
    mime: "text/markdown;charset=utf-8",
    lead: "A Markdown file of this run for another model or coding agent: the prompt, the changes with their diffs, and test results. It is made on this machine from the stored run; nothing is uploaded.",
    button: "Download Markdown",
  },
  html: {
    label: "Interactive HTML",
    extension: "html",
    mime: "text/html;charset=utf-8",
    lead: "One HTML file of this run for another developer. It opens in any browser without ScribeRun or a network, with the same Overview and Files as here, read-only. It is made on this machine from the stored run; nothing is uploaded.",
    button: "Download HTML",
  },
};

type Loaded = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; bundle: RunBundle; readAt: string };
type Template = { status: "idle" | "loading" } | { status: "error"; message: string } | { status: "ready"; text: string };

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
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function ExportDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useModal(panel, onClose);
  const [format, setFormat] = useState<Format>("markdown");
  const [options, setOptions] = useState<ExportOptions>(DEFAULT_EXPORT_OPTIONS);
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [template, setTemplate] = useState<Template>({ status: "idle" });

  useEffect(() => {
    const controller = new AbortController();
    fetchRunBundle(runId, controller.signal).then(
      (bundle) => setLoaded({ status: "ready", bundle, readAt: new Date().toISOString() }),
      (error: unknown) => {
        if (!controller.signal.aborted) setLoaded({ status: "error", message: message(error) });
      },
    );
    return () => controller.abort();
  }, [runId]);

  // The viewer page is needed only for HTML, and only once. The request is stopped only when the
  // dialog closes: choosing another format or option meanwhile must not cancel it.
  const viewerRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    if (format !== "html" || viewerRequest.current) return;
    const controller = new AbortController();
    viewerRequest.current = controller;
    setTemplate({ status: "loading" });
    fetch("viewer.html", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`viewer.html returned HTTP ${response.status}`);
        const text = await response.text();
        if (!hasDataElement(text)) throw new Error("viewer.html is not the built export viewer (run npm run build)");
        setTemplate({ status: "ready", text });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setTemplate({ status: "error", message: message(error) });
      });
  }, [format]);
  useEffect(() => () => viewerRequest.current?.abort(), []);

  const prepared = useMemo(() => {
    if (loaded.status !== "ready") return null;
    const bundle = applyExportOptions(loaded.bundle, options, loaded.readAt);
    const title = runTitleOf({ title: bundle.run.report?.title, summary: bundle.run.summary, prompt: bundle.run.prompt }).title;
    let text: string;
    if (format === "markdown") text = toMarkdown(bundle);
    else if (template.status === "ready") text = embedBundle(template.text, bundle);
    else return null;
    return { text, fileName: exportFileName(bundle, title, FORMATS[format].extension), size: estimateSize(text) };
  }, [loaded, options, format, template]);

  const failure = loaded.status === "error" ? loaded.message : format === "html" && template.status === "error" ? template.message : null;
  const waiting = loaded.status === "loading" || (format === "html" && (template.status === "idle" || template.status === "loading"));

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
          <div className="export__format">
            <div className="segmented" role="group" aria-label="File format">
              {(Object.keys(FORMATS) as Format[]).map((id) => (
                <button key={id} type="button" aria-pressed={format === id} onClick={() => setFormat(id)}>
                  {FORMATS[id].label}
                </button>
              ))}
            </div>
          </div>
          <p className="export__lead">{FORMATS[format].lead}</p>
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
          {failure && (
            <Notice tone="error" role="alert">
              Cannot prepare the export: {failure}
            </Notice>
          )}
        </div>
        <footer className="export__foot">
          <span className="export__size" role="status">
            {waiting && !failure
              ? "Preparing…"
              : prepared
                ? format === "markdown"
                  ? `About ${kilobytes(prepared.size.bytes)}, roughly ${prepared.size.tokens.toLocaleString("en-US")} tokens`
                  : `About ${kilobytes(prepared.size.bytes)}`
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
                downloadText(prepared.fileName, prepared.text, FORMATS[format].mime);
                onClose();
              }}
            >
              {FORMATS[format].button}
            </button>
          </span>
        </footer>
      </div>
    </div>
  );
}
