import type { ImpactCategory } from "./types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Full local date and time, e.g. "Nov 11, 2026, 9:34 PM". */
export function formatAbsolute(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Compact relative time for recent events; older ones fall back to a short date. */
export function formatRelative(iso: string, now: number = Date.now()): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const diff = now - then;
  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} h ago`;
  if (diff < 7 * DAY) return `${Math.floor(diff / DAY)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
}

const TITLE_MAX = 90;
/** A clause may run a little past TITLE_MAX before cutting mid-clause is the better choice. */
const CLAUSE_MAX = 110;
/** Strong breaks first (a colon, semicolon or dash), then a comma after a longer clause. */
const CLAUSE_BREAKS = [
  { pattern: /: /g, min: 12 },
  { pattern: /; /g, min: 12 },
  { pattern: / [—–] /g, min: 12 },
  { pattern: /, /g, min: 40 },
];

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Prompts can start with markup (pasted-content tags, Markdown headings); a title skips it. */
function plainText(text: string): string {
  return text
    .replace(/<\/?[a-zA-Z][\w-]*(?:\s[^>]*)?>/g, " ")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Whether a position is inside parentheses, where a comma separates list items, not clauses. */
function inParentheses(text: string, at: number): boolean {
  let depth = 0;
  for (const char of text.slice(0, at)) {
    if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
  }
  return depth > 0;
}

function firstClause(sentence: string): { at: number; length: number } | null {
  for (const { pattern, min } of CLAUSE_BREAKS) {
    for (const match of sentence.matchAll(pattern)) {
      if (match.index > CLAUSE_MAX) break;
      if (match.index >= min && !inParentheses(sentence, match.index)) return { at: match.index, length: match[0].length };
    }
  }
  return null;
}

/**
 * A short title for a report or prompt that has none, and the text left to read after it, so the
 * same words are not shown twice. The title is the first sentence without its closing period. A
 * long sentence is cut at its first clause (a colon, semicolon, dash or comma), else at a word,
 * marked "…", and the rest then continues from the cut, also marked "…".
 */
export function splitTitle(text: string): { title: string; rest: string } {
  const whole = text.trim();
  const firstLine = whole.split(/\r?\n/).find((line) => line.trim()) ?? "";
  const start = whole.indexOf(firstLine);
  const sentence = /^.*?[.!?](?=\s|$)/.exec(firstLine)?.[0] ?? firstLine;
  const after = whole.slice(start + sentence.length).trim();
  const bare = sentence.replace(/(?<!\.)\.$/, "").trim();
  if (bare.length <= TITLE_MAX) return { title: bare, rest: after };
  const clause = firstClause(sentence);
  if (clause) {
    const remainder = capitalize(sentence.slice(clause.at + clause.length).trim());
    return { title: sentence.slice(0, clause.at).trim(), rest: [remainder, after].filter(Boolean).join(" ") };
  }
  const cut = bare.slice(0, TITLE_MAX);
  let atWord = cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).trimEnd();
  // Never end a title halfway through a parenthesis; stop before it instead.
  const open = atWord.lastIndexOf(" (");
  if (inParentheses(sentence, atWord.length) && open >= 40) atWord = atWord.slice(0, open);
  atWord = atWord.replace(/[,;:]$/, "");
  const remainder = sentence.slice(atWord.length).trim();
  return { title: `${atWord}…`, rest: [`…${remainder}`, after].filter(Boolean).join(" ") };
}

export function titleFromSummary(summary: string): string {
  return splitTitle(summary).title;
}

/**
 * The items of a summary the agent wrote as a dashed list ("- a\n- b" or "- a. - b."), without the
 * dashes; a summary that is not a list is one item.
 */
export function bulletItems(text: string): string[] {
  return text
    .trim()
    .split(/\n+(?=[-*•]\s)|(?<=[.!?])\s+(?=[-*•]\s)/)
    .map((item) => item.trim().replace(/^[-*•]\s+/, ""))
    .filter(Boolean);
}

