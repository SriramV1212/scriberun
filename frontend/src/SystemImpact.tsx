/**
 * System impact: which parts of the system the run touched, as the agent describes them. Each
 * affected area is its name, a few concise technical points (what changed, then what that means),
 * and the files to open, as links into Files. Nothing is rated or labelled; the explanation is what
 * the report says, in the agent's order. Areas with nothing reported are not shown.
 */
import { listItems, RichText } from "./FileExplain";
import { FileLinks } from "./FileRefs";
import { Section } from "./Section";
import { IMPACT_LABELS } from "./format";
import { impactPaths, type Behavior, type ReportIndex } from "./report";
import type { RunDetail } from "./types";

/** A sentence per point, without its closing full stop. */
const point = (text: string) => text.replace(/[.;]$/, "");

export function SystemImpact({
  run,
  index,
  behaviors,
  changed,
}: {
  run: RunDetail;
  index: ReportIndex;
  behaviors: Behavior[];
  /** Which files this run changed; null until known. */
  changed: Set<string> | null;
}) {
  const impacts = run.report?.impacts ?? [];
  if (impacts.length === 0) return null;
  return (
    <Section labelledBy="impact-title" title="System impact" count={`${impacts.length} ${impacts.length === 1 ? "area" : "areas"}`}>
      <ul className="impacts">
        {impacts.map((impact, i) => {
          const label = IMPACT_LABELS[impact.category];
          const points = [...listItems(impact.summary), ...(impact.implication ? listItems(impact.implication) : [])];
          return (
            <li key={i} className="impact">
              <h3 className="impact__area">{label}</h3>
              <ul className="points" aria-label={`${label}: what changed`}>
                {points.map((text, k) => (
                  <li key={k}>
                    <RichText text={point(text)} />
                  </li>
                ))}
              </ul>
              <FileLinks runId={run.run_id} paths={impactPaths(impact, index, behaviors)} label={`Files for ${label}`} changed={changed} />
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
