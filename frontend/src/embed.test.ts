import { describe, expect, it } from "vitest";
import { DATA_ELEMENT_ID, embeddedBundle, embedBundle, hasDataElement, isRunBundle, serializeForScript } from "./embed";
import { applyExportOptions } from "./exporting";
import { bundleOf, fullReport, HOSTILE, hostileBundle, runOf } from "./test-bundles";
import { event } from "./test-fixtures";
import type { ExportOptions, RunBundle } from "./types";

const NOW = "2026-12-01T09:30:00Z";
const TEMPLATE = `<!doctype html><html><head><title>t</title><script id="${DATA_ELEMENT_ID}" type="application/json"></script><script type="module">/* app */</script></head><body></body></html>`;

/** The text inside the page's data element, the way a parser would find it: up to the first </script. */
const dataOf = (html: string) => {
  const open = html.indexOf(`id="${DATA_ELEMENT_ID}"`);
  const start = html.indexOf(">", open) + 1;
  return html.slice(start, html.indexOf("</script", start));
};

describe("serializeForScript", () => {
  it("writes the characters HTML treats specially as escapes, and reads back to the same value", () => {
    const text = serializeForScript(hostileBundle());
    for (const raw of ["<", ">", "&", String.fromCharCode(0x2028), String.fromCharCode(0x2029)]) expect(text).not.toContain(raw);
    expect(text).toContain("\\u003c/script\\u003e");
    expect(JSON.parse(text)).toEqual(hostileBundle());
  });
});

describe("embedBundle", () => {
  it("puts the bundle in the data element and nowhere else", () => {
    const bundle = bundleOf();
    const html = embedBundle(TEMPLATE, bundle);
    expect(html.startsWith(TEMPLATE.slice(0, TEMPLATE.indexOf("</script>")))).toBe(true);
    expect(html.endsWith(TEMPLATE.slice(TEMPLATE.indexOf("</script>")))).toBe(true);
    expect(JSON.parse(dataOf(html))).toEqual(bundle);
  });

  it("cannot be closed or opened by its content: hostile text adds no script or comment", () => {
    const html = embedBundle(TEMPLATE, hostileBundle());
    // Exactly the template's two scripts, whatever the data holds.
    expect(html.match(/<script/gi)).toHaveLength(2);
    expect(html.match(/<\/script/gi)).toHaveLength(2);
    expect(html).not.toContain("<!--");
    expect(JSON.parse(dataOf(html))).toEqual(hostileBundle());
    expect(JSON.parse(dataOf(html)).run.prompt).toContain(HOSTILE);
  });

  it("refuses a page that is not the viewer template", () => {
    expect(hasDataElement(TEMPLATE)).toBe(true);
    expect(hasDataElement("<html></html>")).toBe(false);
    expect(() => embedBundle("<html></html>", bundleOf())).toThrow(/no empty data element/);
    // A slot that already holds data is not an empty template.
    expect(() => embedBundle(embedBundle(TEMPLATE, bundleOf()), bundleOf())).toThrow();
  });

  it("is read back by the page from its data element", () => {
    const html = embedBundle(TEMPLATE, hostileBundle());
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(embeddedBundle(doc)).toEqual(hostileBundle());
    // The data element is never run: parsing the page created no other script's effect.
    expect((window as unknown as { __pwned?: string }).__pwned).toBeUndefined();
  });
});

describe("embeddedBundle", () => {
  const parse = (body: string) => new DOMParser().parseFromString(`<html><body>${body}</body></html>`, "text/html");
  it("is null for a page that holds no data, empty data or something else", () => {
    expect(embeddedBundle(parse(""))).toBeNull();
    expect(embeddedBundle(parse(`<script id="${DATA_ELEMENT_ID}" type="application/json"></script>`))).toBeNull();
    expect(embeddedBundle(parse(`<script id="${DATA_ELEMENT_ID}" type="application/json">not json</script>`))).toBeNull();
    expect(embeddedBundle(parse(`<script id="${DATA_ELEMENT_ID}" type="application/json">{"a":1}</script>`))).toBeNull();
    expect(isRunBundle(null)).toBe(false);
    expect(isRunBundle(bundleOf())).toBe(true);
  });
});

describe("what an export leaves out is absent from the embedded page, not merely hidden", () => {
  const MARKED = (): RunBundle => {
    const report = fullReport();
    report.summary = "MARK-summary";
    report.file_notes[0].role = "MARK-role";
    report.file_notes[0].logic_changes[0].after = "MARK-logic";
    report.operations[0].summary = "MARK-operation";
    report.review_guide.items[0].why = "MARK-priority";
    report.nodes[1].responsibility = "MARK-node";
    return bundleOf({
      run: runOf({ report, summary: "MARK-summary", title: "MARK-title", task_status: "MARK-status", repository: { id: "r", name: "sample-repo", path: "/MARK/path" } }),
      events: {
        total: 3,
        events: [
          event(1, "$ MARK-command --flag", { tool_name: "Bash" }),
          event(2, "Edit MARK-file.py"),
          event(3, "$ pytest MARK-test", { tool_name: "Bash", detail: { exit_code: 0, test_run: true } }),
        ],
      },
    });
  };
  const page = (options: ExportOptions) => embedBundle(TEMPLATE, applyExportOptions(MARKED(), options, NOW));
  const AGENT = ["MARK-summary", "MARK-role", "MARK-logic", "MARK-operation", "MARK-priority", "MARK-node", "MARK-title", "MARK-status"];
  const ACTIVITY = ["MARK-command", "MARK-file", "MARK-test", "/MARK/path"];

  it("has everything when both are included", () => {
    const html = page({ analysis: true, activity: true });
    for (const mark of [...AGENT, ...ACTIVITY]) expect(html).toContain(mark);
  });

  it("has no activity, command or path when the activity is left out", () => {
    const html = page({ analysis: true, activity: false });
    for (const mark of ACTIVITY) expect(html).not.toContain(mark);
    for (const mark of AGENT) expect(html).toContain(mark);
  });

  it("has nothing the agent wrote when the analysis is left out", () => {
    const html = page({ analysis: false, activity: true });
    for (const mark of AGENT) expect(html).not.toContain(mark);
    for (const mark of ACTIVITY) expect(html).toContain(mark);
  });

  it("has neither when both are left out", () => {
    const html = page({ analysis: false, activity: false });
    for (const mark of [...AGENT, ...ACTIVITY]) expect(html).not.toContain(mark);
    // The prompt and the diffs are always there.
    expect(html).toContain("Reject empty names in greet()");
    expect(html).toContain("raise ValueError");
  });
});
