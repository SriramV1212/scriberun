/**
 * Changes: the run's files in the sidebar and the selected file across the page. The files the
 * agent asked to review first lead the list, numbered as on the overview, and the view opens on
 * the first of them. A file reads top to bottom: what ScribeRun observed about it, the agent's
 * explanation (one line per logic change, opened on request), then the captured diff at full
 * width. The explanation and the diff are labelled, so a claim is never mistaken for evidence.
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
import { fetchFileDiff } from "./api";
import { lineKey, locate, parseDiff, splitRows, type Hunk, type Location } from "./diff";
import { Comparisons, FileExplain, type NumberedItem } from "./FileExplain";
import { CHANGE_LABELS, CHANGE_LETTERS, noDiffReason } from "./format";
import { useHotkeys, useMediaQuery, usePolling } from "./hooks";
import {
  explainedChanges,
  fileEntries,
  groupEntries,
  hasGroups,
  pathsForChange,
  pathsOfNode,
  reportedPaths,
  reviewPriorities,
  type FileEntry,
  type ReportIndex,
} from "./report";
import { navigate, runHref, type Route } from "./route";
import { Kbd, LineCounts, Notice, ObservedMark, PathText } from "./ui";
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

function FileStatus({ file }: { file: ChangedFile | null }) {
  if (!file) {
    return (
      <span className="file-status file-status--none">
        <span aria-hidden="true">·</span>
        <span className="sr-only">No change observed</span>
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
  rank,
  onSelect,
}: {
  entry: FileEntry;
  selected: boolean;
  showDir: boolean;
  /** The file's first review item, for rows in "Review first". */
  rank?: NumberedItem;
  onSelect: (path: string) => void;
}) {
  const folder = parentName(entry.path);
  return (
    <SelectableRow path={entry.path} selected={selected} onSelect={onSelect}>
      {rank && (
        <span className={`tree__rank${rank.item.high ? " tree__rank--high" : ""}`} aria-hidden="true">
          {rank.n}
        </span>
      )}
      <FileStatus file={entry.file} />{" "}
      <span className="tree__name">{entry.path.split("/").pop()}</span>{" "}
      {showDir && folder && <span className="tree__dir-hint">{folder}</span>}
      {rank?.item.high && <span className="sr-only">(high review priority) </span>}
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
}: {
  node: DirNode<FileEntry>;
  collapsed: Set<string>;
  onToggle: (path: string) => void;
  selected: string | null;
  index: ReportIndex;
  onSelect: (path: string) => void;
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
                />
              </ul>
            )}
          </li>
        );
      })}
      {node.files.map((entry) => (
        <FileRow key={entry.path} entry={entry} selected={entry.path === selected} showDir={false} onSelect={onSelect} />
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
  return `Line ${Number(match[2]) || Number(match[1])}`;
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
  layout: DiffLayout;
  marks: Map<string, number>;
  focus: DiffFocus | null;
  onMark: (i: number) => void;
  closed: Set<number>;
  setClosed: Dispatch<SetStateAction<Set<number>>>;
}) {
  const root = useRef<HTMLDivElement>(null);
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
                            <td className="line__text">{line.text || " "}</td>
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
                                {left ? left.text || " " : ""}
                              </td>
                              {!meta && (
                                <>
                                  <td className={`line__no line__no--right cell--${right?.kind ?? "empty"}`}>{right?.newNo ?? ""}</td>
                                  <td className={`line__text cell--${right?.kind ?? "empty"}`}>{right ? right.text || " " : ""}</td>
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
      <button type="button" className="icon-button" onClick={() => onStep(-1)} aria-label="Previous file (k)" title="Previous file (k)">
        <span className="chevron chevron--up" aria-hidden="true" />
      </button>
      <button type="button" className="icon-button" onClick={() => onStep(1)} aria-label="Next file (j)" title="Next file (j)">
        <span className="chevron chevron--down" aria-hidden="true" />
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
    <div className="text-switch" role="group" aria-label="Diff layout (s)">
      <button type="button" aria-pressed={layout === "split"} onClick={() => onLayout("split")}>
        Side by side
      </button>
      <button type="button" aria-pressed={layout === "unified"} onClick={() => onLayout("unified")}>
        Inline
      </button>
    </div>
  );
}

/** Keep the top of a newly opened file in view, so moving with j and k never lands mid-file. */
function useShowTop(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const top = ref.current?.getBoundingClientRect().top;
    if (top !== undefined && top < 0) window.scrollTo({ top: window.scrollY + top });
  }, [ref]);
}

