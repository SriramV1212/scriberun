/**
 * Caveats and limitations: what the reader should know before relying on the result. Test problems
 * ScribeRun observed carry the Observed mark; the rest is the agent's own report. Separate from
 * Next steps, which is what the developer has to do. Every item is shown whole; past a handful the
 * rest sit behind one control. With nothing to say, the section is not shown.
 */
import { useState } from "react";
import type { Concern } from "./Checks";
import { RichText } from "./FileExplain";
import { Section } from "./Section";
import { ObservedMark } from "./ui";

const SHOWN = 6;

export function Caveats({ items }: { items: Concern[] }) {
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, SHOWN);
  return (
    <Section labelledBy="caveats-title" title="Caveats and limitations">
      <ul className="points" aria-label="Caveats and limitations">
        {shown.map((item, i) => (
          <li key={i}>
            {item.source === "observed" && (
              <>
                <ObservedMark />{" "}
              </>
            )}
            {typeof item.text === "string" ? <RichText text={item.text} /> : item.text}
          </li>
        ))}
      </ul>
      {items.length > SHOWN && (
        <button type="button" className="text-button text-button--accent sec__more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${items.length - SHOWN} more`}
        </button>
      )}
    </Section>
  );
}
