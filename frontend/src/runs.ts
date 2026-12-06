/**
 * The run list's search, repository filter and sort, as pure functions so they can be tested
 * without rendering. Search covers what a run can be recognised by: its title, summary, prompt
 * and repository.
 */
import { runTitleOf } from "./format";
import type { RunSummary } from "./types";

export const SORTS = [
  { id: "newest", label: "Recently updated" },
  { id: "oldest", label: "Least recently updated" },
  { id: "most-files", label: "Most files changed" },
  { id: "fewest-files", label: "Fewest files changed" },
] as const;
export type Sort = (typeof SORTS)[number]["id"];

export function parseSort(value: string | undefined): Sort {
  return SORTS.some((sort) => sort.id === value) ? (value as Sort) : "newest";
}

export interface Repo {
  id: string;
  name: string;
  path: string;
  count: number;
}

/** The repositories that have runs, most runs first, then by name. */
export function repositoriesOf(runs: RunSummary[]): Repo[] {
  const byId = new Map<string, Repo>();
  for (const run of runs) {
    const id = String(run.repository.id);
    const repo = byId.get(id);
    if (repo) repo.count += 1;
    else byId.set(id, { id, name: run.repository.name, path: run.repository.path, count: 1 });
  }
  return [...byId.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

function haystack(run: RunSummary): string {
  const { title } = runTitleOf({ title: run.title, summary: run.summary, prompt: run.prompt_excerpt });
  return [title, run.summary, run.prompt_excerpt, run.repository.name].filter(Boolean).join("\n").toLowerCase();
}

/** Every word of the query must appear somewhere in the run's text; case is ignored. */
export function matchesQuery(run: RunSummary, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = haystack(run);
  return words.every((word) => text.includes(word));
}

/** Runs sort and show by when they were last updated (activity or report). */
const time = (run: RunSummary) => new Date(run.updated_at || run.created_at).getTime() || 0;

export function sortRuns(runs: RunSummary[], sort: Sort): RunSummary[] {
  const newest = (a: RunSummary, b: RunSummary) => time(b) - time(a);
  const compare: Record<Sort, (a: RunSummary, b: RunSummary) => number> = {
    newest,
    oldest: (a, b) => time(a) - time(b),
    // Ties (for example several one-file runs) keep the newest first.
    "most-files": (a, b) => b.files_changed - a.files_changed || newest(a, b),
    "fewest-files": (a, b) => a.files_changed - b.files_changed || newest(a, b),
  };
  return [...runs].sort(compare[sort]);
}

export function selectRuns(runs: RunSummary[], options: { query: string; repo: string | null; sort: Sort }): RunSummary[] {
  const shown = runs.filter(
    (run) => (!options.repo || String(run.repository.id) === options.repo) && matchesQuery(run, options.query),
  );
  return sortRuns(shown, options.sort);
}
