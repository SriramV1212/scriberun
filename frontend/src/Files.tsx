/**
 * Files: the files this run changed, as ScribeRun observed them, in the sidebar as a folder tree,
 * and the selected file across the page. Every observed file is listed whether or not the agent
 * explained it, and only these are counted and stepped through with j and k. Files the report
 * explains without a change captured in this run (for example work from an interrupted earlier
 * prompt), and unchanged files it read for context, sit in their own collapsed groups. A file
 * reads top to bottom: its name, path and observed change, the agent's explanation
 * (responsibility, what changed, why, then each logic change linked to its lines), then the
 * captured diff at full width. A claim is never presented as a captured change.
 */
import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";
import { lineKey, locate, parseDiff, splitRows, startLine, type Hunk, type Location } from "./diff";
import { languageOf, tokenizeLines, type Token } from "./highlight";
import { ContextExplain, FileExplain, initiallyOpen, NoExplanation } from "./FileExplain";
import { CHANGE_LABELS, CHANGE_LETTERS, noDiffReason } from "./format";
import { useHotkeys, useMediaQuery, usePolling } from "./hooks";
import {
  behaviorsOf,
  explainedChanges,
  fileEntries,
  groupEntries,
  hasGroups,
  pathsForChange,
  pathsOfNode,
  reportedPaths,
  UNGROUPED,
  type FileEntry,
  type ReportIndex,
} from "./report";
import { navigate, runHref, useLinkHandler, type Route } from "./route";
import { useRunSource } from "./source";
import { findEarlierChanges, type EarlierChange } from "./earlier";
import { InfoTip, Kbd, LineCounts, Notice } from "./ui";
import type { ChangedFile, ContextFile, FileList, RunDetail } from "./types";

// -------------------------------------------------------------------------------------------------
// Folder tree
// -------------------------------------------------------------------------------------------------

export interface DirNode<T extends { path: string }> {
  name: string;
  path: string;
  dirs: DirNode<T>[];
  files: T[];
}

export function buildTree<T extends { path: string }>(files: T[]): DirNode<T> {
  const root: DirNode<T> = { name: "", path: "", dirs: [], files: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      const path = node.path ? `${node.path}/${part}` : part;
      let child = node.dirs.find((d) => d.name === part);
      if (!child) {
        child = { name: part, path, dirs: [], files: [] };
        node.dirs.push(child);
      }
      node = child;
    }
    node.files.push(file);
  }
  const sort = (node: DirNode<T>) => {
    node.dirs.sort((a, b) => a.name.localeCompare(b.name));
    node.files.sort((a, b) => a.path.localeCompare(b.path));
    node.dirs.forEach(sort);
  };
  sort(root);
  return root;
}

/** Files in the order the tree displays them: directories first, then files, recursively. */
export function flattenTree<T extends { path: string }>(node: DirNode<T>): T[] {
  return [...node.dirs.flatMap(flattenTree), ...node.files];
}

// -------------------------------------------------------------------------------------------------
// File list rows
// -------------------------------------------------------------------------------------------------

/** How a file without a captured change is described: in an observed run, or a report-only run. */
const NOT_CHANGED = "Not changed in this run";
const NOT_OBSERVED = "Not observed";

function FileStatus({ file, noneLabel }: { file: ChangedFile | null; noneLabel: string }) {
  if (!file) {
    return (
      <span className="file-status file-status--none">
        <span aria-hidden="true">·</span>
        <span className="sr-only">{noneLabel}</span>
      </span>
    );
  }
  return (
    <span className={`file-status file-status--${file.change_type}`}>
      <span aria-hidden="true">{CHANGE_LETTERS[file.change_type]}</span>
      <span className="sr-only">{CHANGE_LABELS[file.change_type]}</span>
    </span>
  );
}

/** The folder a file sits in, by name only: the full path would be cut to its first folder. */
const parentName = (path: string) => path.split("/").slice(-2, -1)[0] ?? "";

function SelectableRow({
  path,
  selected,
  onSelect,
  className,
  children,
}: {
  path: string;
  selected: boolean;
  onSelect: (path: string) => void;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  return (
    <li>
      <button
        ref={ref}
        type="button"
        className={`tree__file${className ? ` ${className}` : ""}`}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(path)}
        title={path}
      >
        {children}
      </button>
    </li>
  );
}

function FileRow({
  entry,
  selected,
  showDir,
  onSelect,
  noneLabel = NOT_CHANGED,
}: {
  entry: FileEntry;
  selected: boolean;
  showDir: boolean;
  onSelect: (path: string) => void;
  noneLabel?: string;
}) {
  const folder = parentName(entry.path);
  return (
    <SelectableRow path={entry.path} selected={selected} onSelect={onSelect}>
      <FileStatus file={entry.file} noneLabel={noneLabel} />{" "}
      <span className="tree__name">{entry.path.split("/").pop()}</span>{" "}
      {showDir && folder && <span className="tree__dir-hint">{folder}</span>}
      {entry.file?.content === "text" && <LineCounts additions={entry.file.additions} deletions={entry.file.deletions} />}
    </SelectableRow>
  );
}