/** A summary on one line, for a snippet: a dashed list reads as sentences, not as dashes. */
export const withoutBullets = (text: string) => bulletItems(text).join(" ");

/** The summary without what the title already says. */
export function summaryAfterTitle(summary: string): string {
  return splitTitle(summary).rest;
}

/** Where a run's title comes from: the report's own title, its summary, or the prompt. */
export type TitleSource = "report" | "summary" | "prompt" | "none";

export interface RunTitle {
  title: string;
  source: TitleSource;
  /** Text to show under or after the title without repeating it. */
  rest: string;
}

/**
 * The run's title. Newer reports name the task themselves; older ones are titled from their
 * summary, and runs without a report from the observed prompt. Nothing is invented.
 */
export function runTitleOf(run: { title?: string | null; summary: string | null; prompt?: string | null }): RunTitle {
  if (run.title?.trim()) return { title: run.title.trim(), source: "report", rest: run.summary?.trim() ?? "" };
  if (run.summary?.trim()) return { ...splitTitle(run.summary), source: "summary" };
  const prompt = run.prompt ? plainText(run.prompt) : "";
  if (prompt) return { ...splitTitle(prompt), source: "prompt" };
  return { title: "Untitled run", source: "none", rest: "" };
}

const STATUS_LABELS: Record<string, string> = {
  completed: "Completed",
  incomplete: "Incomplete",
  failed: "Failed",
  unknown: "Unknown",
};

export function statusLabel(status: string | null): string {
  return (status && STATUS_LABELS[status]) || "Unknown";
}

/** Clock time with seconds, for activity entries. */
export function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString(undefined, { timeStyle: "medium" });
}

/** Elapsed time between two ISO timestamps, e.g. "42 s" or "3 min 5 s". */
export function formatDuration(fromIso: string, toIso: string): string {
  const ms = new Date(toIso).getTime() - new Date(fromIso).getTime();
  if (Number.isNaN(ms) || ms < 0) return "";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const STATE_LABELS: Record<string, string> = {
  running: "Running",
  stopped: "Stopped",
  interrupted: "Interrupted",
  errored: "Errored",
  stale: "No recent activity",
  unobserved: "Report only",
};

export function stateLabel(state: string): string {
  return STATE_LABELS[state] ?? state;
}

/** What the observed state does and does not tell the reader. */
export function stateNote(state: string, stopReason: string | null): string {
  switch (state) {
    case "running":
      return "Claude Code is working. This page updates live.";
    case "stopped":
      return "Claude Code stopped responding. This does not mean the work is correct.";
    case "interrupted":
      return "The run ended without a normal stop (interrupted, superseded or the session ended).";
    case "errored":
      return `Claude Code stopped because of an error${stopReason ? ` (${stopReason})` : ""}.`;
    case "stale":
      return "No activity for over 30 minutes; the run was probably interrupted.";
    default:
      return "No activity was observed for this run.";
  }
}

export const CHANGE_LABELS = { added: "Added", modified: "Modified", deleted: "Deleted" } as const;
export const CHANGE_LETTERS = { added: "A", modified: "M", deleted: "D" } as const;

/** System impact categories (report schema 3), as a reader names them. */
export const IMPACT_LABELS: Record<ImpactCategory, string> = {
  business_logic: "Business logic",
  api: "API",
  security: "Security",
  auth: "Authentication",
  data: "Data",
  reliability: "Reliability",
  concurrency: "Concurrency",
  caching: "Caching",
  performance: "Performance",
  observability: "Observability",
  configuration: "Configuration",
  architecture: "Architecture",
};

/** Why a changed file has no diff, or null when it has (or may have) one. */
export function noDiffReason(content: string): string | null {
  switch (content) {
    case "binary":
      return "Binary file: its content is not captured.";
    case "sensitive":
      return "Possibly sensitive file: ScribeRun records that it changed but never stores its content.";
    case "oversize":
      return "This file is too large for a diff.";
    case "budget":
      return "No diff: the capture size budget was reached.";
    default:
      return null;
  }
}
