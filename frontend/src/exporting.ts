/**
 * What an export keeps of a stored run.
 *
 * The API returns a run bundle with everything (see `RunBundle`). `applyExportOptions` returns a
 * bundle of the same shape with what the reader chose to leave out removed, so the data itself is
 * absent from the file, never just hidden when it is shown. Both export formats are built from the
 * result and nothing else.
 *
 * The prompt, the captured diffs and the file list are never changed or left out: they are what a
 * reviewer works from. What can be left out:
 * - the agent's analysis (the whole report, and the title, summary and outcome taken from it);
 * - the activity log, the text of shell commands, and where the repository is on this machine.
 *   The test results stay, as the exit code and the outcome without the command text.
 */
import { commandOf, testOutcomeOf } from "./tests";
import type { ExportOptions, RunBundle } from "./types";

/** The agent's analysis is included and the activity log is not. */
export const DEFAULT_EXPORT_OPTIONS: ExportOptions = { analysis: true, activity: false };

/** Stands in for a test command's text when shell commands are left out. */
export const COMMAND_OMITTED = "(command not included in this export)";

export function applyExportOptions(bundle: RunBundle, options: ExportOptions, exportedAt: string): RunBundle {
  let run = bundle.run;
  if (!options.analysis) {
    run = { ...run, report: null, title: null, summary: null, task_status: null };
  }
  let events = bundle.events;
  if (!options.activity) {
    run = { ...run, repository: { ...run.repository, path: "" } };
    // Work out what each test command showed while its text is still here, then drop the text.
    const numbers = new Map<string, number>();
    events = {
      total: bundle.events.total,
      events: bundle.events.events.flatMap((event) => {
        const outcome = testOutcomeOf(event);
        if (!outcome) return [];
        const key = commandOf(event);
        if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
        return [
          {
            ...event,
            summary: COMMAND_OMITTED,
            detail: { exit_code: event.detail.exit_code, duration_ms: event.detail.duration_ms, test_run: true, redacted: { outcome, command: numbers.get(key)! } },
          },
        ];
      }),
    };
  }
  return { ...bundle, run, events, export: { exported_at: exportedAt, options: { ...options } } };
}

/** The file name for a download: tool, repository, a short title and the run's first id digits. */
export function exportFileName(bundle: RunBundle, title: string, extension: string): string {
  const slug = (text: string, max: number) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, max)
      .replace(/-+$/, "");
  const parts = ["scriberun", slug(bundle.run.repository.name, 30), slug(title, 40), bundle.run.run_id.slice(0, 8)];
  return `${parts.filter(Boolean).join("-")}.${extension}`;
}

/** A rough size for the dialog: bytes of text and tokens at about four characters each. */
export function estimateSize(text: string): { bytes: number; tokens: number } {
  const bytes = new TextEncoder().encode(text).length;
  return { bytes, tokens: Math.round(text.length / 4) };
}