function TreeLevel({
  node,
  collapsed,
  onToggle,
  selected,
  index,
  onSelect,
  noneLabel,
}: {
  node: DirNode<FileEntry>;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  selected: string | null;
  index: ReportIndex;
  onSelect: (path: string) => void;
  noneLabel: string;
}) {
  return (
    <>
      {node.dirs.map((dir) => {
        const closed = collapsed.has(dir.path);
        const note = index.dirByPath.get(dir.path);
        return (
          <li key={dir.path}>
            <button
              type="button"
              className="tree__dir"
              aria-expanded={!closed}
              onClick={() => onToggle(dir.path)}
              title={note ? `${note.role}${note.contribution ? ` ${note.contribution}` : ""}` : undefined}
            >
              <span className="chevron" aria-hidden="true" /> {dir.name}/
              {note && <span className="tree__dir-role">{note.role}</span>}
            </button>
            {!closed && (
              <ul className="tree__children">
                <TreeLevel
                  node={dir}
                  collapsed={collapsed}
                  onToggle={onToggle}
                  selected={selected}
                  index={index}
                  onSelect={onSelect}
                  noneLabel={noneLabel}
                />
              </ul>
            )}
          </li>
        );
      })}
      {node.files.map((entry) => (
        <FileRow key={entry.path} entry={entry} selected={entry.path === selected} showDir={false} onSelect={onSelect} noneLabel={noneLabel} />
      ))}
    </>
  );
}

// -------------------------------------------------------------------------------------------------
// Diff
// -------------------------------------------------------------------------------------------------

export type DiffLayout = "split" | "unified";

const SIGN = { add: "+", del: "-", ctx: " ", meta: "" } as const;
const LAYOUT_KEY = "scriberun:diff-layout";

function storedLayout(): DiffLayout {
  try {
    return window.localStorage.getItem(LAYOUT_KEY) === "unified" ? "unified" : "split";
  } catch {
    return "split";
  }
}

function storeLayout(layout: DiffLayout) {
  try {
    window.localStorage.setItem(LAYOUT_KEY, layout);
  } catch {
    // Remembering the choice is a convenience; without storage the default is used.
  }
}

/**
 * The lines to emphasise; `seq` changes on every request. `scroll` is false when the reader is
 * already at the code (they chose its marker), so the diff does not move under them.
 */
export interface DiffFocus {
  lines: Set<string>;
  hunks: number[];
  seq: number;
  scroll: boolean;
}

const HUNK_START = /^@@ -(\d+)(?:,\d+)? \+(\d+)/;

/** "Line 12" for a section, from the new file (the old one when the section only removes). */
export function sectionStart(hunk: Hunk): string {
  const match = HUNK_START.exec(hunk.header);
  if (!match) return hunk.header;
  return `From line ${Number(match[2]) || Number(match[1])}`;
}

function Mark({ number, onMark }: { number: number | undefined; onMark: (i: number) => void }) {
  if (number === undefined) return null;
  return (
    <button
      type="button"
      className="line__mark"
      onClick={() => onMark(number)}
      title={`Explained by change ${number + 1}`}
      aria-label={`Show explanation ${number + 1}`}
    >
      {number + 1}
    </button>
  );
}

/**
 * Syntax tokens for every line of a section, by line index. The old side (context and removed
 * lines) and the new side (context and added lines) are each read in order, so a comment or
 * string that spans lines is followed on both.
 */
export function sectionTokens(hunk: Hunk, lang: string | null): (Token[] | null)[] {
  const out: (Token[] | null)[] = hunk.lines.map(() => null);
  if (!lang) return out;
  for (const side of [["ctx", "del"], ["ctx", "add"]]) {
    const at = hunk.lines.flatMap((line, i) => (side.includes(line.kind) ? [i] : []));
    tokenizeLines(at.map((i) => hunk.lines[i].text), lang).forEach((tokens, k) => {
      // Context lines take the new side's reading, which is what the file looks like now.
      out[at[k]] = tokens;
    });
  }
  return out;
}

