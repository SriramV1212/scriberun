/**
 * Where the application's data comes from, chosen once when it starts.
 *
 * The dashboard reads a run in parts (the run, its events, its files, one diff at a time), so a
 * live page can poll, load diffs lazily and follow other runs. An exported page has everything in
 * one bundle and nothing to ask. `RunSource` is that one difference: the live source calls the API
 * exactly as before, and the offline source answers from the bundle embedded in the page. The
 * components behind it are the same in both.
 */
import { createContext, useContext } from "react";
import { fetchFileDiff, fetchRun, fetchRunEvents, fetchRunFiles, fetchRuns } from "./api";
import { embeddedBundle } from "./embed";
import type { EventList, ExportInfo, FileDiff, FileList, RunBundle, RunDetail, RunSummary } from "./types";

export interface RunSource {
  /** "live" talks to the local API; "offline" is a saved copy that never changes or connects. */
  readonly kind: "live" | "offline";
  /** What the exporter left out and when it was made; null for the live source. */
  readonly export: ExportInfo | null;
  /** The only run an offline source holds; null for the live source. */
  readonly runId: string | null;
  fetchRuns(signal?: AbortSignal): Promise<RunSummary[]>;
  fetchRun(id: string, signal?: AbortSignal): Promise<RunDetail>;
  fetchRunEvents(id: string, signal?: AbortSignal): Promise<EventList>;
  fetchRunFiles(id: string, signal?: AbortSignal): Promise<FileList>;
  fetchFileDiff(id: string, path: string, signal?: AbortSignal): Promise<FileDiff>;
}

/** The dashboard's own source: the local API, one request per part. */
export const liveSource: RunSource = {
  kind: "live",
  export: null,
  runId: null,
  fetchRuns,
  fetchRun,
  fetchRunEvents,
  fetchRunFiles,
  fetchFileDiff,
};

/** A saved copy of one run, answering from its bundle without any request. */
export function createOfflineSource(bundle: RunBundle): RunSource {
  const runId = bundle.run.run_id;
  const only = <T>(id: string, value: T): Promise<T> =>
    id === runId ? Promise.resolve(value) : Promise.reject(new Error("This export holds only one run."));
  return {
    kind: "offline",
    export: bundle.export ?? null,
    runId,
    fetchRuns: () => Promise.resolve([]),
    fetchRun: (id) => only(id, bundle.run),
    fetchRunEvents: (id) => only(id, bundle.events),
    fetchRunFiles: (id) => only(id, bundle.files),
    fetchFileDiff: (id, path) => {
      const stored = bundle.diffs[path];
      if (stored) return only(id, stored);
      // Like the API: a changed file whose diff is not stored answers with an empty diff.
      const file = bundle.files.files.find((f) => f.path === path);
      if (!file) return Promise.reject(new Error("No change to this file is in the export."));
      const { change_type, content, additions, deletions, diff_truncated, updated_at } = file;
      return only(id, { path, change_type, content, diff: null, additions, deletions, diff_truncated, updated_at });
    },
  };
}

/** The source for this page: the embedded bundle when the page is an export, else the live API. */
export function startupSource(doc: Document = document): RunSource {
  const bundle = embeddedBundle(doc);
  return bundle ? createOfflineSource(bundle) : liveSource;
}

const RunSourceContext = createContext<RunSource>(liveSource);
export const RunSourceProvider = RunSourceContext.Provider;

export const useRunSource = () => useContext(RunSourceContext);

/** What the exporter left out, or null on the live dashboard. */
export const useExportInfo = (): ExportInfo | null => useRunSource().export;
