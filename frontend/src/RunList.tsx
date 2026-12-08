/**
 * Runs: every coding task ScribeRun recorded, as one aligned list. Each row names the task (the
 * report's title, or one derived from its summary or prompt), its status, its repository when
 * there is more than one, how many files changed and when. Search, repository filter and sort
 * live in the URL, so going back from a run returns to the same list.
 */
import { useMemo, useRef, type ReactNode } from "react";
import { fetchRuns, RUN_LIST_LIMIT } from "./api";
import { formatAbsolute, formatRelative, runTitleOf, withoutBullets } from "./format";
import { useDocumentTitle, useHotkeys, usePolling } from "./hooks";
import { listHref, navigate, runHref, useLinkHandler } from "./route";
import { parseSort, repositoriesOf, selectRuns, SORTS, type Sort } from "./runs";
import { Kbd, Notice, RunStatus, runStatusOf } from "./ui";
import type { RunSummary } from "./types";

const SearchIcon = () => (
  <svg className="icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true" focusable="false">
    <circle cx="7" cy="7" r="4.5" />
    <path d="m10.5 10.5 3 3" />
  </svg>
);

/** The text with every searched word marked, so the reader sees why a run matched. */
function Highlight({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0) return <>{text}</>;
  const pattern = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  const parts = text.split(pattern);
  return (
    <>
      {parts.map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : part))}
    </>
  );
}

function RunRow({ run, words, showRepo }: { run: RunSummary; words: string[]; showRepo: boolean }) {
  const onLink = useLinkHandler();
  const { title, source, rest } = runTitleOf({ title: run.title, summary: run.summary, prompt: run.prompt_excerpt });
  const status = runStatusOf(run);
  const observed = run.state !== "unobserved";
  const files = run.files_changed === 1 ? "1 file" : `${run.files_changed} files`;
  return (
    <li>
      <a className="run-row" href={runHref(run.run_id)} onClick={onLink}>
        <RunStatus status={status} className="run-row__status" />
        <span className="run-row__main">
          <span className="run-row__title" title={title}>
            {source === "prompt" && <span className="run-row__from">Prompt</span>}
            <Highlight text={title} words={words} />
          </span>
          {rest && (
            <span className="run-row__summary">
              <Highlight text={withoutBullets(rest)} words={words} />
            </span>
          )}
        </span>
        {showRepo && (
          <span className="run-row__repo" title={run.repository.path}>
            <Highlight text={run.repository.name} words={words} />
          </span>
        )}
        <span className="run-row__files" title={observed ? `${files} changed` : "No activity was observed for this run."}>
          {observed ? files : "–"}
        </span>
        <time className="run-row__time" dateTime={run.updated_at} title={`Updated ${formatAbsolute(run.updated_at)}; started ${formatAbsolute(run.created_at)}`}>
          {formatRelative(run.updated_at)}
        </time>
      </a>
    </li>
  );
}

/** A column heading that sorts the list; pressing it again reverses the order. */
function SortHeader({
  label,
  sort,
  descending,
  ascending,
  onSort,
  className,
}: {
  label: string;
  sort: Sort;
  descending: Sort;
  ascending: Sort;
  onSort: (sort: Sort) => void;
  className: string;
}) {
  const active = sort === descending || sort === ascending;
  const next = sort === descending ? ascending : descending;
  const order = !active ? "not sorted" : sort === descending ? "sorted high to low" : "sorted low to high";
  return (
    <span className={`runs-columns__cell ${className}`}>
      <button
        type="button"
        className={`runs-columns__sort${active ? " runs-columns__sort--active" : ""}`}
        onClick={() => onSort(next)}
        aria-label={`${label}, ${order}. Sort ${next === descending ? "high to low" : "low to high"}`}
        title={`Sort by ${label.toLowerCase()}`}
      >
        {label}
        <span className={`sort-arrow${active ? ` sort-arrow--${sort === descending ? "down" : "up"}` : ""}`} aria-hidden="true" />
      </button>
    </span>
  );
}

function Select({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="select">
      <span className="select__label">{label}</span>
      <span className="select__control">
        <select value={value} onChange={(event) => onChange(event.target.value)}>
          {children}
        </select>
      </span>
    </label>
  );
}

