/**
 * Everything ScribeRun itself observed through Claude Code hooks: the prompt, tool activity and
 * the files that changed. None of it comes from the agent's own report, and none of it verifies
 * that the code works.
 */
import { useEffect, useMemo, useState } from "react";
import { fetchFileDiff, fetchRunEvents, fetchRunFiles } from "./api";
import { CHANGE_LABELS, CHANGE_LETTERS, formatTime, noDiffReason } from "./format";
import { usePolling } from "./hooks";
import { Badge, Notice, Section } from "./ui";
import type { ActivityEvent, ChangedFile, RunDetail } from "./types";

const isLive = (run: RunDetail) => run.state === "running";

export function GroupLabel({ title, note }: { title: string; note: string }) {
  return (
    <div className="group-label">
      <p className="group-label__title">{title}</p>
      <p className="group-label__note">{note}</p>
    </div>
  );
}

export function PromptSection({ prompt }: { prompt: string }) {
  return (
    <Section title="Prompt" hint="The task Claude Code was given.">
      <p className="prompt" tabIndex={0} aria-label="Prompt text">
        {prompt}
      </p>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------------------------

function EventResult({ event }: { event: ActivityEvent }) {
  const { exit_code: exit, test_run: isTest, subagent } = event.detail;
  return (
    <span className="activity__result">
      {subagent && <span className="tag">Subagent</span>}
      {isTest && <span className="tag">Test run</span>}
      {event.status === "failed" && (
        <Badge tone="bad">{exit != null ? `Failed · exit ${exit}` : "Failed"}</Badge>
      )}
      {event.status === "interrupted" && <Badge tone="warn">Interrupted</Badge>}
      {event.status === "ok" && exit === 0 && <Badge tone="ok">exit 0</Badge>}
    </span>
  );
}

export function ActivitySection({ run }: { run: RunDetail }) {
  const { data, error } = usePolling(
    (signal) => fetchRunEvents(run.run_id, signal),
    `events:${run.run_id}`,
    isLive(run),
  );
  return (
    <Section
      title="Activity"
      hint="Tool calls seen by ScribeRun's hooks, oldest first. A command's exit status shows that it ran, not that the code is correct."
    >
      {!data ? (
        error ? (
          <Notice tone="error" role="alert">
            Cannot load activity: {error}
          </Notice>
        ) : (
          <p className="muted" role="status">
            Loading…
          </p>
        )
      ) : data.events.length === 0 ? (
        <p className="muted">No tool activity recorded yet.</p>
      ) : (
        <>
          {data.total > data.events.length && (
            <p className="muted activity__count">
              Showing the latest {data.events.length} of {data.total} events.
            </p>
          )}
          <ol className="activity" aria-label="Tool activity">
            {data.events.map((event) => (
              <li key={event.id} className={`activity__item activity__item--${event.status}`}>
                <time dateTime={event.occurred_at}>{formatTime(event.occurred_at)}</time>
                <span className="tag">{event.tool_name ?? event.type}</span>
                <span className="activity__summary">{event.summary}</span>
                <EventResult event={event} />
              </li>
            ))}
          </ol>
        </>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------
// Changed files: tree and diff
// ---------------------------------------------------------------------------------------------

interface DirNode {
  name: string;
  path: string;
  dirs: DirNode[];
  files: ChangedFile[];
}

export function buildTree(files: ChangedFile[]): DirNode {
  const root: DirNode = { name: "", path: "", dirs: [], files: [] };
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
  const sort = (node: DirNode) => {
    node.dirs.sort((a, b) => a.name.localeCompare(b.name));
    node.files.sort((a, b) => a.path.localeCompare(b.path));
    node.dirs.forEach(sort);
  };
  sort(root);
  return root;
}

/** Files in the order the tree displays them: directories first, then files, recursively. */
export function flattenTree(node: DirNode): ChangedFile[] {
  return [...node.dirs.flatMap(flattenTree), ...node.files];
}

function Counts({ file }: { file: ChangedFile }) {
  if (file.content !== "text") return null;
  return (
    <span className="tree__counts">
      <span className="count count--add">+{file.additions}</span>{" "}
      <span className="count count--del">−{file.deletions}</span>
    </span>
  );
}

function TreeLevel({
  node,
  selected,
  collapsed,
  onSelect,
  onToggle,
}: {
  node: DirNode;
  selected: string | null;
  collapsed: Set<string>;
  onSelect: (path: string) => void;
  onToggle: (path: string) => void;
}) {
  return (
    <>
      {node.dirs.map((dir) => {
        const closed = collapsed.has(dir.path);
        return (
          <li key={dir.path}>
            <button
              type="button"
              className="tree__dir"
              aria-expanded={!closed}
              onClick={() => onToggle(dir.path)}
            >
              <span aria-hidden="true">{closed ? "▸" : "▾"}</span> {dir.name}/
            </button>
            {!closed && (
              <ul className="tree__children">
                <TreeLevel
                  node={dir}
                  selected={selected}
                  collapsed={collapsed}
                  onSelect={onSelect}
                  onToggle={onToggle}
                />
              </ul>
            )}
          </li>
        );
      })}
      {node.files.map((file) => (
        <li key={file.path}>
          <button
            type="button"
            className="tree__file"
            aria-current={file.path === selected ? "true" : undefined}
            onClick={() => onSelect(file.path)}
            title={file.path}
          >
            <span className={`file-status file-status--${file.change_type}`}>
              <span aria-hidden="true">{CHANGE_LETTERS[file.change_type]}</span>
              <span className="sr-only">{CHANGE_LABELS[file.change_type]}</span>
            </span>{" "}
            <span className="tree__name">{file.path.split("/").pop()}</span>{" "}
            <Counts file={file} />
          </button>
        </li>
      ))}
    </>
  );
}

function diffLineKind(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) return "file";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  if (line.startsWith("\\")) return "meta";
  return "ctx";
}

/** Renders a unified diff. Every line is a text node: file contents are never parsed as HTML. */
export function DiffText({ diff, label }: { diff: string; label: string }) {
  const lines = diff.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return (
    <pre className="diff" tabIndex={0} aria-label={label}>
      {lines.map((line, i) => (
        <span key={i} className={`diff__line diff__line--${diffLineKind(line)}`}>
          {line || " "}
        </span>
      ))}
    </pre>
  );
}

function DiffPane({ runId, file }: { runId: string; file: ChangedFile }) {
  const reason = noDiffReason(file.content);
  const { data, error } = usePolling(
    async (signal) => (reason ? null : await fetchFileDiff(runId, file.path, signal)),
    // The stored change moves `updated_at` only when the file's diff does, so this refetches
    // exactly when there is something new to show.
    `diff:${runId}:${file.path}:${file.updated_at}`,
    false,
  );
  return (
    <div className="diffpane">
      <div className="diffpane__head">
        <code>{file.path}</code>
        <span className="tag">{CHANGE_LABELS[file.change_type]}</span>
        {file.content === "text" && (
          <span className="tree__counts">
            <span className="count count--add">+{file.additions}</span>
            <span className="count count--del">−{file.deletions}</span>
          </span>
        )}
        {file.diff_truncated && <Badge tone="warn">Diff truncated</Badge>}
      </div>
      {reason ? (
        <p className="muted diffpane__note">{reason}</p>
      ) : error ? (
        <Notice tone="error" role="alert">
          Cannot load diff: {error}
        </Notice>
      ) : !data ? (
        <p className="muted" role="status">
          Loading diff…
        </p>
      ) : data.diff ? (
        <DiffText diff={data.diff} label={`Diff of ${file.path}`} />
      ) : (
        <p className="muted diffpane__note">No textual changes (for example only the final newline).</p>
      )}
    </div>
  );
}

export function ChangesSection({ run }: { run: RunDetail }) {
  const live = isLive(run);
  const { data, error } = usePolling(
    (signal) => fetchRunFiles(run.run_id, signal),
    `files:${run.run_id}`,
    live,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const files = data?.files;
  const tree = useMemo(() => (files ? buildTree(files) : null), [files]);

  // Keep a valid file selected so a diff is visible when there are changes: the first file in
  // display order that has a diff (e.g. not a sensitive or binary file), else the first file.
  useEffect(() => {
    if (!files || !tree) return;
    if (selected && files.some((f) => f.path === selected)) return;
    const ordered = flattenTree(tree);
    setSelected((ordered.find((f) => f.has_diff) ?? ordered[0])?.path ?? null);
  }, [files, tree, selected]);

  const toggle = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const current = files?.find((f) => f.path === selected);
  const additions = files?.reduce((n, f) => n + f.additions, 0) ?? 0;
  const deletions = files?.reduce((n, f) => n + f.deletions, 0) ?? 0;
  const baseline = run.baseline;

  return (
    <Section
      title="Code changes"
      hint="Files that differ from the repository as it was when the prompt was submitted. Edits made by you or other processes during the run also appear here; ScribeRun does not attribute authorship."
    >
      {baseline && baseline.status !== "complete" && (
        <Notice tone="info">
          {baseline.status === "unavailable"
            ? "File changes cannot be tracked for this run."
            : "The starting-state capture is partial: some changes may be missing or have no diff."}{" "}
          {baseline.note}
        </Notice>
      )}
      {!data ? (
        error ? (
          <Notice tone="error" role="alert">
            Cannot load changed files: {error}
          </Notice>
        ) : (
          <p className="muted" role="status">
            Loading…
          </p>
        )
      ) : data.files.length === 0 ? (
        <p className="muted">
          {run.code_changed
            ? "Changes were seen during the run, but none remain compared with the starting state."
            : live
              ? "No file changes observed yet."
              : "No file changes were observed."}
        </p>
      ) : (
        <>
          <p className="changes__summary">
            <strong>
              {data.total_changed} {data.total_changed === 1 ? "file" : "files"} changed
            </strong>
            <span className="count count--add">+{additions}</span>
            <span className="count count--del">−{deletions}</span>
            {data.truncated && (
              <span className="muted"> · showing {data.files.length} of {data.total_changed}</span>
            )}
          </p>
          <div className="changes">
            <nav className="changes__tree" aria-label="Changed files">
              <ul className="tree">
                {tree && (
                  <TreeLevel
                    node={tree}
                    selected={selected}
                    collapsed={collapsed}
                    onSelect={setSelected}
                    onToggle={toggle}
                  />
                )}
              </ul>
            </nav>
            {current && <DiffPane runId={run.run_id} file={current} />}
          </div>
        </>
      )}
    </Section>
  );
}
