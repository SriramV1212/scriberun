import { describe, expect, it } from "vitest";
import { applyExportOptions, COMMAND_OMITTED, DEFAULT_EXPORT_OPTIONS, estimateSize, exportFileName } from "./exporting";
import { observedChecks } from "./report";
import { bundleOf, fullReport, runOf, TEST_EVENTS } from "./test-bundles";
import { event } from "./test-fixtures";

const NOW = "2026-12-01T09:30:00Z";
const ALL = { analysis: true, activity: true };

describe("applyExportOptions", () => {
  it("includes the analysis and leaves the activity out by default", () => {
    expect(DEFAULT_EXPORT_OPTIONS).toEqual({ analysis: true, activity: false });
  });

  it("does not change the bundle it is given", () => {
    const bundle = bundleOf();
    const before = JSON.stringify(bundle);
    applyExportOptions(bundle, DEFAULT_EXPORT_OPTIONS, NOW);
    applyExportOptions(bundle, { analysis: false, activity: false }, NOW);
    expect(JSON.stringify(bundle)).toBe(before);
  });

  it("keeps everything when both are included", () => {
    const bundle = bundleOf();
    const out = applyExportOptions(bundle, ALL, NOW);
    expect(out).toEqual({ ...bundle, export: { exported_at: NOW, options: ALL } });
  });

  it("never changes the prompt, the file list or the diffs", () => {
    const bundle = bundleOf();
    for (const options of [ALL, DEFAULT_EXPORT_OPTIONS, { analysis: false, activity: false }, { analysis: false, activity: true }]) {
      const out = applyExportOptions(bundle, options, NOW);
      expect(out.run.prompt).toBe(bundle.run.prompt);
      expect(out.files).toEqual(bundle.files);
      expect(out.diffs).toEqual(bundle.diffs);
    }
  });

  describe("without the activity", () => {
    const out = applyExportOptions(bundleOf(), DEFAULT_EXPORT_OPTIONS, NOW);

    it("drops the log and the command text but keeps the test results", () => {
      expect(out.events.events).toHaveLength(3);
      expect(out.events.events.every((e) => e.summary === COMMAND_OMITTED && e.detail.test_run)).toBe(true);
      expect(out.events.total).toBe(TEST_EVENTS.length);
      expect(out.events.events.map((e) => e.detail.exit_code)).toEqual([0, 1, 0]);
    });

    it("counts a repeated test command once, as before", () => {
      const original = observedChecks(TEST_EVENTS);
      const exported = observedChecks(out.events.events);
      expect(exported.latest.map((r) => r.outcome)).toEqual(original.latest.map((r) => r.outcome));
      expect(exported.tests.map((r) => r.outcome)).toEqual(["unclear", "failed", "passed"]);
      expect(exported.passedTests).toBe(original.passedTests);
      expect(exported.unclearTests).toBe(original.unclearTests);
    });

    it("leaves out where the repository is on this machine", () => {
      expect(out.run.repository.path).toBe("");
      expect(out.run.repository.name).toBe("sample-repo");
    });
  });

  describe("without the analysis", () => {
    it("removes the report and everything taken from it", () => {
      const run = applyExportOptions(bundleOf(), { analysis: false, activity: true }, NOW).run;
      expect(run.report).toBeNull();
      expect([run.title, run.summary, run.task_status]).toEqual([null, null, null]);
    });

    it("leaves nothing the agent wrote: the same as a run that never had a report", () => {
      const options = { analysis: false, activity: true };
      const reported = applyExportOptions(bundleOf(), options, NOW);
      const bare = applyExportOptions(
        bundleOf({ run: runOf({ report: null, report_status: "missing", title: null, summary: null, task_status: null }) }),
        options,
        NOW,
      );
      // Only the note that a report was received differs; nothing the agent wrote does.
      expect({ ...reported.run, report_status: "" }).toEqual({ ...bare.run, report_status: "" });
    });
  });

  it("carries no marker from an excluded field", () => {
    const report = fullReport();
    report.summary = "MARK-summary";
    report.file_notes[0].role = "MARK-role";
    report.file_notes[0].logic_changes[0].after = "MARK-logic";
    report.operations[0].summary = "MARK-operation";
    report.review_guide.items[0].why = "MARK-priority";
    report.file_notes[0].group = "MARK-group";
    const bundle = bundleOf({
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
    const everything = JSON.stringify(applyExportOptions(bundle, ALL, NOW));
    for (const mark of ["MARK-summary", "MARK-role", "MARK-logic", "MARK-operation", "MARK-priority", "MARK-group", "MARK-command", "MARK-file", "MARK-test", "/MARK/path"]) {
      expect(everything).toContain(mark);
    }
    const out = JSON.stringify(applyExportOptions(bundle, { analysis: false, activity: false }, NOW));
    expect(out).not.toMatch(/MARK/);
  });
});

describe("exportFileName", () => {
  it("names the tool, repository, title and run", () => {
    expect(exportFileName(bundleOf(), "Reject empty names!", "md")).toBe("scriberun-sample-repo-reject-empty-names-33333333.md");
  });
  it("copes with titles that have no letters", () => {
    expect(exportFileName(bundleOf(), "***", "html")).toBe("scriberun-sample-repo-33333333.html");
  });
});

describe("estimateSize", () => {
  it("measures bytes and estimates tokens at about four characters each", () => {
    expect(estimateSize("abcd".repeat(100))).toEqual({ bytes: 400, tokens: 100 });
    expect(estimateSize("é").bytes).toBe(2);
  });
});
