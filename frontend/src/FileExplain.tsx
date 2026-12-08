/**
 * The agent's explanation of one file, above its diff, as full-width sections in a fixed order:
 * What this file does, What changed, Why, Logic changes and Related files. Each logic change opens and
 * closes with its chevron, shows how the code behaved before and after side by side, and has one
 * navigation action, "Show in diff", which highlights the lines it describes. The number before
 * its title is repeated in the diff's gutter. Everything here comes from the agent's report and is
 * labelled so for assistive technology; the diff below is what ScribeRun observed.
 */
import { useState, type ReactNode } from "react";
import type { Location } from "./diff";
import { fileLinks, type Explained, type ReportIndex } from "./report";
import type { ChangedFile, ChangeType, ContextFile } from "./types";

/** How many related files show before the rest are folded away. */
const RELATED_SHOWN = 5;

const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Whether a text only says what one of the others already says (its words are contained in
 * theirs). Each fact is shown once: a later part that repeats an earlier one is left out.
 */
export function repeats(text: string, others: (string | null | undefined)[]): boolean {
  const mine = words(text);
  return mine === "" || others.some((other) => other != null && words(other).includes(mine));
}

// -------------------------------------------------------------------------------------------------
// Text
// -------------------------------------------------------------------------------------------------

/**
 * The agent's text with `backticked` names shown as code. Everything stays a text node: report
 * text is never parsed as HTML.
 */
export function RichText({ text }: { text: string }) {
  const parts = text.split(/`([^`\n]+)`/);
  return (
    <>
      {parts.map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part))}
    </>
  );
}

/** Split at "; ", but not inside parentheses or backticks: "tables (a, b; c) and indexes" is one. */
function splitClauses(text: string): string[] {
  const clauses: string[] = [];
  let depth = 0;
  let code = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "`") code = !code;
    else if (code) continue;
    else if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === ";" && depth === 0 && /\s/.test(text[i + 1] ?? "")) {
      clauses.push(text.slice(start, i));
      start = i + 1;
    }
  }
  clauses.push(text.slice(start));
  return clauses.map((s) => s.trim()).filter(Boolean);
}

/**
 * Split a summary that lists several changes into its items: one per line, or separated by
 * semicolons. A single statement stays a single item.
 */
export function listItems(text: string): string[] {
  const lines = text.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  if (lines.length > 1) return lines.map((line) => line.replace(/^[-*•]\s*/, ""));
  const clauses = splitClauses(text);
  // Clauses of one sentence become items of a list: each starts with a capital.
  return clauses.length > 1 ? clauses.map((c) => c.charAt(0).toUpperCase() + c.slice(1)) : [text.trim()];
}

/** Text that may list several things: bullets when it does, a paragraph when it does not. */
function Prose({ text, list = false }: { text: string; list?: boolean }) {
  const items = list ? listItems(text) : [text];
  if (items.length === 1) {
    return (
      <p className="explain__text">
        <RichText text={items[0]} />
      </p>
    );
  }
  return (
    <ul className="explain__bullets">
      {items.map((item, i) => (
        <li key={i}>
          <RichText text={item.replace(/[.;]$/, "")} />
        </li>
      ))}
    </ul>
  );
}

/**
 * One part of the explanation under its heading (with a control at its right). A `row` part puts
 * its heading in the label column beside its content on wide screens; the others span the width.
 */
function Part({ title, action, row = false, children }: { title: string; action?: ReactNode; row?: boolean; children: ReactNode }) {
  return (
    <section className={`explain__part${row ? " explain__part--row" : ""}`} aria-label={title}>
      {action ? (
        <div className="explain__titlebar">
          <h3 className="explain__title">{title}</h3>
          {action}
        </div>
      ) : (
        <h3 className="explain__title">{title}</h3>
      )}
      {children}
    </section>
  );
}

// -------------------------------------------------------------------------------------------------
// Logic changes
// -------------------------------------------------------------------------------------------------

/**
 * The one navigation action of a logic change. A change not found in exactly one place says why
 * instead, and never points at a guessed line.
 */
