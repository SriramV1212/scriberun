import { describe, expect, it } from "vitest";
import { embedBundle } from "./embed";
import { createOfflineSource, liveSource, startupSource } from "./source";
import { bundleOf, BUNDLE_RUN_ID, CHANGED_FILES } from "./test-bundles";

describe("the offline source", () => {
  const bundle = bundleOf();
  const source = createOfflineSource(bundle);

  it("is a saved copy of one run", () => {
    expect(source.kind).toBe("offline");
    expect(source.runId).toBe(BUNDLE_RUN_ID);
  });

  it("answers each part from the bundle", async () => {
    expect(await source.fetchRun(BUNDLE_RUN_ID)).toBe(bundle.run);
    expect(await source.fetchRunEvents(BUNDLE_RUN_ID)).toBe(bundle.events);
    expect(await source.fetchRunFiles(BUNDLE_RUN_ID)).toBe(bundle.files);
    expect(await source.fetchFileDiff(BUNDLE_RUN_ID, "greeter.py")).toBe(bundle.diffs["greeter.py"]);
  });

  it("answers a changed file with no stored diff as the API does: an empty diff", async () => {
    const stored = CHANGED_FILES[2];
    expect(await source.fetchFileDiff(BUNDLE_RUN_ID, stored.path)).toMatchObject({ path: stored.path, content: "sensitive", diff: null });
  });

  it("holds no other run and no run list", async () => {
    await expect(source.fetchRun("44444444-4444-4444-8444-444444444444")).rejects.toThrow(/only one run/);
    await expect(source.fetchFileDiff(BUNDLE_RUN_ID, "nope.py")).rejects.toThrow(/No change to this file/);
    expect(await source.fetchRuns()).toEqual([]);
  });
});

describe("startupSource", () => {
  const template = `<html><head><script id="scriberun-data" type="application/json"></script></head><body></body></html>`;
  it("is the live API on a normal page", () => {
    expect(startupSource(new DOMParser().parseFromString("<html></html>", "text/html"))).toBe(liveSource);
    expect(liveSource.kind).toBe("live");
  });

  it("is the saved copy on a page that carries a run", () => {
    const doc = new DOMParser().parseFromString(embedBundle(template, bundleOf()), "text/html");
    const source = startupSource(doc);
    expect(source.kind).toBe("offline");
    expect(source.runId).toBe(BUNDLE_RUN_ID);
  });
});