/** A line of code with its syntax colours; every token stays a text node. */
function Code({ text, tokens }: { text: string; tokens: Token[] | null }) {
  if (!text) return <> </>;
  if (!tokens) return <>{text}</>;
  return (
    <>
      {tokens.map((token, i) =>
        token.kind ? (
          <span key={i} className={`tok tok--${token.kind}`}>
            {token.text}
          </span>
        ) : (
          token.text
        ),
      )}
    </>
  );
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * A unified diff as sections with line numbers, side by side or inline. A section that only adds
 * or only removes lines is always inline, since one side would be empty. Every line is a text
 * node: file contents are never parsed as HTML. Explained lines carry a numbered marker that
 * opens their explanation, and the focused explanation's lines are highlighted.
 */
export const DiffView = memo(function DiffView({
  diff,
  hunks,
  label,
  lang,
  layout,
  marks,
  focus,
  onMark,
  closed,
  setClosed,
}: {
  diff: string;
  hunks: Hunk[];
  label: string;
  /** The file's language for syntax colours (see languageOf); null shows plain text. */
  lang: string | null;
  layout: DiffLayout;
  marks: Map<string, number>;
  focus: DiffFocus | null;
  onMark: (i: number) => void;
  closed: Set<number>;
  setClosed: Dispatch<SetStateAction<Set<number>>>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const tokens = useMemo(() => hunks.map((hunk) => sectionTokens(hunk, lang)), [hunks, lang]);
  const toggle = (i: number) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (!next.delete(i)) next.add(i);
      return next;
    });

  // Open the sections a focused explanation points at, then bring its first line into view.
  useEffect(() => {
    if (!focus) return;
    setClosed((prev) => (focus.hunks.some((h) => prev.has(h)) ? new Set([...prev].filter((h) => !focus.hunks.includes(h))) : prev));
  }, [focus, setClosed]);
  // Scroll once per request, after its sections are open (toggling a section later must not jump).
  const scrolled = useRef(0);
  useEffect(() => {
    if (!focus || scrolled.current === focus.seq) return;
    const first = root.current?.querySelector<HTMLElement>(".line--focus");
    if (!first) return;
    scrolled.current = focus.seq;
    if (focus.scroll) first.scrollIntoView?.({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, [focus, closed]);

  if (hunks.length === 0) {
    return (
      <pre className="diff diff--raw" tabIndex={0} aria-label={label}>
        {diff}
      </pre>
    );
  }
  const lit = (h: number, n: number | null) => n !== null && Boolean(focus?.lines.has(lineKey(h, n)));
  return (
    <div className="diff" role="group" aria-label={label} ref={root}>
      {hunks.map((hunk, h) => {
        const open = !closed.has(h);
        const inline = layout === "unified" || hunk.additions === 0 || hunk.deletions === 0;
        return (
          <div className="hunk" key={h}>
            <button type="button" className="hunk__head" aria-expanded={open} onClick={() => toggle(h)}>
              <span className="chevron" aria-hidden="true" />
              <span className="hunk__range" title={hunk.header.replace(/^(@@ [^@]+ @@).*$/, "$1")}>
                {sectionStart(hunk)}
              </span>
              {hunk.context && (
                <>
                  {" "}
                  <code className="hunk__context">{hunk.context}</code>
                </>
              )}{" "}
              <LineCounts additions={hunk.additions} deletions={hunk.deletions} />
            </button>
            {open && (
              <div className="hunk__body" tabIndex={0} role="group" aria-label={`Lines of section ${h + 1}`}>
                <table className={`lines lines--${inline ? "unified" : "split"}`}>
                  <tbody>
                    {inline
                      ? hunk.lines.map((line, n) => (
                          <tr key={n} className={`line line--${line.kind}${lit(h, n) ? " line--focus" : ""}`}>
                            <td className="line__gutter">
                              <Mark number={marks.get(lineKey(h, n))} onMark={onMark} />
                            </td>
                            <td className="line__no">{line.oldNo ?? ""}</td>
                            <td className="line__no">{line.newNo ?? ""}</td>
                            <td className="line__sign">{SIGN[line.kind]}</td>
                            <td className="line__text">
                              <Code text={line.text} tokens={tokens[h][n]} />
                            </td>
                          </tr>
                        ))
                      : splitRows(hunk).map((row, r) => {
                          const left = row.left === null ? null : hunk.lines[row.left];
                          const right = row.right === null ? null : hunk.lines[row.right];
                          const focused = lit(h, row.left) || lit(h, row.right);
                          const mark = marks.get(lineKey(h, row.left ?? -1)) ?? marks.get(lineKey(h, row.right ?? -1));
                          const meta = left?.kind === "meta";
                          return (
                            <tr key={r} className={`line line--split${focused ? " line--focus" : ""}${meta ? " line--meta" : ""}`}>
                              <td className="line__gutter">
                                <Mark number={mark} onMark={onMark} />
                              </td>
                              <td className={`line__no cell--${left?.kind ?? "empty"}`}>{left?.oldNo ?? ""}</td>
                              <td className={`line__text cell--${left?.kind ?? "empty"}`} colSpan={meta ? 3 : 1}>
                                {left && <Code text={left.text} tokens={meta ? null : tokens[h][row.left!]} />}
                              </td>
                              {!meta && (
                                <>
                                  <td className={`line__no line__no--right cell--${right?.kind ?? "empty"}`}>{right?.newNo ?? ""}</td>
                                  <td className={`line__text cell--${right?.kind ?? "empty"}`}>
                                  {right && <Code text={right.text} tokens={tokens[h][row.right!]} />}
                                </td>
                                </>
                              )}
                            </tr>
                          );
                        })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

// -------------------------------------------------------------------------------------------------
// A file
// -------------------------------------------------------------------------------------------------

function Pager({ position, total, onStep }: { position: number; total: number; onStep: (delta: number) => void }) {
  if (total < 2) return null;
  return (
    <span className="pager">
      {/* A filter can hide the open file; then there is no position to show. */}
      {position >= 0 && (
        <span className="pager__pos">
          {position + 1} of {total}
        </span>
      )}
      <button
        type="button"
        className="icon-button"
        onClick={() => onStep(-1)}
        aria-label="Previous file"
        aria-keyshortcuts="ArrowLeft"
        title="Previous file (←)"
      >
        <span className="chevron chevron--left" aria-hidden="true" />
      </button>
      <button
        type="button"
        className="icon-button"
        onClick={() => onStep(1)}
        aria-label="Next file"
        aria-keyshortcuts="ArrowRight"
        title="Next file (→)"
      >
        <span className="chevron chevron--right" aria-hidden="true" />
      </button>
    </span>
  );
}

function LayoutSwitch({
  layout,
  onLayout,
  fixed,
}: {
  layout: DiffLayout;
  onLayout: (layout: DiffLayout) => void;
  fixed: string | null;
}) {
  if (fixed) return <span className="diff-bar__note">{fixed}</span>;
  return (
    <div className="segmented diff-bar__layout" role="group" aria-label="Diff layout (s)">
      <button type="button" aria-pressed={layout === "split"} onClick={() => onLayout("split")}>
        Side by side
      </button>
      <button type="button" aria-pressed={layout === "unified"} onClick={() => onLayout("unified")}>
        Inline
      </button>
    </div>
  );
}

/** Keep the top of a newly opened file in view, so moving between files never lands mid-file. */
function useShowTop(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const top = ref.current?.getBoundingClientRect().top;
    if (top !== undefined && top < 0) window.scrollTo({ top: window.scrollY + top });
  }, [ref]);
}

/**
 * The file's name, then its full path and what ScribeRun observed about it, kept in view while
 * the diff scrolls.
 */
function FileHead({ path, meta, pager }: { path: string; meta: ReactNode; pager: ReactNode }) {
  return (
    <header className="file__head">
      <div className="file__heading">
        <h2 className="file__title" title={path}>
          {path.split("/").pop()}
        </h2>
        <p className="file__meta">
          <span className="file__path">{path}</span>
          {meta}
        </p>
      </div>
      {pager}
    </header>
  );
}

const EXPLAIN_KEY = "scriberun:explanation";

function storedExplainOpen(): boolean {
  try {
    return window.localStorage.getItem(EXPLAIN_KEY) !== "hidden";
  } catch {
    return true;
  }
}

function storeExplainOpen(open: boolean) {
  try {
    window.localStorage.setItem(EXPLAIN_KEY, open ? "shown" : "hidden");
  } catch {
    // Remembering the choice is a convenience; without storage the explanation starts shown.
  }
}

/** What a hidden explanation holds, so hiding it does not hide that it exists. */
export function explainSummary(hasNote: boolean, changes: number, behaviors: number): string {
  const parts = [
    hasNote ? "What the file does, what changed and why" : null,
    changes > 0 ? (changes === 1 ? "1 logic change" : `${changes} logic changes`) : null,
    behaviors > 0 ? (behaviors === 1 ? "1 behavioral change" : `${behaviors} behavioral changes`) : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

/** The one control that shows or hides the whole explanation of a file. */
function ExplainBar({ open, onOpen, summary }: { open: boolean; onOpen: (open: boolean) => void; summary: string }) {
  return (
    <h3 className="explain-bar">
      <button
        type="button"
        className="explain-bar__toggle"
        aria-expanded={open}
        aria-controls="file-explanation"
        aria-keyshortcuts="e"
        onClick={() => onOpen(!open)}
      >
        <span className="chevron" aria-hidden="true" />
        <span className="file-section__title">Explanation</span>
        {!open && summary && <span className="explain-bar__summary">{summary}</span>}
        <span className="explain-bar__key" aria-hidden="true">
          {open ? "Hide" : "Show"} <Kbd>e</Kbd>
        </span>
      </button>
    </h3>
  );
}

/**
 * Whether the reader is well into the diff (its top more than half a screen above the window),
 * so a way back to the explanation is worth offering.
 */
function useDeepInto(ref: RefObject<HTMLElement | null>): boolean {
  const [deep, setDeep] = useState(false);
  useEffect(() => {
    let frame = 0;
    const check = () => {
      frame = 0;
      const top = ref.current?.getBoundingClientRect().top;
      setDeep(top !== undefined && top < -window.innerHeight / 2);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [ref]);
  return deep;
}

function FileDetail({
  run,
  entry,
  index,
  observed,
  pager,
  layout,
  onLayout,
  onOpen,
  explainOpen,
  onExplainOpen,
  earlier,
}: {
  run: RunDetail;
  entry: FileEntry;
  index: ReportIndex;
  observed: Map<string, ChangedFile> | null;
  pager: ReactNode;
  layout: DiffLayout;
  onLayout: (layout: DiffLayout) => void;
  onOpen: (path: string) => void;
  /** Whether the explanation is shown; the reader's choice, kept from file to file. */
  explainOpen: boolean;
  onExplainOpen: (open: boolean) => void;
  /** For a file this run did not change: the earlier run of the session that captured a change. */
  earlier: EarlierChange | undefined;
}) {
  const { file, note } = entry;
  const source = useRunSource();
  const onLink = useLinkHandler();
  const observedRun = run.state !== "unobserved";
  const earlierLink = earlier && (
    <a href={runHref(earlier.runId, "files", { file: entry.path })} onClick={onLink}>
      {earlier.title}
    </a>
  );
  const article = useRef<HTMLElement>(null);
  useShowTop(article);
  const reason = file ? noDiffReason(file.content) : null;
  const { data, error } = usePolling(
    async (signal) => (file && !reason ? await source.fetchFileDiff(run.run_id, file.path, signal) : null),
    // The stored change moves `updated_at` only when the file's diff does, so this refetches
    // exactly when there is something new to show.
    `diff:${run.run_id}:${entry.path}:${file?.updated_at ?? "none"}`,
    false,
  );
  const diffText = data?.diff ?? null;
  const hunks = useMemo(() => (diffText ? parseDiff(diffText) : []), [diffText]);
  const changes = useMemo(() => explainedChanges(entry.path, index), [entry.path, index]);
  const diffReady = Boolean(diffText) && hunks.length > 0;
  const locations: (Location | null | undefined)[] = useMemo(
    () =>
      changes.map((change) =>
        diffReady ? locate(hunks, change.anchors, change.symbols) : !file || reason || (data && !diffText) ? null : undefined,
      ),
    [changes, hunks, diffReady, file, reason, data, diffText],
  );
  // The first line of each located change carries its number in the diff's gutter.
  const lines = useMemo(() => locations.map((location) => startLine(hunks, location)), [locations, hunks]);
  const marks = useMemo(() => {
    const out = new Map<string, number>();
    locations.forEach((location, i) => {
      if (location?.status !== "found") return;
      const first = [...location.lines].sort((a, b) => {
        const [ah, an] = a.split(":").map(Number);
        const [bh, bn] = b.split(":").map(Number);
        return ah - bh || an - bn;
      })[0];
      if (first && !out.has(first)) out.set(first, i);
    });
    return out;
  }, [locations]);

  const [closed, setClosed] = useState<Set<number>>(new Set());
  // Changes to behavior open on arrival; supporting and cosmetic ones stay one line.
  const [opened, setOpened] = useState<Set<number>>(() => initiallyOpen(changes));
  const [active, setActive] = useState<number | null>(null);
  const [focus, setFocus] = useState<DiffFocus | null>(null);
  // Removed files are a wall of red that rarely needs reading line by line.
  const [showRemoved, setShowRemoved] = useState(file?.change_type !== "deleted");

  const open = (i: number) => setOpened((prev) => (prev.has(i) ? prev : new Set(prev).add(i)));
  const toggle = (i: number) =>
    setOpened((prev) => {
      const next = new Set(prev);
      if (!next.delete(i)) next.add(i);
      return next;
    });
  /** Highlight a change's lines. From the explanation the diff scrolls to them; from a marker it stays. */
  const highlight = (i: number, scroll: boolean) => {
    const location = locations[i];
    if (location?.status !== "found") return false;
    setActive(i);
    setShowRemoved(true);
    setFocus((prev) => ({ lines: location.lines, hunks: location.hunks, seq: (prev?.seq ?? 0) + 1, scroll }));
    return true;
  };
  const showInDiff = (i: number) => highlight(i, true);
  const fromMark = (i: number) => {
    if (!highlight(i, false)) return;
    open(i);
    requestAnimationFrame(() => document.getElementById(`logic-${i}`)?.scrollIntoView?.({ block: "center" }));
  };
  const linked = locations.flatMap((location, i) => (location?.status === "found" ? [i] : []));
  useHotkeys({
    n: () => {
      if (linked.length === 0) return;
      const next = linked.find((i) => active === null || i > active) ?? linked[0];
      open(next);
      showInDiff(next);
    },
  });

  const narrow = useMediaQuery("(max-width: 1000px)");
  const fixedLayout =
    file?.change_type === "added"
      ? "New file, shown inline"
      : file?.change_type === "deleted"
        ? "Removed file, shown inline"
        : narrow
          ? "Shown inline: the window is too narrow for side by side"
          : null;
  const shownLayout: DiffLayout = fixedLayout ? "unified" : layout;
  const behaviors = useMemo(
    () => behaviorsOf(run.report, index).filter((behavior) => behavior.paths.includes(entry.path)),
    [run.report, index, entry.path],
  );
  const hasExplanation = Boolean(note) || changes.length > 0 || behaviors.length > 0;
  const explainRef = useRef<HTMLElement>(null);
  const diffRef = useRef<HTMLElement>(null);
  const deep = useDeepInto(diffRef);

  const diffBody = !file ? (
    <p className="file__note">
      {!observedRun ? (
        "ScribeRun did not observe this run, so there is no captured diff. The explanation comes from the agent's report only."
      ) : earlier ? (
        <>
          This run did not change this file. Its captured diff is in an earlier run of this session
          {earlier.state === "interrupted" ? ", which was interrupted" : ""}: {earlierLink}.
        </>
      ) : (
        "The agent's report explains this file, but no change to it was captured in this run, so there is no diff."
      )}
    </p>
  ) : reason ? (
    <p className="file__note">{reason}</p>
  ) : error ? (
    <Notice tone="error" role="alert">
      Cannot load diff: {error}
    </Notice>
  ) : !data ? (
    <p className="file__note" role="status">
      Loading diff…
    </p>
  ) : !diffText ? (
    <p className="file__note">No textual changes (for example only the final newline).</p>
  ) : !showRemoved ? (
    <p className="file__note">
      {file.deletions === 1 ? "1 line removed." : `${file.deletions} lines removed.`}{" "}
      <button type="button" className="link-button" onClick={() => setShowRemoved(true)}>
        Show them
      </button>
    </p>
  ) : (
    <DiffView
      key={entry.path}
      diff={diffText}
      hunks={hunks}
      label={`Diff of ${entry.path}`}
      lang={languageOf(entry.path)}
      layout={shownLayout}
      marks={marks}
      focus={focus}
      onMark={fromMark}
      closed={closed}
      setClosed={setClosed}
    />
  );
  const allClosed = closed.size === hunks.length;

  return (
    <article className="file" aria-label={`File ${entry.path}`} ref={article}>
      <FileHead
        path={entry.path}
        pager={pager}
        meta={
          file ? (
            <>
              <span className={`file__change file__change--${file.change_type}`}>{CHANGE_LABELS[file.change_type]}</span>
              {file.content === "text" && <LineCounts additions={file.additions} deletions={file.deletions} />}
              {file.diff_truncated && <span className="text-warn">Diff truncated</span>}
            </>
          ) : observedRun ? (
            <span className="file__change file__change--none">Not changed in this run</span>
          ) : (
            <span className="file__change file__change--none">Explained in the report, not observed</span>
          )
        }
      />

      {hasExplanation ? (
        <section className="file__explain" aria-label="Explanation" ref={explainRef}>
          <ExplainBar open={explainOpen} onOpen={onExplainOpen} summary={explainSummary(note !== null, changes.length, behaviors.length)} />
          {explainOpen && (
            <FileExplain
              id="file-explanation"
              runId={run.run_id}
              path={entry.path}
              file={file}
              index={index}
              observed={observed}
              changes={changes}
              behaviors={behaviors}
              locations={locations}
              lines={lines}
              active={active}
              opened={opened}
              onToggle={toggle}
              onAll={(all) => setOpened(all ? new Set(changes.map((_, i) => i)) : new Set())}
              onShow={showInDiff}
              onOpen={onOpen}
            />
          )}
        </section>
      ) : (
        run.report && <NoExplanation reason="The agent's report does not explain this file." />
      )}

      {deep && (
        <button
          type="button"
          className="back-to"
          onClick={() => {
            const target = hasExplanation ? explainRef.current : article.current;
            target?.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" });
            // Focus follows for keyboard users; no ring is drawn after a pointer click (where supported).
            target?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
          }}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
            <path d="M8 13V4M4 7.5 8 3.5l4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {hasExplanation ? "Back to explanation" : "Back to top of file"}
        </button>
      )}

      <section className="file__diff" aria-label="Observed diff" ref={diffRef}>
        <div className="diff-bar">
          <h3 className="file-section__title diff-bar__title">Code diff</h3>
          {diffReady && showRemoved && (
            <span className="diff-bar__tools">
              {hunks.length > 1 && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setClosed(allClosed ? new Set() : new Set(hunks.map((_, i) => i)))}
                >
                  {allClosed ? "Expand all" : "Collapse all"}
                </button>
              )}
              <LayoutSwitch layout={layout} onLayout={onLayout} fixed={fixedLayout} />
            </span>
          )}
        </div>
        {file?.diff_truncated && diffReady && (
          <p className="file__note file__note--warn">
            The diff was cut at ScribeRun's size limit, so the end of this change is not shown.
          </p>
        )}
        {diffBody}
      </section>
    </article>
  );
}

/** An unchanged file the agent listed as context: its role, never its contents. */
function ContextDetail({
  context,
  index,
  observed,
  pager,
  onOpen,
}: {
  context: ContextFile;
  index: ReportIndex;
  observed: Map<string, ChangedFile> | null;
  pager: ReactNode;
  onOpen: (path: string) => void;
}) {
  const article = useRef<HTMLElement>(null);
  useShowTop(article);
  return (
    <article className="file" aria-label={`Context file ${context.path}`} ref={article}>
      <FileHead
        path={context.path}
        pager={pager}
        meta={<span>{observed ? "Not changed in this run" : "Read for context"}</span>}
      />
      <ContextExplain context={context} index={index} observed={observed} onOpen={onOpen} />
    </article>
  );
}

// -------------------------------------------------------------------------------------------------
// The view
// -------------------------------------------------------------------------------------------------

type Arrange = "groups" | "folders";

/**
 * Whether the left and right arrows can move between files: not while they scroll a diff
 * section or move a slider, and not while the Details panel is open.
 */
function arrowsFree(event: KeyboardEvent): boolean {
  if (document.body.classList.contains("has-panel")) return false;
  const target = event.target instanceof Element ? event.target : null;
  return !target?.closest(".hunk__body, pre, [role='separator'], [role='slider'], [role='tablist'], [role='radiogroup']");
}

/** What "changed in this run" means, behind an info button rather than repeated on every page. */
function AboutChanges() {
  return (
    <InfoTip label="About these changes">
      Each file is compared with the repository as it was when this run's prompt was submitted, so
      earlier uncommitted work is not counted. Edits made by you or other tools during the run are
      included: ScribeRun records what changed, not who changed it.
    </InfoTip>
  );
}

/** Where the functional groups come from, and what they do not promise. */
function AboutGroups() {
  return (
    <InfoTip label="About these groups">
      The agent names a function for each file it explains (for example API or Tests) in its report;
      ScribeRun does not check them. Files it did not group are listed under {UNGROUPED}, so every
      changed file is in both views.
    </InfoTip>
  );
}

/** A secondary list in the explorer, closed until asked for or until it holds the open file. */
function FoldGroup({
  label,
  hint,
  count,
  holdsSelection,
  forceOpen,
  children,
}: {
  label: string;
  hint: string;
  count: number;
  holdsSelection: boolean;
  forceOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(holdsSelection);
  useEffect(() => {
    if (holdsSelection) setOpen(true);
  }, [holdsSelection]);
  const shown = open || forceOpen;
  return (
    <section className="group group--fold" aria-label={label}>
      <button type="button" className="group__toggle" aria-expanded={shown} onClick={() => setOpen(!shown)} title={hint}>
        <span className="chevron" aria-hidden="true" />
        <span className="group__label">{label}</span>
        <span className="group__count">{count}</span>
      </button>
      {shown && (
        <>
          <p className="group__hint">{hint}</p>
          <ul className="tree">{children}</ul>
        </>
      )}
    </section>
  );
}

function emptyMessage(run: RunDetail): string {
  if (run.state === "unobserved") return "ScribeRun did not observe this run, so there are no file changes to show.";
  if (run.code_changed) return "Changes were seen during the run, but none remain compared with the starting state.";
  return run.state === "running" ? "No file changes observed yet." : "No file changes were observed.";
}

/**
 * The file an older link meant: one of a component's (`node`) or a behavior change's (`change`)
 * files, preferring one ScribeRun saw change, since that one has a diff to show.
 */
function legacyPath(route: Route, index: ReportIndex, observed: Map<string, ChangedFile> | null): string | undefined {
  const node = route.params.node ? index.nodeById.get(route.params.node) : undefined;
  const change = route.params.change ? index.changesById.get(route.params.change) : undefined;
  const paths = node ? pathsOfNode(node) : change ? pathsForChange(index, change) : [];
  return paths.find((path) => observed?.has(path)) ?? paths[0];
}

export function Files({
  run,
  list,
  error,
  index,
  route,
  sidebar,
}: {
  run: RunDetail;
  list: FileList | null;
  error: string | null;
  index: ReportIndex;
  route: Route;
  /** Where the file list goes on wide screens: the app sidebar, under the run's views. */
  sidebar: HTMLElement | null;
}) {
  const source = useRunSource();
  const report = run.report;
  const contexts = report?.context_files ?? [];
  const [filter, setFilter] = useState("");
  const [arrangeChoice, setArrange] = useState<Arrange | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [layout, setLayoutState] = useState<DiffLayout>(storedLayout);
  const [explainOpen, setExplainOpenState] = useState(storedExplainOpen);
  const filterRef = useRef<HTMLInputElement>(null);
  const setLayout = (next: DiffLayout) => {
    setLayoutState(next);
    storeLayout(next);
  };
  const setExplainOpen = (open: boolean) => {
    setExplainOpenState(open);
    storeExplainOpen(open);
  };
  const narrow = useMediaQuery("(max-width: 1080px)");

  const observedRun = run.state !== "unobserved";
  const observed = useMemo(
    () => (observedRun ? new Map((list?.files ?? []).map((f) => [f.path, f])) : null),
    [list, observedRun],
  );
  // A report-only run has no observed files, so the files its report names are listed instead.
  const allEntries = useMemo(
    () => fileEntries(list?.files ?? [], report, observedRun ? [] : reportedPaths(report)),
    [list, report, observedRun],
  );
  // The explorer, its count and j/k cover only what this run changed; files the report explains
  // without a captured change in this run are kept apart.
  const entries = useMemo(() => (observedRun ? allEntries.filter((entry) => entry.file) : allEntries), [allEntries, observedRun]);
  const reportOnly = useMemo(() => (observedRun ? allEntries.filter((entry) => !entry.file) : []), [allEntries, observedRun]);
  const reportOnlyKey = reportOnly.map((entry) => entry.path).join("\n");
  const earlier = usePolling(
    // A saved copy holds only this run, so there is no earlier run to link to.
    (signal) =>
      source.kind === "offline"
        ? Promise.resolve(new Map<string, EarlierChange>())
        : findEarlierChanges(run, list ? reportOnly.map((entry) => entry.path) : [], signal),
    `earlier:${run.run_id}:${list ? reportOnlyKey : "loading"}`,
    false,
  ).data;

  const entryFor = (path: string): FileEntry =>
    allEntries.find((entry) => entry.path === path) ?? {
      path,
      file: observed?.get(path) ?? null,
      note: index.noteByPath.get(path) ?? null,
    };
  const needle = filter.trim().toLowerCase();
  const matches = (path: string) => !needle || path.toLowerCase().includes(needle);
  const isContextOnly = (path: string) => contexts.some((c) => c.path === path) && !allEntries.some((e) => e.path === path);
  const grouped = hasGroups(entries);
  // The folder tree is what ScribeRun observed; the agent's groups are an alternative view.
  const arrange: Arrange = grouped ? (arrangeChoice ?? "folders") : "folders";

  // Files in the order they are displayed, after filtering; context files come last.
  const shownEntries = entries.filter((entry) => matches(entry.path));
  const shownContexts = contexts.filter((context) => !allEntries.some((e) => e.path === context.path) && matches(context.path));
  const shownReportOnly = reportOnly.filter((entry) => matches(entry.path));
  const groups = groupEntries(shownEntries);
  const tree = buildTree(shownEntries);
  const rest = arrange === "groups" ? groups.flatMap((group) => group.entries) : flattenTree(tree);
  // The pager and the arrow keys step through the files this run changed.
  const orderedPaths = [...new Set(rest.map((e) => e.path))];

  const selectFile = (path: string) => navigate(runHref(run.run_id, "files", { file: path }), { replace: true });

  // A file is always selected when there is one: the requested file, else the first one in
  // display order that changes behavior (by the agent's account) and has a diff, else the first
  // with a diff (not a sensitive or binary file), else the first. A path the report points at can
  // be opened even when ScribeRun saw no change to it; the pane says so.
  const requested = route.params.file ?? legacyPath(route, index, observed);
  const requestedContext = requested && isContextOnly(requested) ? contexts.find((c) => c.path === requested) : undefined;
  const allOrdered = arrange === "groups" ? groupEntries(entries).flatMap((g) => g.entries) : flattenTree(buildTree(entries));
  const currentEntry: FileEntry | null = requestedContext
    ? null
    : requested
      ? entryFor(requested)
      : (allOrdered.find((entry) => entry.file?.has_diff && entry.note?.significance === "behavior") ??
        allOrdered.find((entry) => entry.file?.has_diff) ??
        allOrdered[0] ??
        null);
  const currentPath = requestedContext?.path ?? currentEntry?.path ?? null;

  const step = (delta: number) => {
    const at = orderedPaths.indexOf(currentPath ?? "");
    const next = orderedPaths[at + delta];
    if (next) selectFile(next);
  };
  useHotkeys({
    ArrowRight: (event) => {
      if (!arrowsFree(event)) return;
      event.preventDefault();
      step(1);
    },
    ArrowLeft: (event) => {
      if (!arrowsFree(event)) return;
      event.preventDefault();
      step(-1);
    },
    e: () => setExplainOpen(!explainOpen),
    s: () => setLayout(layout === "split" ? "unified" : "split"),
    "/": (event) => {
      event.preventDefault();
      filterRef.current?.focus();
    },
  });

  const toggleDir = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  const files = list?.files ?? [];
  const baseline = run.baseline;
  const loading = observedRun && !list;
  const pager = <Pager position={orderedPaths.indexOf(currentPath ?? "")} total={orderedPaths.length} onStep={step} />;
  const shownCount = shownEntries.length + shownReportOnly.length + shownContexts.length;
  const totalCount = allEntries.length + contexts.filter((c) => !allEntries.some((e) => e.path === c.path)).length;

  const explorer = (
    <nav className="files" aria-label="Changed files">
      <div className="files__head">
        <div className="filter">
          <input
            ref={filterRef}
            type="search"
            aria-label="Filter files"
            aria-keyshortcuts="/"
            value={filter}
            placeholder="Filter files"
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setFilter("");
                event.currentTarget.blur();
              }
            }}
          />
          <span aria-hidden="true">
            <Kbd>/</Kbd>
          </span>
        </div>
        {grouped && (
          <div className="files__arrange">
            <div className="segmented" role="group" aria-label="Arrange files">
              <button type="button" aria-pressed={arrange === "folders"} onClick={() => setArrange("folders")}>
                Folders
              </button>
              <button type="button" aria-pressed={arrange === "groups"} onClick={() => setArrange("groups")}>
                By function
              </button>
            </div>
            <AboutGroups />
          </div>
        )}
        {(needle || list?.truncated) && (
          <p className="files__status">
            {needle
              ? `${shownCount} of ${totalCount} ${totalCount === 1 ? "file matches" : "files match"}`
              : `Listing ${files.length} of ${list!.total_changed} changed files`}
          </p>
        )}
      </div>

      <div className="files__body">
        {shownCount === 0 ? (
          <p className="files__empty">{totalCount === 0 ? "No files." : "No file matches the filter."}</p>
        ) : (
          <>
            {arrange === "groups" ? (
              groups.map((group) => (
                <section key={group.name} className="group" aria-label={group.name}>
                  <p className="group__name">
                    {group.name} <span className="group__count">{group.entries.length}</span>
                  </p>
                  <ul className="tree">
                    {group.entries.map((entry) => (
                      <FileRow
                        key={entry.path}
                        entry={entry}
                        selected={entry.path === currentPath}
                        showDir
                        onSelect={selectFile}
                        noneLabel={observedRun ? NOT_CHANGED : NOT_OBSERVED}
                      />
                    ))}
                  </ul>
                </section>
              ))
            ) : (
              <section className="group" aria-label={observedRun ? "Changed in this run" : "Explained in the report"}>
                {observedRun && shownEntries.length > 0 && (
                  <p className="group__name group__name--main">
                    Changed in this run <span className="group__count">{entries.length}</span>
                    <AboutChanges />
                  </p>
                )}
                <ul className="tree">
                  <TreeLevel
                    node={tree}
                    collapsed={collapsed}
                    onToggle={toggleDir}
                    selected={currentPath}
                    index={index}
                    onSelect={selectFile}
                    noneLabel={observedRun ? NOT_CHANGED : NOT_OBSERVED}
                  />
                </ul>
              </section>
            )}
            {shownReportOnly.length > 0 && (
              <FoldGroup
                label="Not changed in this run"
                hint="Explained in the report, but no change to them was captured in this run (for example, work done before an interruption)."
                count={shownReportOnly.length}
                holdsSelection={shownReportOnly.some((entry) => entry.path === currentPath)}
                forceOpen={Boolean(needle)}
              >
                {shownReportOnly.map((entry) => (
                  <FileRow key={entry.path} entry={entry} selected={entry.path === currentPath} showDir onSelect={selectFile} />
                ))}
              </FoldGroup>
            )}
            {shownContexts.length > 0 && (
              <FoldGroup
                label="Read for context"
                hint="Unchanged files the agent read that help explain the change."
                count={shownContexts.length}
                holdsSelection={shownContexts.some((context) => context.path === currentPath)}
                forceOpen={Boolean(needle)}
              >
                {shownContexts.map((context) => (
                  <SelectableRow
                    key={context.path}
                    path={context.path}
                    selected={context.path === currentPath}
                    onSelect={selectFile}
                    className="tree__file--context"
                  >
                    <span className="file-status file-status--none" aria-hidden="true">
                      ·
                    </span>{" "}
                    <span className="tree__name">{context.path.split("/").pop()}</span>{" "}
                    {parentName(context.path) && <span className="tree__dir-hint">{parentName(context.path)}</span>}
                  </SelectableRow>
                ))}
              </FoldGroup>
            )}
          </>
        )}
      </div>
    </nav>
  );

  return (
    <div className="files-view">
      {baseline && baseline.status !== "complete" && (
        <Notice tone="info">
          {baseline.status === "unavailable"
            ? "File changes cannot be tracked for this run."
            : "The starting-state capture is partial: some changes may be missing or have no diff."}{" "}
          {baseline.note}
        </Notice>
      )}
      {loading && error && (
        <Notice tone="error" role="alert">
          Cannot load changed files: {error}
        </Notice>
      )}
      {loading && !error && (
        <p className="muted" role="status">
          Loading…
        </p>
      )}

      {!loading && allEntries.length === 0 && contexts.length === 0 && <p className="muted">{emptyMessage(run)}</p>}

      {!loading && (allEntries.length > 0 || contexts.length > 0) && (
        <>
          {sidebar && !narrow ? createPortal(explorer, sidebar) : <div className="files-inline">{explorer}</div>}
          {requestedContext ? (
            <ContextDetail context={requestedContext} index={index} observed={observed} pager={pager} onOpen={selectFile} />
          ) : currentEntry ? (
            <FileDetail
              key={currentEntry.path}
              run={run}
              entry={currentEntry}
              index={index}
              observed={observed}
              pager={pager}
              layout={layout}
              onLayout={setLayout}
              onOpen={selectFile}
              explainOpen={explainOpen}
              onExplainOpen={setExplainOpen}
              earlier={currentEntry.file ? undefined : earlier?.get(currentEntry.path)}
            />
          ) : (
            <p className="file__note">{emptyMessage(run)}</p>
          )}
        </>
      )}
    </div>
  );
}