function ShowInDiff({
  title,
  location,
  line,
  onShow,
}: {
  title: string;
  location: Location | null | undefined;
  line: number | null;
  onShow: () => void;
}) {
  if (location === undefined || location === null) return null;
  if (location.status === "found") {
    return (
      <button
        type="button"
        className="logic__show"
        onClick={onShow}
        aria-label={`Show in diff: ${title}${line !== null ? `, line ${line}` : ""}`}
      >
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">
          <path d="M8 3v9M4 8.5 8 12.5l4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Show in diff
        {line !== null && <span className="logic__line">line {line}</span>}
      </button>
    );
  }
  return (
    <span
      className="logic__nolink"
      title={
        location.status === "ambiguous"
          ? "The code this refers to appears in several places, so none is highlighted."
          : "The names and snippets the agent gave were not found in the captured diff."
      }
    >
      {location.status === "ambiguous" ? `In ${location.sections} places in the diff` : "Not found in the diff"}
    </span>
  );
}

function LogicItem({
  change,
  i,
  location,
  line,
  active,
  open,
  changeType,
  fileWhy,
  onToggle,
  onShow,
}: {
  change: Explained;
  i: number;
  location: Location | null | undefined;
  line: number | null;
  active: boolean;
  open: boolean;
  changeType: ChangeType | null;
  /** The file's own reason, so a change that only repeats it does not say it again. */
  fileWhy: string | null;
  onToggle: () => void;
  onShow: () => void;
}) {
  const panel = `logic-panel-${i}`;
  const hasBefore = Boolean(change.before) && changeType !== "added";
  // What is said once is not said again: the file's own reason, or the comparison above.
  const said = [fileWhy, change.after, change.before];
  const why = change.why && !repeats(change.why, said) ? change.why : null;
  const effect = change.consequences && !repeats(change.consequences, [...said, change.why]) ? change.consequences : null;
  return (
    <li id={`logic-${i}`} className={`logic__item${active ? " logic__item--active" : ""}`}>
      <div className="logic__head">
        <button type="button" className="logic__toggle" aria-expanded={open} aria-controls={panel} onClick={onToggle}>
          <span className="chevron" aria-hidden="true" />
          <span className="logic__no" aria-hidden="true">
            {i + 1}
          </span>
          <span className="logic__title">{change.title}</span>
          {change.significance !== "behavior" && (
            <span className="logic__kind">{change.significance === "cosmetic" ? "Cosmetic" : "Supporting"}</span>
          )}
        </button>
        <ShowInDiff title={change.title} location={location} line={line} onShow={onShow} />
      </div>
      <div id={panel} className="logic__body" hidden={!open}>
        {hasBefore ? (
          <div className="logic__compare">
            <div className="logic__side logic__side--before">
              <h4 className="logic__label">Before</h4>
              <p>
                <RichText text={change.before!} />
              </p>
            </div>
            <div className="logic__side logic__side--after">
              <h4 className="logic__label">After</h4>
              <p>
                <RichText text={change.after} />
              </p>
            </div>
          </div>
        ) : (
          <p className="logic__text">
            <RichText text={change.after} />
          </p>
        )}
        {effect && (
          <p className="logic__meta">
            <span className="logic__meta-label">Effect:</span> <RichText text={effect} />
          </p>
        )}
        {why && (
          <p className="logic__meta">
            <span className="logic__meta-label">Why:</span> <RichText text={why} />
          </p>
        )}
        {change.symbols.length > 0 && (
          <p className="logic__meta logic__code">
            <span className="logic__meta-label">Code:</span>{" "}
            {change.symbols.map((symbol, k) => (
              <span key={k}>
                {k > 0 && ", "}
                <code>{symbol}</code>
              </span>
            ))}
          </p>
        )}
      </div>
    </li>
  );
}