/** The path and what ScribeRun observed about the file, kept in view while its diff scrolls. */
function FileHead({ path, meta, pager }: { path: string; meta: ReactNode; pager: ReactNode }) {
  return (
    <header className="file__head">
      <div className="file__heading">
        <h2 className="file__title">
          <PathText path={path} />
        </h2>
        <p className="file__meta">{meta}</p>
      </div>
      {pager}
    </header>
  );
}

function FileDetail({
  run,
  entry,
  index,
  observed,
  items,
  pager,
  layout,
  onLayout,
  onOpen,
  openChange,
}: {
  run: RunDetail;
  entry: FileEntry;
  index: ReportIndex;
  observed: Map<string, ChangedFile> | null;
  items: NumberedItem[];
  pager: ReactNode;
  layout: DiffLayout;
  onLayout: (layout: DiffLayout) => void;
  onOpen: (path: string) => void;
  openChange: string | null;
}) {
  const { file, note } = entry;
  const article = useRef<HTMLElement>(null);
  useShowTop(article);
  const reason = file ? noDiffReason(file.content) : null;
  const { data, error } = usePolling(
    async (signal) => (file && !reason ? await fetchFileDiff(run.run_id, file.path, signal) : null),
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
  const [opened, setOpened] = useState<Set<number>>(new Set());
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
  const hasExplanation = Boolean(note) || changes.length > 0 || items.length > 0;

  const diffBody = !file ? (
    <p className="file__note">ScribeRun did not observe a change to this file in this run, so there is no diff.</p>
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
              <span>{CHANGE_LABELS[file.change_type]}</span>
              {file.content === "text" && <LineCounts additions={file.additions} deletions={file.deletions} />}
              {file.diff_truncated && <span className="text-warn">Diff truncated</span>}
            </>
          ) : (
            <span>No change observed</span>
          )
        }
      />

      {hasExplanation ? (
        <FileExplain
          path={entry.path}
          file={file}
          index={index}
          observed={observed}
          items={items}
          changes={changes}
          locations={locations}
          active={active}
          opened={opened}
          onToggle={toggle}
          onShow={showInDiff}
          onOpen={onOpen}
        />
      ) : (
        run.report && <p className="file__note">The agent's report does not explain this file.</p>
      )}

      <Comparisons run={run} path={entry.path} index={index} openChange={openChange} />

      <section className="file__diff" aria-label="Observed diff">
        <div className="diff-bar">
          <h3 className="diff-bar__title">Diff</h3>
          <ObservedMark />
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
  const users = index.linkedFrom.get(context.path) ?? [];
  return (
    <article className="file" aria-label={`Context file ${context.path}`} ref={article}>
      <FileHead
        path={context.path}
        pager={pager}
        meta={<span>{observed ? "Not changed in this run" : "Read for context"}</span>}
      />
      <section className="explain" aria-label="Agent's explanation of this file">
        <h3 className="explain__title">The agent's explanation</h3>
        <p className="explain__role">{context.role}</p>
        <p className="explain__why">
          <span className="explain__label">Why it matters here</span> {context.relevance}
        </p>
        {users.length > 0 && (
          <section className="works" aria-label="Works with">
            <h4 className="explain__label">Changed files that use it</h4>
            <ul className="works__list">
              {users.map((user) => (
                <li key={user.path}>
                  <button type="button" className="works__item" onClick={() => onOpen(user.path)}>
                    <span className="works__path">
                      <PathText path={user.path} />
                    </span>
                    <span className="works__how">{user.how}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <p className="explain__hint">
          {observed ? "ScribeRun saw no change to this file, so there is no diff. " : ""}
          The description reflects what Claude read during the task. ScribeRun keeps no copy of the file, and it may
          have changed since.
        </p>
      </section>
    </article>
  );
}

// -------------------------------------------------------------------------------------------------
// The view
// -------------------------------------------------------------------------------------------------

type Arrange = "groups" | "folders";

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

export function Changes({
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
  const report = run.report;
  const contexts = report?.context_files ?? [];
  const [filter, setFilter] = useState("");
  const [arrangeChoice, setArrange] = useState<Arrange | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [layout, setLayoutState] = useState<DiffLayout>(storedLayout);
  const filterRef = useRef<HTMLInputElement>(null);
  const setLayout = (next: DiffLayout) => {
    setLayoutState(next);
    storeLayout(next);
  };
  const narrow = useMediaQuery("(max-width: 1080px)");

  const observedRun = run.state !== "unobserved";
  const observed = useMemo(
    () => (observedRun ? new Map((list?.files ?? []).map((f) => [f.path, f])) : null),
    [list, observedRun],
  );
  // A report-only run has no observed files, so the files its report names are listed instead.
  const entries = useMemo(
    () => fileEntries(list?.files ?? [], report, observedRun ? [] : reportedPaths(report)),
    [list, report, observedRun],
  );

  // Review priorities, numbered exactly as on the overview, and the files they point at.
  const itemsByPath = useMemo(() => {
    const out = new Map<string, NumberedItem[]>();
    reviewPriorities(report, list?.files ?? []).forEach((item, i) => {
      out.set(item.path, [...(out.get(item.path) ?? []), { n: i + 1, item }]);
    });
    return out;
  }, [report, list]);
  const entryFor = (path: string): FileEntry =>
    entries.find((entry) => entry.path === path) ?? {
      path,
      file: observed?.get(path) ?? null,
      note: index.noteByPath.get(path) ?? null,
    };
  const needle = filter.trim().toLowerCase();
  const matches = (path: string) => !needle || path.toLowerCase().includes(needle);
  const isContextOnly = (path: string) => contexts.some((c) => c.path === path) && !entries.some((e) => e.path === path);
  // Lists of a few dozen paths: cheap enough to derive on every render.
  const reviewEntries = [...itemsByPath.keys()].filter((path) => matches(path) && !isContextOnly(path)).map(entryFor);
  const inReview = new Set(reviewEntries.map((e) => e.path));

  const grouped = hasGroups(entries);
  const arrange: Arrange = grouped ? (arrangeChoice ?? "groups") : "folders";

  // Files in the order they are displayed, after filtering; context files come last.
  const shownEntries = entries.filter((entry) => matches(entry.path));
  const shownContexts = contexts.filter((context) => !entries.some((e) => e.path === context.path) && matches(context.path));
  // Grouped, a file to review first is listed only there; as folders, the tree stays whole.
  const groups = groupEntries(shownEntries.filter((entry) => !inReview.has(entry.path)));
  const tree = buildTree(shownEntries);
  const rest = arrange === "groups" ? groups.flatMap((group) => group.entries) : flattenTree(tree);
  const orderedPaths = [
    ...new Set([...[...reviewEntries, ...rest].map((e) => e.path), ...shownContexts.map((c) => c.path)]),
  ];

  const selectFile = (path: string) => navigate(runHref(run.run_id, "changes", { file: path }), { replace: true });

  // A file is always selected when there is one: the requested file, else the first file to
  // review, else the first one in display order that has a diff (not a sensitive or binary
  // file), else the first. A path the report points at can be opened even when ScribeRun saw no
  // change to it; the pane says so.
  const requested = route.params.file ?? legacyPath(route, index, observed);
  const requestedContext = requested && isContextOnly(requested) ? contexts.find((c) => c.path === requested) : undefined;
  const firstReview = [...itemsByPath.keys()].find((path) => observed?.has(path) || index.noteByPath.has(path));
  const allOrdered = arrange === "groups" ? groupEntries(entries).flatMap((g) => g.entries) : flattenTree(buildTree(entries));
  const currentEntry: FileEntry | null = requestedContext
    ? null
    : requested
      ? entryFor(requested)
      : firstReview
        ? entryFor(firstReview)
        : (allOrdered.find((entry) => entry.file?.has_diff) ?? allOrdered[0] ?? null);
  const currentPath = requestedContext?.path ?? currentEntry?.path ?? null;

  const step = (delta: number) => {
    const at = orderedPaths.indexOf(currentPath ?? "");
    const next = orderedPaths[at + delta];
    if (next) selectFile(next);
  };
  const nextReview = () => {
    const paths = reviewEntries.map((e) => e.path);
    if (paths.length === 0) return;
    const at = paths.indexOf(currentPath ?? "");
    selectFile(paths[(at + 1) % paths.length]);
  };
  useHotkeys({
    j: () => step(1),
    k: () => step(-1),
    r: nextReview,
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
  const shownCount = new Set([...shownEntries.map((e) => e.path), ...reviewEntries.map((e) => e.path)]).size + shownContexts.length;
  const totalCount = entries.length + contexts.filter((c) => !entries.some((e) => e.path === c.path)).length;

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
        {(needle || list?.truncated || grouped) && (
          <p className="files__status">
            <span>
              {needle
                ? `${shownCount} of ${totalCount} ${totalCount === 1 ? "file matches" : "files match"}`
                : list?.truncated
                  ? `Listing ${files.length} of ${list.total_changed} changed files`
                  : null}
            </span>
            {grouped && (
              <button
                type="button"
                className="text-button"
                onClick={() => setArrange(arrange === "groups" ? "folders" : "groups")}
              >
                {arrange === "groups" ? "Show as folders" : "Show by group"}
              </button>
            )}
          </p>
        )}
      </div>

      <div className="files__body">
        {shownCount === 0 ? (
          <p className="files__empty">{entries.length === 0 ? "No files." : "No file matches the filter."}</p>
        ) : (
          <>
            {reviewEntries.length > 0 && (
              <section className="group group--review" aria-label="Review first">
                <p className="group__name" title="What the agent asked to review first, numbered as on the overview (r)">
                  Review first
                </p>
                <ul className="tree">
                  {reviewEntries.map((entry) => (
                    <FileRow
                      key={entry.path}
                      entry={entry}
                      selected={entry.path === currentPath}
                      showDir
                      rank={itemsByPath.get(entry.path)![0]}
                      onSelect={selectFile}
                    />
                  ))}
                </ul>
              </section>
            )}
            {arrange === "groups" ? (
              groups.map((group) => (
                <section key={group.name} className="group" aria-label={group.name}>
                  <p className="group__name">{group.name}</p>
                  <ul className="tree">
                    {group.entries.map((entry) => (
                      <FileRow key={entry.path} entry={entry} selected={entry.path === currentPath} showDir onSelect={selectFile} />
                    ))}
                  </ul>
                </section>
              ))
            ) : (
              <section className="group" aria-label="All files">
                {reviewEntries.length > 0 && <p className="group__name">All files</p>}
                <ul className="tree">
                  <TreeLevel
                    node={tree}
                    collapsed={collapsed}
                    onToggle={toggleDir}
                    selected={currentPath}
                    index={index}
                    onSelect={selectFile}
                  />
                </ul>
              </section>
            )}
            {shownContexts.length > 0 && (
              <section className="group" aria-label="Read but not changed">
                <p className="group__name" title="Unchanged files the agent read that help explain the change">
                  Read but not changed
                </p>
                <ul className="tree">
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
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </nav>
  );

  return (
    <div className="changes-view">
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

      {!loading && entries.length === 0 && contexts.length === 0 && <p className="muted">{emptyMessage(run)}</p>}

      {!loading && (entries.length > 0 || contexts.length > 0) && (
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
              items={itemsByPath.get(currentEntry.path) ?? []}
              pager={pager}
              layout={layout}
              onLayout={setLayout}
              onOpen={selectFile}
              openChange={route.params.change ?? null}
            />
          ) : (
            <p className="file__note">{emptyMessage(run)}</p>
          )}
        </>
      )}
      {files.length > 0 && (
        <p className="view__foot">
          Changes are compared with the repository as it was when the prompt was submitted. Edits made by you or other
          processes during the run appear too; ScribeRun does not attribute authorship.
        </p>
      )}
    </div>
  );
}
