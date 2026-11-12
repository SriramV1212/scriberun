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

const STATUS_LABELS: Record<string, string> = {
  completed: "Completed",
  incomplete: "Incomplete",
  failed: "Failed",
  unknown: "Unknown",
};

export function statusLabel(status: string | null): string {
  return (status && STATUS_LABELS[status]) || "Unknown";
}