export function LogicChanges({
  changes,
  locations,
  lines,
  active,
  opened,
  changeType,
  fileWhy,
  onToggle,
  onShow,
}: {
  changes: Explained[];
  /** Per change; undefined while the diff loads, null when there is no diff. */
  locations: (Location | null | undefined)[];
  /** Per change, the line it starts at when found (for assistive technology). */
  lines: (number | null)[];
  active: number | null;
  opened: Set<number>;
  changeType: ChangeType | null;
  fileWhy: string | null;
  onToggle: (i: number) => void;
  onShow: (i: number) => void;
}) {
  return (
    <ol className="logic" aria-label="Logic changes">
      {changes.map((change, i) => (
        <LogicItem
          key={i}
          change={change}
          i={i}
          location={locations[i]}
          line={lines[i] ?? null}
          active={active === i}
          open={opened.has(i)}
          changeType={changeType}
          fileWhy={fileWhy}
          onToggle={() => onToggle(i)}
          onShow={() => onShow(i)}
        />
      ))}
    </ol>
  );
}

/** Logic changes that open on arrival: those that change behavior. The rest stay one line. */
export function initiallyOpen(changes: Explained[]): Set<number> {
  return new Set(changes.flatMap((change, i) => (change.significance === "behavior" ? [i] : [])));
}

// -------------------------------------------------------------------------------------------------
// Files that work together
// -------------------------------------------------------------------------------------------------

/**
 * How a linked file relates to this run. Whether it changed comes from what ScribeRun observed
 * when the run was observed.
 */
function linkStatus(path: string, index: ReportIndex, observed: Map<string, ChangedFile> | null): string | null {
  if (observed?.has(path)) return null; // changed, like most of what is listed: nothing to add
  if (index.contextByPath.has(path)) return "read, not changed";
  if (observed) return "not changed in this run";
  return null;
}

function RelatedRow({
  path,
  direction,
  how,
  status,
  onOpen,
}: {
  path: string;
  direction: "out" | "in";
  how: string;
  status: string | null;
  onOpen: (path: string) => void;
}) {
  return (
    <li className="related__row">
      <span className="related__dir">{direction === "out" ? "Uses" : "Used by"}</span>
      <button type="button" className="related__link" onClick={() => onOpen(path)} title={path}>
        {path.split("/").pop()}
      </button>
      <span className="related__how">
        <RichText text={how} />
        {status && <span className="related__status"> ({status})</span>}
      </span>
    </li>
  );
}

export function RelatedFiles({
  path,
  index,
  observed,
  onOpen,
}: {
  path: string;
  index: ReportIndex;
  observed: Map<string, ChangedFile> | null;
  onOpen: (path: string) => void;
}) {
  const [all, setAll] = useState(false);
  const links = fileLinks(path, index);
  if (links.length === 0) return null;
  const shown = all ? links : links.slice(0, RELATED_SHOWN);
  return (
    <Part title="Related files" row>
      <ul className="related" aria-label="Related files">
        {shown.map((link) => (
          <RelatedRow
            key={link.path}
            path={link.path}
            direction={link.direction}
            how={link.how}
            status={linkStatus(link.path, index, observed)}
            onOpen={onOpen}
          />
        ))}
      </ul>
      {links.length > RELATED_SHOWN && (
        <button type="button" className="text-button explain__more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${links.length - RELATED_SHOWN} more`}
        </button>
      )}
    </Part>
  );
}

// -------------------------------------------------------------------------------------------------
// The whole explanation
// -------------------------------------------------------------------------------------------------

const WHY_TITLE: Record<ChangeType, string> = {
  added: "Why it was added",
  modified: "Why",
  deleted: "Why it was removed",
};

