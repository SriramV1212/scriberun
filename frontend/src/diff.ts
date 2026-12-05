/** Parsing of the unified diffs ScribeRun stores, so the viewer can show line numbers and hunks. */

export interface DiffLine {
  kind: "add" | "del" | "ctx" | "meta";
  /** The line without its leading marker. */
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

export interface Hunk {
  header: string;
  /** Text after the second `@@`, usually the enclosing function. */
  context: string;
  lines: DiffLine[];
  additions: number;
  deletions: number;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/;

export function parseDiff(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  let current: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  const rows = diff.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  for (const row of rows) {
    const header = HUNK_HEADER.exec(row);
    if (header) {
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      current = { header: row, context: header[3], lines: [], additions: 0, deletions: 0 };
      hunks.push(current);
      continue;
    }
    if (!current) continue; // the "--- a/x" / "+++ b/x" preamble
    if (row.startsWith("+")) {
      current.lines.push({ kind: "add", text: row.slice(1), oldNo: null, newNo: newNo++ });
      current.additions++;
    } else if (row.startsWith("-")) {
      current.lines.push({ kind: "del", text: row.slice(1), oldNo: oldNo++, newNo: null });
      current.deletions++;
    } else if (row.startsWith("\\")) {
      current.lines.push({ kind: "meta", text: row, oldNo: null, newNo: null });
    } else {
      current.lines.push({ kind: "ctx", text: row.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return hunks;
}

// -------------------------------------------------------------------------------------------------
// Side by side
// -------------------------------------------------------------------------------------------------

/** One row of a side-by-side diff: indexes into `hunk.lines`, or null for an empty cell. */
export interface SplitRow {
  left: number | null;
  right: number | null;
}

/**
 * Pairs a hunk's lines for a side-by-side view. Unchanged lines sit on both sides; a run of
 * removed lines is paired, in order, with the run of added lines that follows it, and whichever
 * run is longer continues against empty cells.
 */
export function splitRows(hunk: Hunk): SplitRow[] {
  const rows: SplitRow[] = [];
  const lines = hunk.lines;
  let i = 0;
  while (i < lines.length) {
    const kind = lines[i].kind;
    if (kind === "ctx" || kind === "meta") {
      rows.push({ left: i, right: i });
      i++;
      continue;
    }
    const dels: number[] = [];
    const adds: number[] = [];
    while (i < lines.length && lines[i].kind === "del") dels.push(i++);
    while (i < lines.length && lines[i].kind === "add") adds.push(i++);
    for (let n = 0; n < Math.max(dels.length, adds.length); n++) {
      rows.push({ left: dels[n] ?? null, right: adds[n] ?? null });
    }
  }
  return rows;
}

// -------------------------------------------------------------------------------------------------
// Finding an explanation in the diff
// -------------------------------------------------------------------------------------------------

/** A line of the diff, as `<hunk index>:<line index>`. */
export const lineKey = (hunk: number, line: number) => `${hunk}:${line}`;

export type Location =
  /** Found in exactly one place per snippet. `by` says whether a snippet or a name matched. */
  | { status: "found"; by: "snippet" | "name"; hunks: number[]; lines: Set<string> }
  /** Matches several sections, so none is highlighted. */
  | { status: "ambiguous"; sections: number }
  | { status: "none" };

const normalize = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const isChanged = (line: DiffLine) => line.kind === "add" || line.kind === "del";

/** Lines matching `test`, grouped by hunk: changed lines only, unless `anyLine`. */
function matches(hunks: Hunk[], test: (text: string) => boolean, anyLine = false): Map<number, number[]> {
  const found = new Map<number, number[]>();
  hunks.forEach((hunk, h) =>
    hunk.lines.forEach((line, n) => {
      if ((isChanged(line) || (anyLine && line.kind === "ctx")) && test(line.text)) {
        found.set(h, [...(found.get(h) ?? []), n]);
      }
    }),
  );
  return found;
}

/**
 * Where an explanation's code is in the captured diff. Only exact text is used: snippets the
 * agent copied, matched against changed lines, then (when no snippet matches any changed line)
 * against the unchanged lines the diff shows around them, which a diff can keep even when the
 * agent moved the code; then function or class names. A snippet or name that appears in more
 * than one section is ambiguous and is not used, so nothing is highlighted unless the match is
 * unique. No line number from the agent is ever involved.
 */
export function locate(hunks: Hunk[], anchors: string[], symbols: string[]): Location {
  let ambiguous = 0;
  const lines = new Set<string>();
  const found = new Set<number>();

  for (const anyLine of [false, true]) {
    let seen = false;
    for (const anchor of anchors) {
      const needle = normalize(anchor);
      if (needle.length < 3) continue;
      const hits = matches(hunks, (text) => normalize(text).includes(needle), anyLine);
      if (hits.size > 0) seen = true;
      if (hits.size > 1) ambiguous = Math.max(ambiguous, hits.size);
      if (hits.size !== 1) continue;
      const [[h, ns]] = [...hits];
      found.add(h);
      ns.forEach((n) => lines.add(lineKey(h, n)));
    }
    if (found.size > 0) return { status: "found", by: "snippet", hunks: [...found].sort((a, b) => a - b), lines };
    // A snippet that matched changed lines, even ambiguously, is not looked for elsewhere.
    if (seen) break;
  }

  // Names the same way: changed lines and section headers first, then unchanged lines.
  for (const anyLine of [false, true]) {
    let seen = false;
    for (const symbol of symbols) {
      const name = symbol.trim().split(/[.(\s]/).filter(Boolean).pop();
      if (!name || name.length < 3) continue;
      const word = new RegExp(`(^|[^A-Za-z0-9_$])${escapeRegExp(name)}($|[^A-Za-z0-9_$])`);
      const hits = matches(hunks, (text) => word.test(text), anyLine);
      hunks.forEach((hunk, h) => {
        if (!hits.has(h) && word.test(hunk.context)) hits.set(h, []);
      });
      if (hits.size > 0) seen = true;
      if (hits.size > 1) ambiguous = Math.max(ambiguous, hits.size);
      if (hits.size !== 1) continue;
      const [[h, ns]] = [...hits];
      found.add(h);
      // A name inside the section header points at the whole section: mark its changed lines.
      const marked = ns.length > 0 ? ns : hunks[h].lines.flatMap((l, n) => (isChanged(l) ? [n] : []));
      marked.forEach((n) => lines.add(lineKey(h, n)));
    }
    if (found.size > 0) return { status: "found", by: "name", hunks: [...found].sort((a, b) => a - b), lines };
    if (seen) break;
  }
  return ambiguous > 0 ? { status: "ambiguous", sections: ambiguous } : { status: "none" };
}

/**
 * The line number a found change starts at, for a reference such as "Line 26": the first matched
 * line in diff order, numbered in the new file (the old one for a removed line). Null when the
 * change was not found in exactly one place.
 */
export function startLine(hunks: Hunk[], location: Location | null | undefined): number | null {
  if (location?.status !== "found") return null;
  const first = [...location.lines]
    .map((key) => key.split(":").map(Number) as [number, number])
    .sort(([ah, an], [bh, bn]) => ah - bh || an - bn)[0];
  if (!first) return null;
  const line = hunks[first[0]]?.lines[first[1]];
  return line ? (line.newNo ?? line.oldNo) : null;
}
