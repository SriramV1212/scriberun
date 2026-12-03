/**
 * The agent's explanation of one file, above its diff: what to check, what the file is for, why
 * it changed, one line per logic change (opened on request and linked to the code it explains),
 * and the files it works with. Everything here is a claim; the diff below it is the evidence, so
 * the agent's own labels (such as "cosmetic") never hide or dim anything.
 */
import { useId } from "react";
import { BehaviorComparison } from "./Comparison";
import type { Location } from "./diff";
import { changesForPath, fileLinks, type Explained, type ReportIndex, type ReviewPriority } from "./report";
import { Disclosure, PathText } from "./ui";
import type { ChangedFile, ChangeType, RunDetail, Significance } from "./types";

/** A review priority with its number on the overview. */
export interface NumberedItem {
  n: number;
  item: ReviewPriority;
}

export const SIGNIFICANCE_LABEL: Record<Significance, string> = {
  behavior: "Behavior change",
  supporting: "Supporting change",
  cosmetic: "Cosmetic change",
};

// -------------------------------------------------------------------------------------------------
// What to check
// -------------------------------------------------------------------------------------------------

function Checks({ items, note }: { items: NumberedItem[]; note: string | null }) {
  if (items.length === 0 && !note) return null;
  return (
    <ul className="checks" aria-label="What to check">
      {items.map(({ n, item }) => (
        <li key={n} className="check">
          <span className={`check__no${item.high ? " check__no--high" : ""}`} title="Its number under Review first on the overview">
            {n}
          </span>
          <div className="check__body">
            <p className="check__title">
              {item.title}
              {item.high && <span className="priority__high">High</span>}
            </p>
            {item.check && (
              <p className="check__text">
                <span className="priority__label">Check:</span> {item.check}
              </p>
            )}
          </div>
        </li>
      ))}
      {note && (
        <li className="check">
          <span className="check__no check__no--plain" aria-hidden="true" />
          <p className="check__text check__body">
            <span className="priority__label">Check:</span> {note}
          </p>
        </li>
      )}
    </ul>
  );
}

// -------------------------------------------------------------------------------------------------
// Logic changes
// -------------------------------------------------------------------------------------------------

/** Where a change is in the diff, said plainly; a found change offers to show it. */
function LocationNote({
  location,
  onShow,
}: {
  location: Location | null | undefined;
  onShow: () => void;
}) {
  if (location === undefined) return null;
  if (location === null) return <p className="logic__where">No diff to link to.</p>;
  if (location.status === "found") {
    return (
      <p className="logic__where">
        <button type="button" className="text-button text-button--accent" onClick={onShow}>
          Show in the diff
        </button>
      </p>
    );
  }
  if (location.status === "ambiguous") {
    return <p className="logic__where">Matches {location.sections} places in the diff, so none is highlighted.</p>;
  }
  return <p className="logic__where">Not found in the diff.</p>;
}

function Fact({ label, children }: { label: string; children: string }) {
  return (
    <div className="logic__fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function LogicItem({
  change,
  i,
  location,
  active,
  open,
  changeType,
  onToggle,
  onShow,
}: {
  change: Explained;
  i: number;
  location: Location | null | undefined;
  active: boolean;
  open: boolean;
  changeType: ChangeType | null;
  onToggle: () => void;
  onShow: () => void;
}) {
  const panel = useId();
  const hasBefore = Boolean(change.before) && changeType !== "added";
  return (
    <li id={`logic-${i}`} className={`logic__item${active ? " logic__item--active" : ""}`}>
      <button type="button" className="logic__row" aria-expanded={open} aria-controls={panel} onClick={onToggle}>
        <span className="logic__no" aria-hidden="true">
          {i + 1}
        </span>
        <span className="logic__title">{change.title}</span>
        {change.significance !== "behavior" && (
          <span className="logic__kind">{change.significance === "cosmetic" ? "Cosmetic" : "Supporting"}</span>
        )}
        <span className="disclosure__chevron" aria-hidden="true" />
      </button>
      <div id={panel} className="logic__panel" hidden={!open}>
        <dl className="logic__facts">
          {hasBefore && <Fact label="Before">{change.before!}</Fact>}
          <Fact label={hasBefore ? "Now" : "What it does"}>{change.after}</Fact>
          {change.why && <Fact label="Why">{change.why}</Fact>}
          {change.consequences && <Fact label="Watch for">{change.consequences}</Fact>}
        </dl>
        {change.symbols.length > 0 && (
          <p className="logic__symbols">
            {change.symbols.map((symbol) => (
              <code key={symbol}>{symbol}</code>
            ))}
          </p>
        )}
        <LocationNote location={location} onShow={onShow} />
      </div>
    </li>
  );
}

