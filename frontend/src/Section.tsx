/**
 * One section of the Overview: a heading, an optional count beside it, and its content under it.
 * Every section looks the same, so the page reads as one list of headings.
 */
import type { ReactNode } from "react";

export function Section({
  labelledBy,
  title,
  aside,
  count,
  children,
}: {
  /** The id of the element that names the section for assistive technology. */
  labelledBy: string;
  title: string;
  /** Something that belongs beside the title but is not part of its name (an info button, a mark). */
  aside?: ReactNode;
  /** A quiet count beside the heading, such as "12 files". */
  count?: string;
  children: ReactNode;
}) {
  return (
    <section className="sec" aria-labelledby={labelledBy}>
      <h2 className="sec__title">
        <span id={labelledBy}>{title}</span>
        {aside}
        {count && <span className="sec__count">{count}</span>}
      </h2>
      <div className="sec__body">{children}</div>
    </section>
  );
}