export default function RunList({ params }: { params: Record<string, string> }) {
  useDocumentTitle(null);
  const { data: runs, error } = usePolling(fetchRuns, "runs");
  const searchRef = useRef<HTMLInputElement>(null);
  const query = params.q ?? "";
  const sort = parseSort(params.sort);
  const repos = useMemo(() => repositoriesOf(runs ?? []), [runs]);
  // A filter for a repository that has no runs (any more) would hide everything silently.
  const repo = params.repo && repos.some((r) => r.id === params.repo) ? params.repo : null;
  const shown = useMemo(() => selectRuns(runs ?? [], { query, repo, sort }), [runs, query, repo, sort]);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const multiRepo = repos.length > 1;
  const filtered = Boolean(query.trim() || repo);

  const update = (next: { q?: string; sort?: Sort; repo?: string | null }) => {
    const merged = { q: query, sort, repo, ...next };
    navigate(listHref({ q: merged.q, sort: merged.sort === "newest" ? null : merged.sort, repo: merged.repo }), { replace: true });
  };

  const listRef = useRef<HTMLUListElement>(null);
  /** Move the focus to the next or previous run; Enter then opens it, as with any link. */
  const step = (by: number) => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLAnchorElement>(".run-row") ?? [])];
    if (rows.length === 0) return;
    const at = rows.indexOf(document.activeElement as HTMLAnchorElement);
    const next = at === -1 ? (by > 0 ? 0 : rows.length - 1) : Math.min(Math.max(at + by, 0), rows.length - 1);
    rows[next].focus();
    rows[next].scrollIntoView?.({ block: "nearest" });
  };
  useHotkeys({
    "/": (event) => {
      event.preventDefault();
      searchRef.current?.focus();
    },
    j: () => step(1),
    k: () => step(-1),
  });

  let body: ReactNode;
  if (!runs) {
    body = error ? (
      <Notice tone="error" role="alert">
        Cannot reach the ScribeRun API: {error}. Start it from the ScribeRun folder with{" "}
        <code>docker compose up -d</code>; this page retries on its own.
      </Notice>
    ) : (
      <p className="muted" role="status">
        Loading runs…
      </p>
    );
  } else if (runs.length === 0) {
    body = (
      <div className="empty">
        <p className="empty__title">No runs yet</p>
        <p>
          A run appears here when ScribeRun observes file changes in a repository set up with <code>scriberun init</code>,
          or when Claude Code calls <code>record_run</code>.
        </p>
      </div>
    );
  } else if (shown.length === 0) {
    body = (
      <div className="empty empty--compact" role="status">
        <p className="empty__title">{query.trim() ? `No runs match “${query.trim()}”` : "No runs in this repository"}</p>
        <p>Search looks at run titles, summaries, prompts and repository names.</p>
        <button type="button" className="text-button text-button--accent" onClick={() => update({ q: "", repo: null })}>
          Clear search{repo ? " and repository" : ""}
        </button>
      </div>
    );
  } else {
    body = (
      <div className={`run-table${multiRepo ? " run-list--repos" : ""}`}>
        <div className="runs-columns run-row">
          <span className="runs-columns__cell run-row__status">Status</span>
          <span className="runs-columns__cell run-row__main">Run</span>
          {multiRepo && <span className="runs-columns__cell run-row__repo">Repository</span>}
          <SortHeader label="Files changed" sort={sort} descending="most-files" ascending="fewest-files" onSort={(next) => update({ sort: next })} className="run-row__files" />
          <SortHeader label="Updated" sort={sort} descending="newest" ascending="oldest" onSort={(next) => update({ sort: next })} className="run-row__time" />
        </div>
        <ul ref={listRef} className="run-list" aria-label="Runs">
          {shown.map((run) => (
            <RunRow key={run.run_id} run={run} words={words} showRepo={multiRepo} />
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className="runs">
      <div className="page-head">
        <h1 className="page-title">Runs</h1>
        {runs && runs.length > 0 && (
          <p className="page-subtitle" aria-live="polite">
            {filtered ? `${shown.length} of ${runs.length} runs` : `${runs.length} ${runs.length === 1 ? "run" : "runs"}`}
            {runs.length >= RUN_LIST_LIMIT && ` (the latest ${RUN_LIST_LIMIT})`}. The status is the agent's own report.
          </p>
        )}
      </div>

      {runs && runs.length > 0 && (
        <div className="runs-toolbar" role="search">
          <div className="filter runs-search">
            <SearchIcon />
            <input
              ref={searchRef}
              type="search"
              aria-label="Search runs"
              aria-keyshortcuts="/"
              placeholder="Search titles, summaries, prompts"
              value={query}
              onChange={(event) => update({ q: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  if (query) update({ q: "" });
                  else event.currentTarget.blur();
                }
              }}
            />
            <span aria-hidden="true">
              <Kbd>/</Kbd>
            </span>
          </div>
          {multiRepo && (
            <Select label="Repository" value={repo ?? ""} onChange={(value) => update({ repo: value || null })}>
              <option value="">All repositories</option>
              {repos.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.count})
                </option>
              ))}
            </Select>
          )}
          <Select label="Sort" value={sort} onChange={(value) => update({ sort: parseSort(value) })}>
            {SORTS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </Select>
        </div>
      )}

      {runs && error && (
        <Notice tone="error" role="alert">
          Refresh failed: {error}
        </Notice>
      )}
      {body}
    </div>
  );
}
