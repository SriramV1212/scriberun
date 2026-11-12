import type { RunDetail, RunSummary } from "./types";

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, headers: { accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`${path} returned HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export const fetchRuns = (signal?: AbortSignal) => getJson<RunSummary[]>("/api/runs", signal);

export const fetchRun = (id: string, signal?: AbortSignal) =>
  getJson<RunDetail>(`/api/runs/${encodeURIComponent(id)}`, signal);
