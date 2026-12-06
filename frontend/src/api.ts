import type { EventList, FileDiff, FileList, RunBundle, RunDetail, RunSummary } from "./types";

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, headers: { accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`${path} returned HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

/** The most runs the API returns in one list; search and sort work over these. */
export const RUN_LIST_LIMIT = 200;

export const fetchRuns = (signal?: AbortSignal) => getJson<RunSummary[]>(`/api/runs?limit=${RUN_LIST_LIMIT}`, signal);

export const fetchRun = (id: string, signal?: AbortSignal) =>
  getJson<RunDetail>(`/api/runs/${encodeURIComponent(id)}`, signal);

export const fetchRunEvents = (id: string, signal?: AbortSignal) =>
  getJson<EventList>(`/api/runs/${encodeURIComponent(id)}/events`, signal);

export const fetchRunFiles = (id: string, signal?: AbortSignal) =>
  getJson<FileList>(`/api/runs/${encodeURIComponent(id)}/files`, signal);

export const fetchFileDiff = (id: string, path: string, signal?: AbortSignal) =>
  getJson<FileDiff>(
    `/api/runs/${encodeURIComponent(id)}/files/diff?path=${encodeURIComponent(path)}`,
    signal,
  );

/** The whole run in one consistent read. Only exports call this; the dashboard fetches by part. */
export const fetchRunBundle = (id: string, signal?: AbortSignal) =>
  getJson<RunBundle>(`/api/runs/${encodeURIComponent(id)}/bundle`, signal);
