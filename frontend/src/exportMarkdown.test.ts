import { describe, expect, it } from "vitest";
import { applyExportOptions, DEFAULT_EXPORT_OPTIONS } from "./exporting";
import { fenced, OBSERVED, REPORTED, toMarkdown } from "./exportMarkdown";
import { bundleOf, CHANGED_FILES, DIFF_GREETER, DIFF_README, diffOf, PROMPT, runOf, TEST_EVENTS } from "./test-bundles";
import { event, file, fileList } from "./test-fixtures";
import type { ExportOptions, RunBundle } from "./types";

const NOW = "2026-12-01T09:30:00Z";
const render = (bundle: RunBundle, options: ExportOptions = DEFAULT_EXPORT_OPTIONS) => toMarkdown(applyExportOptions(bundle, options, NOW));
const BLIND = { analysis: false, activity: false };
const EVERYTHING = { analysis: true, activity: true };

describe("golden files", () => {
  it("a full run with the default options", async () => {
    await expect(render(bundleOf())).toMatchFileSnapshot("./__golden__/full.md");
  });

  it("a full run with the activity included", async () => {
    await expect(render(bundleOf(), EVERYTHING)).toMatchFileSnapshot("./__golden__/full-with-activity.md");
  });

  it("a blind review: no analysis", async () => {
    await expect(render(bundleOf(), BLIND)).toMatchFileSnapshot("./__golden__/blind.md");
  });

  it("a run with no report and nothing changed", async () => {
    const bundle = bundleOf({
      run: runOf({ report: null, report_status: "missing", title: null, summary: null, task_status: null, files_changed: 0, snapshot_at: null, state: "stopped" }),
      events: { events: [], total: 0 },
      files: fileList([]),
      diffs: {},
    });
    await expect(render(bundle)).toMatchFileSnapshot("./__golden__/empty.md");
  });

  it("a run only the report knows about", async () => {
    const bundle = bundleOf({
      run: runOf({ state: "unobserved", files_changed: 0, claude_session_id: null, prompt: null, baseline: null, snapshot_at: null, stopped_at: null }),
      events: { events: [], total: 0 },
      files: fileList([]),
      diffs: {},
    });
    await expect(render(bundle)).toMatchFileSnapshot("./__golden__/report-only.md");
  });

  it("a run whose capture was cut short", async () => {
    const list = fileList([file("big.py", { diff_truncated: true, additions: 9000, deletions: 0 }), file("a.py")]);
    const bundle = bundleOf({
      run: runOf({ report: null, report_status: "missing", title: null, summary: null, task_status: null, changes_truncated: true, state: "running", stopped_at: null }),
      files: { ...list, truncated: true, total_changed: 900 },
      events: { events: TEST_EVENTS.slice(0, 2), total: 40 },
      diffs: { "big.py": diffOf("big.py", "--- a/big.py\n+++ b/big.py\n@@ -0,0 +1 @@\n+x = 1\n", { diff_truncated: true }), "a.py": diffOf("a.py", "") },
    });
    await expect(render(bundle, EVERYTHING)).toMatchFileSnapshot("./__golden__/truncated.md");
  });

  it("a file whose diff is no longer stored", async () => {
    const bundle = bundleOf({
      run: runOf({ report: null, report_status: "missing", title: null, summary: null, task_status: null }),
      files: fileList([file("gone.py", { has_diff: false }), CHANGED_FILES[3]]),
      diffs: { "greeter.py": diffOf("greeter.py", DIFF_GREETER) },
    });
    await expect(render(bundle)).toMatchFileSnapshot("./__golden__/expired.md");
  });
});

describe("what is copied unchanged", () => {
  it("includes every captured diff byte for byte, in every mode", () => {
    const bundle = bundleOf();
    for (const options of [DEFAULT_EXPORT_OPTIONS, BLIND, EVERYTHING]) {
      const md = render(bundle, options);
      for (const entry of Object.values(bundle.diffs)) expect(md).toContain(`${entry.diff}`);
    }
  });

  it("uses fences that a diff with code fences cannot close", () => {
    const md = render(bundleOf());
    // DIFF_README contains a run of four backticks, so its fence has five.
    expect(md).toContain(`\`\`\`\`\`diff\n${DIFF_README}\`\`\`\`\``);
    expect(fenced("a ``` b")).toBe("````\na ``` b\n````");
    expect(fenced("plain\n", "text")).toBe("```text\nplain\n```");
  });

  it("includes the prompt unchanged, in a fence its own backticks cannot close", () => {
    const md = render(bundleOf());
    expect(md).toContain(`\`\`\`\`text\n${PROMPT}\n\`\`\`\``);
  });
});