export function FileExplain({
  id,
  path,
  file,
  index,
  observed,
  changes,
  locations,
  lines,
  active,
  opened,
  onToggle,
  onAll,
  onShow,
  onOpen,
}: {
  id: string;
  path: string;
  file: ChangedFile | null;
  index: ReportIndex;
  observed: Map<string, ChangedFile> | null;
  changes: Explained[];
  locations: (Location | null | undefined)[];
  lines: (number | null)[];
  active: number | null;
  opened: Set<number>;
  onToggle: (i: number) => void;
  /** Open (true) or close (false) every logic change. */
  onAll: (open: boolean) => void;
  onShow: (i: number) => void;
  onOpen: (path: string) => void;
}) {
  const note = index.noteByPath.get(path) ?? null;
  // Like the diff's control: "Expand all" only once everything is closed.
  const allClosed = changes.every((_, i) => !opened.has(i));
  const changeType = file?.change_type ?? null;
  const fromComponents = changes.length > 0 && changes[0].from === "component";
  // Each part says what the ones before it do not.
  const role = note?.role ?? "";
  const change = note?.change && !repeats(note.change, [role]) ? note.change : null;
  const why = note?.why && !repeats(note.why, [role, note.change]) ? note.why : null;
  const review =
    note?.review && !repeats(note.review, [role, note.change, note.why, ...changes.flatMap((c) => [c.after, c.why, c.consequences])])
      ? note.review
      : null;

  return (
    <section className="explain" id={id} aria-label="Agent's explanation of this file">
      {/* Short prose, stacked in rows: kept tight together so a one-line answer does not cost a screen. */}
      {note && (
        <div className="explain__rows">
          <Part title={changeType === "deleted" ? "What this file did" : "What this file does"} row>
            <Prose text={note.role} list />
          </Part>
          {change && (
            <Part title="What changed" row>
              <Prose text={change} list />
            </Part>
          )}
          {why && (
            <Part title={WHY_TITLE[changeType ?? "modified"]} row>
              <Prose text={why} />
            </Part>
          )}
        </div>
      )}
      {changes.length > 0 && (
        <Part
          title="Logic changes"
          action={
            changes.length > 1 && (
              <button type="button" className="text-button" onClick={() => onAll(allClosed)}>
                {allClosed ? "Expand all" : "Collapse all"}
              </button>
            )
          }
        >
          {fromComponents && <p className="explain__hint">From the components this older report describes.</p>}
          <LogicChanges
            changes={changes}
            locations={locations}
            lines={lines}
            active={active}
            opened={opened}
            changeType={changeType}
            fileWhy={note?.why ?? null}
            onToggle={onToggle}
            onShow={onShow}
          />
        </Part>
      )}
      {(review || fileLinks(path, index).length > 0) && (
        <div className="explain__rows">
          {review && (
            <Part title="What to check" row>
              <Prose text={review} />
            </Part>
          )}
          <RelatedFiles path={path} index={index} observed={observed} onOpen={onOpen} />
        </div>
      )}
    </section>
  );
}

/** The explanation area of a file the report does not explain: said once, in the same place. */
export function NoExplanation({ reason }: { reason: string }) {
  return (
    <section className="explain" aria-label="Agent's explanation of this file">
      <p className="explain__hint explain__none">{reason}</p>
    </section>
  );
}

/** An unchanged file the agent listed as context: its role and why it matters, never its contents. */
export function ContextExplain({
  context,
  index,
  observed,
  onOpen,
}: {
  context: ContextFile;
  index: ReportIndex;
  observed: Map<string, ChangedFile> | null;
  onOpen: (path: string) => void;
}) {
  const users = index.linkedFrom.get(context.path) ?? [];
  return (
    <section className="explain" aria-label="Agent's explanation of this file">
      <div className="explain__rows">
        <Part title="What this file does" row>
          <Prose text={context.role} list />
        </Part>
        <Part title="Why it matters here" row>
          <Prose text={context.relevance} />
        </Part>
        {users.length > 0 && (
          <Part title="Related files" row>
            <ul className="related" aria-label="Related files">
              {users.map((user) => (
                <RelatedRow key={user.path} path={user.path} direction="in" how={user.how} status={null} onOpen={onOpen} />
              ))}
            </ul>
          </Part>
        )}
      </div>
      <p className="explain__hint explain__note">
        {observed ? "ScribeRun saw no change to this file, so there is no diff. " : ""}
        This describes the file as Claude read it during the task. ScribeRun keeps no copy, and it may have changed
        since.
      </p>
    </section>
  );
}
