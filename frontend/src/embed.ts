/**
 * How an exported run travels inside the viewer page.
 *
 * The viewer is one HTML file. Its data is a `<script type="application/json">` element, which the
 * browser never runs, holding the filtered `RunBundle`. Two things make that safe for any content:
 * the JSON is written with `<`, `>`, `&` and the two line-separator characters escaped, so no diff,
 * prompt or report text can close the element or open a comment (`</script>`, `<!--`), and the page
 * only ever reads the element back with `JSON.parse` and shows the result as text.
 */
import type { RunBundle } from "./types";

/** The id of the data element in the viewer page. */
export const DATA_ELEMENT_ID = "scriberun-data";

/**
 * The empty data element in the viewer template. It is the first script in the page, before the
 * application code that mentions it, so the first match is always the real element.
 */
const EMPTY_DATA_ELEMENT = /(<script id="scriberun-data" type="application\/json">)(<\/script>)/;

/** The two Unicode line separators, which some parsers treat as line ends inside text. */
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
const UNSAFE_IN_SCRIPT = new RegExp(`[<>&${LINE_SEPARATOR}${PARAGRAPH_SEPARATOR}]`, "g");

/** JSON that is safe inside a script element: the characters HTML treats specially are escapes. */
export function serializeForScript(value: unknown): string {
  return JSON.stringify(value).replace(UNSAFE_IN_SCRIPT, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Whether this text is the viewer template, with its empty data element ready for a run. */
export const hasDataElement = (template: string): boolean => EMPTY_DATA_ELEMENT.test(template);

/** The viewer template with the bundle in its data element. */
export function embedBundle(template: string, bundle: RunBundle): string {
  const match = EMPTY_DATA_ELEMENT.exec(template);
  if (!match) throw new Error("The viewer template has no empty data element, so the run cannot be added to it.");
  const at = match.index + match[1].length;
  return template.slice(0, at) + serializeForScript(bundle) + template.slice(at);
}

/** Whether parsed JSON has the parts of a run bundle that the viewer reads. */
export function isRunBundle(value: unknown): value is RunBundle {
  const bundle = value as Partial<RunBundle> | null;
  return (
    typeof bundle === "object" &&
    bundle !== null &&
    typeof bundle.bundle_version === "number" &&
    typeof bundle.run?.run_id === "string" &&
    Array.isArray(bundle.events?.events) &&
    Array.isArray(bundle.files?.files) &&
    typeof bundle.diffs === "object" &&
    bundle.diffs !== null
  );
}

/** The bundle in this page's data element, or null when the page is not an export. */
export function embeddedBundle(doc: Document = document): RunBundle | null {
  const text = doc.getElementById(DATA_ELEMENT_ID)?.textContent?.trim();
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRunBundle(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