describe("what this file does", () => {
  it("is a list under the file when the agent wrote one line per responsibility, and one line otherwise", () => {
    const bundle = bundleOf();
    bundle.run.report!.file_notes[0].role = "Reads events (`consume_events()`)\nSkips duplicates (`is_duplicate()`)";
    const md = render(bundle);
    expect(md).toContain("- **What this file does:**\n  - Reads events (`consume_events()`)\n  - Skips duplicates (`is_duplicate()`)");
    expect(md).toContain("- **What this file does:** Tests greet().");
    expect(md).not.toContain("**Role:**");
  });
});

describe("observed and reported content stay apart", () => {
  it("labels the agent's explanation separately from the observed change, in every file", () => {
    const md = render(bundleOf());
    expect(md.match(new RegExp(`\\*\\*${OBSERVED}:\\*\\*`, "g"))).toHaveLength(5);
    const section = md.slice(md.indexOf("### `greeter.py`"));
    expect(section.indexOf(`**${OBSERVED}:**`)).toBeLessThan(section.indexOf(`**${REPORTED}:**`));
  });

  it("puts the agent's whole report under a heading that says it is not verified", () => {
    const md = render(bundleOf());
    expect(md).toContain("## Agent report · reported by the agent, not verified");
    expect(md.indexOf("greet() now rejects empty names")).toBeGreaterThan(md.indexOf("## Agent report"));
  });

  it("keeps the agent's headings from changing the file's structure", () => {
    const md = render(bundleOf());
    expect(md).toContain("> ## Not a heading");
    expect(md.split("\n").filter((line) => line === "## Not a heading")).toHaveLength(0);
  });

  it("lists the agent's reported checks apart from the observed test results", () => {
    const md = render(bundleOf());
    expect(md).toContain("## Test results · observed by ScribeRun");
    expect(md).toContain("### Checks the agent says it ran");
    expect(md).toContain("Result unclear (exit 0)");
    expect(md).toContain("Failed (exit 1)");
  });

  it("does not repeat routine steps as required actions", () => {
    const md = render(bundleOf());
    expect(md).toContain("Run the data migration.");
    expect(md).not.toContain("Commit the change.");
  });
});

describe("without the agent's analysis", () => {
  const md = render(bundleOf(), BLIND);

  it("says nothing the agent wrote", () => {
    for (const text of ["greet() now rejects empty names", "Reject empty names", "Builds the greeting text", "Greeting a user", "New exception", "Raise instead of returning None", REPORTED, "Agent report", "Greeting"]) {
      // "Reject empty names" is also in the prompt, so look for the agent's own wording only.
      if (text === "Reject empty names") continue;
      expect(md).not.toContain(text);
    }
  });

  it("matches the export of a run that never had a report", () => {
    const bare = render(bundleOf({ run: runOf({ report: null, report_status: "missing", title: null, summary: null, task_status: null }) }), BLIND);
    expect(md).toBe(bare);
  });

  it("titles the file from the prompt and lists files by path", () => {
    expect(md.startsWith("# Reject empty names in greet()\n")).toBe(true);
    const order = ["README.md", "assets/logo.png", ".env", "greeter.py", "tests/test_greeter.py"].map((path) => md.indexOf(`### \`${path}\``));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order[2]).toBeLessThan(order[0]); // ".env" sorts before "README.md"
    expect(md).toContain("left out of this export on purpose");
  });

  it("still has the observed changes, diffs and test results", () => {
    expect(md).toContain("Modified · +3 −1");
    expect(md).toContain("```diff\n--- a/greeter.py");
    expect(md).toContain("Failed (exit 1)");
  });
});

describe("without the activity", () => {
  it("has no shell command, log entry or local path by default, and says so", () => {
    const md = render(bundleOf());
    for (const text of ["uv run pytest", "tail -3", "/work/sample-repo", "Read greeter.py", "Edit greeter.py"]) expect(md).not.toContain(text);
    expect(md).toContain("left out");
    expect(md).toContain("`sample-repo`");
    expect(md).toContain("are copied as they are and can still contain commands or local paths");
  });

  it("adds them when asked", () => {
    const md = render(bundleOf(), EVERYTHING);
    expect(md).toContain("`uv run pytest -q`");
    expect(md).toContain("`cd /work/sample-repo && uv run pytest -q tests | tail -3`");
    expect(md).toContain("**Location on the exporting machine:** `/work/sample-repo`");
  });
});

