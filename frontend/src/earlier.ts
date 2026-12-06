/**
 * Where a file the report explains, but this run did not change, was changed before. A prompt
 * that resumes interrupted work starts a new run, so files changed under the earlier prompt
 * belong to that run. Only stored capture data is used: a file is linked to an earlier run of the
 * same session only when that run's observed changes include it. Nothing is inferred from the
 * report.
 */
import { fetchRunFiles, fetchRuns } from "./api";
import { runTitleOf } from "./format";
import type { RunDetail, RunState, RunSummary } from "./types";

/** How many earlier runs of the session are searched, newest first. */
export const EARLIER_RUNS_SEARCHED = 3;

export interface EarlierChange {
  runId: string;
  title: string;
  state: RunState;
}

/** The session's earlier runs that observed changes, newest first. */
export function earlierRunsOf(run: Pick<RunDetail, "run_id" | "session_id" | "created_at">, runs: RunSummary[]): RunSummary[] {
  if (!run.session_id) return [];
  const started = new Date(run.created_at).getTime();
  return runs
    .filter(
      (r) =>
        r.session_id === run.session_id &&
        r.run_id !== run.run_id &&
        r.state !== "unobserved" &&
        r.files_changed > 0 &&
        new Date(r.created_at).getTime() < started,
    )
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, EARLIER_RUNS_SEARCHED);
}

/** For each path, the nearest earlier run of the session whose observed changes include it. */
export async function findEarlierChanges(
  run: RunDetail,
  paths: string[],
  signal?: AbortSignal,
): Promise<Map<string, EarlierChange>> {
  const found = new Map<string, EarlierChange>();
  if (paths.length === 0 || !run.session_id) return found;
  const candidates = earlierRunsOf(run, await fetchRuns(signal));
  let remaining = new Set(paths);
  for (const candidate of candidates) {
    if (remaining.size === 0) break;
    const changed = new Set((await fetchRunFiles(candidate.run_id, signal)).files.map((file) => file.path));
    const { title } = runTitleOf({ title: candidate.title, summary: candidate.summary, prompt: candidate.prompt_excerpt });
    for (const path of remaining) {
      if (changed.has(path)) found.set(path, { runId: candidate.run_id, title, state: candidate.state });
    }
    remaining = new Set([...remaining].filter((path) => !found.has(path)));
  }
  return found;
}