export function LogicChanges({
  changes,
  locations,
  active,
  opened,
  changeType,
  onToggle,
  onShow,
}: {
  changes: Explained[];
  /** Per change; undefined while the diff loads, null when there is no diff. */
  locations: (Location | null | undefined)[];
  active: number | null;
  opened: Set<number>;
  changeType: ChangeType | null;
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
          active={active === i}
          open={opened.has(i)}
          changeType={changeType}
          onToggle={() => onToggle(i)}
          onShow={() => onShow(i)}
        />
      ))}
    </ol>
  );
}

// -------------------------------------------------------------------------------------------------
// Files that work together
// -------------------------------------------------------------------------------------------------

/**
 * How a linked file relates to this run. Whether it changed comes from what ScribeRun observed
 * when the run was observed; otherwise only from the report, and it says so.
 */
function linkStatus(path: string, index: ReportIndex, observed: Map<string, ChangedFile> | null): string | null {
  if (observed?.has(path)) return "Changed";
  if (index.contextByPath.has(path)) return "Read but not changed";
  if (observed) return "Not changed in this run";
  return index.noteByPath.has(path) ? "Changed, per the report" : null;
}

export function WorksWith({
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
  const links = fileLinks(path, index);
  if (links.length === 0) return null;
  return (
    <section className="works" aria-label="Works with">
      <Disclosure summary={`Works with ${links.length === 1 ? "1 file" : `${links.length} files`}`}>
        <ul className="works__list">
          {links.map((link) => {
            const status = linkStatus(link.path, index, observed);
            return (
              <li key={link.path}>
                <button type="button" className="works__item" onClick={() => onOpen(link.path)}>
                  <span className="works__path">
                    <span className="works__dir" aria-hidden="true">
                      {link.direction === "out" ? "→" : "←"}
                    </span>
                    <span className="sr-only">{link.direction === "out" ? "Uses " : "Used by "}</span>
                    <PathText path={link.path} />
                    {status && <span className="works__status">{status}</span>}
                  </span>
                  <span className="works__how">{link.how}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </Disclosure>
    </section>
  );
}

// -------------------------------------------------------------------------------------------------
// The whole explanation
// -------------------------------------------------------------------------------------------------

const WHY_LABEL: Record<ChangeType, string> = {
  added: "Why it was added",
  modified: "Why it changed",
  deleted: "Why it was removed",
};

export function FileExplain({
  path,
  file,
  index,
  observed,
  items,
  changes,
  locations,
  active,
  opened,
  onToggle,
  onShow,
  onOpen,
}: {
  path: string;
  file: ChangedFile | null;
  index: ReportIndex;
  observed: Map<string, ChangedFile> | null;
  items: NumberedItem[];
  changes: Explained[];
  locations: (Location | null | undefined)[];
  active: number | null;
  opened: Set<number>;
  onToggle: (i: number) => void;
  onShow: (i: number) => void;
  onOpen: (path: string) => void;
}) {
  const note = index.noteByPath.get(path) ?? null;
  const changeType = file?.change_type ?? null;
  const fromComponents = changes.length > 0 && changes[0].from === "component";

  return (
    <section className="explain" aria-label="Agent's explanation of this file">
      <h3 className="explain__title">
        The agent's explanation
        {note?.significance && <span className="explain__kind"> · {SIGNIFICANCE_LABEL[note.significance]}</span>}
      </h3>

      <Checks items={items} note={note?.review ?? null} />

      {note && <p className="explain__role">{note.role}</p>}
      {note?.why && (
        <p className="explain__why">
          <span className="explain__label">{WHY_LABEL[changeType ?? "modified"]}</span> {note.why}
        </p>
      )}
      {note?.change && changes.length === 0 && <p className="explain__why">{note.change}</p>}

      {changes.length > 0 && (
        <>
          {fromComponents && <p className="explain__hint">Taken from the components this older report describes.</p>}
          <LogicChanges
            changes={changes}
            locations={locations}
            active={active}
            opened={opened}
            changeType={changeType}
            onToggle={onToggle}
            onShow={onShow}
          />
        </>
      )}

      <WorksWith path={path} index={index} observed={observed} onOpen={onOpen} />
    </section>
  );
}

/**
 * Before/after comparisons that span files and include this one, closed unless asked for. They
 * need the full width (a diagram has one column per component).
 */
export function Comparisons({
  run,
  path,
  index,
  openChange,
}: {
  run: RunDetail;
  path: string;
  index: ReportIndex;
  openChange: string | null;
}) {
  const comparisons = changesForPath(index, path);
  if (comparisons.length === 0) return null;
  return (
    <section className="compare" aria-label="Behavior across files">
      {comparisons.map((change) => (
        <Disclosure
          key={change.id}
          summary={
            <>
              <span className="compare__kind">Before and after, across files</span> {change.title}
            </>
          }
          defaultOpen={change.id === openChange}
        >
          <BehaviorComparison run={run} change={change} index={index} />
        </Disclosure>
      ))}
    </section>
  );
}