describe("the activity log", () => {
  const log = (md: string) => md.slice(md.indexOf("## Activity log"), md.indexOf("## Agent report") > 0 ? md.indexOf("## Agent report") : md.indexOf("## Files"));

  it("lists every recorded tool call, oldest first, with how each ended", () => {
    const md = render(bundleOf(), EVERYTHING);
    const section = log(md);
    expect(section).toContain("## Activity log · observed by ScribeRun");
    expect(section).toContain("5 recorded tool calls, oldest first.");
    const lines = section.split("\n").filter((line) => line.startsWith("- "));
    expect(lines).toHaveLength(TEST_EVENTS.length);
    TEST_EVENTS.forEach((entry, i) => expect(lines[i]).toContain(`\`${entry.summary}\``));
    expect(lines[0]).toBe("- 2026-11-12T10:00:11Z · Read · ok · 5 ms · `Read greeter.py`");
    expect(lines[2]).toBe("- 2026-11-12T10:00:13Z · Bash · ok · exit 0 · 800 ms · test run · `$ cd /work/sample-repo && uv run pytest -q tests | tail -3`");
    expect(lines[3]).toContain("· Bash · failed · exit 1 · 900 ms · test run ·");
  });

  it("sits with the observed material, before the agent's report", () => {
    const md = render(bundleOf(), EVERYTHING);
    expect(md.indexOf("## Test results")).toBeLessThan(md.indexOf("## Activity log"));
    expect(md.indexOf("## Activity log")).toBeLessThan(md.indexOf("## Agent report"));
  });

  it("is not in the file by default, which says how many tool calls were left out", () => {
    const md = render(bundleOf());
    expect(md).not.toContain("## Activity log");
    expect(md).toContain("The activity log (5 recorded tool calls)");
  });

  it("is included on its own, without the analysis", () => {
    const md = render(bundleOf(), { analysis: false, activity: true });
    expect(md).toContain("## Activity log · observed by ScribeRun");
    expect(md).toContain("`Edit greeter.py`");
    expect(md).not.toContain("Agent report");
  });

  it("is left out of a blind review by default", () => {
    expect(render(bundleOf(), BLIND)).not.toContain("## Activity log");
  });

  it("keeps a summary with backticks from ending its inline code", () => {
    const md = render(bundleOf({ events: { events: [event(1, "$ echo `date` ``x``", { tool_name: "Bash" })], total: 1 } }), EVERYTHING);
    expect(md).toContain("5 ms · ``` $ echo `date` ``x`` ```\n");
  });

  it("says when no tool call was recorded, and when only the latest were kept", () => {
    expect(render(bundleOf({ events: { events: [], total: 0 } }), EVERYTHING)).toContain("No tool calls were recorded for this run.");
    const capped = render(bundleOf({ events: { events: TEST_EVENTS.slice(0, 2), total: 40 } }), EVERYTHING);
    expect(capped).toContain("2 recorded tool calls (the latest of 40), oldest first.");
  });

  it("is left out for a run ScribeRun never observed", () => {
    const md = render(bundleOf({ run: runOf({ state: "unobserved", files_changed: 0 }), events: { events: [], total: 0 }, files: fileList([]), diffs: {} }), EVERYTHING);
    expect(md).not.toContain("## Activity log");
  });
});

describe("what is missing or cut short is stated", () => {
  it("says when there is no report, and not for a running run", () => {
    const none = { report: null, report_status: "missing" as const, title: null, summary: null, task_status: null };
    expect(render(bundleOf({ run: runOf(none) }))).toContain("No report was received for this run");
    expect(render(bundleOf({ run: runOf({ ...none, state: "running", stopped_at: null }) }))).toContain("had not sent a report");
  });

  it("states files without a diff and the capture limits", () => {
    const md = render(
      bundleOf({
        files: { ...fileList([file("a.py", { diff_truncated: true }), file("b.py", { has_diff: false }), file("c.bin", { content: "binary" })]), truncated: true, total_changed: 7 },
        diffs: { "a.py": diffOf("a.py", "--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x\n+y\n", { diff_truncated: true }) },
      }),
    );
    expect(md).toContain("cut at ScribeRun's size limit");
    expect(md).toContain("No diff is stored for this file.");
    expect(md).toContain("Binary file: its content is not captured.");
    expect(md).toContain("3 of 7 changed files were recorded");
  });

  it("says the run was still going", () => {
    expect(render(bundleOf({ run: runOf({ state: "running", stopped_at: null }) }))).toContain("still in progress when this file was exported");
  });
});

describe("determinism", () => {
  it("gives the same text for the same bundle", () => {
    expect(render(bundleOf())).toBe(render(bundleOf()));
  });

  it("changes only the export time when exported later", () => {
    const later = toMarkdown(applyExportOptions(bundleOf(), DEFAULT_EXPORT_OPTIONS, "2027-01-01T00:00:00Z"));
    expect(later.replace("2027-01-01T00:00:00Z", NOW)).toBe(render(bundleOf()));
  });
});
