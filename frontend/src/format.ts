import type { ImpactCategory, NodeStatus } from "./types";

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

const TITLE_MAX = 140;

/**
 * Derive a short page title from the report summary: its first sentence, shortened at a word
 * boundary. The report has no separate task title, so nothing here is invented.
 */
export function titleFromSummary(summary: string): string {
  const firstLine = summary.trim().split(/\r?\n/)[0] ?? "";
  const sentence = /^.*?[.!?](?=\s|$)/.exec(firstLine)?.[0] ?? firstLine;
  if (sentence.length <= TITLE_MAX) return sentence;
  const cut = sentence.slice(0, TITLE_MAX);
  const atWord = cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).trimEnd();
  return `${atWord}…`;
}

/**
 * The summary without the sentence already used as the page title, so it is not read twice.
 * A shortened title (ending in "…") did not show the whole sentence, so the summary is kept whole.
 */
export function summaryAfterTitle(summary: string): string {
  const text = summary.trim();
  const title = titleFromSummary(text);
  if (title.endsWith("…") || !text.startsWith(title)) return text;
  return text.slice(title.length).trim();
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

/** A component's status in this run, as the agent reported it. */
export const NODE_STATUS_LABELS: Record<NodeStatus, string> = {
  added: "New",
  changed: "Changed",
  removed: "Removed",
  unchanged: "Unchanged",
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
