import { describe, expect, it } from "vitest";
import { parseHash, runHref } from "./route";

const ID = "11111111-1111-4111-8111-111111111111";

describe("parseHash", () => {
  it("treats anything that is not a run as the run list", () => {
    for (const hash of ["", "#", "#/runs", "#/runs/not-a-uuid", "#main"]) {
      expect(parseHash(hash).runId).toBeNull();
    }
  });

  it("opens the overview for the bare run link used by older bookmarks", () => {
    expect(parseHash(`#/runs/${ID}`)).toEqual({ runId: ID, view: "overview", params: {} });
  });

  it("reads the view and the in-view selection", () => {
    expect(parseHash(`#/runs/${ID}/files?file=src%2Fa.py`)).toEqual({
      runId: ID,
      view: "files",
      params: { file: "src/a.py" },
    });
  });

  it("opens links to the former Changes view, with their selection, in Files", () => {
    expect(parseHash(`#/runs/${ID}/changes?file=src%2Fa.py`)).toEqual({
      runId: ID,
      view: "files",
      params: { file: "src/a.py" },
    });
  });

  it("sends links to the former Behavior and Verification views to Review and the overview", () => {
    expect(parseHash(`#/runs/${ID}/behavior?change=change-1`)).toEqual({
      runId: ID,
      view: "review",
      params: { change: "change-1" },
    });
    expect(parseHash(`#/runs/${ID}/verification`).view).toBe("overview");
  });

  it("falls back to the overview for an unknown view", () => {
    expect(parseHash(`#/runs/${ID}/settings`).view).toBe("overview");
  });
});

describe("runHref", () => {
  it("round-trips through parseHash, including paths with spaces and symbols", () => {
    const path = "src/my file & more/a+b.py";
    const href = runHref(ID, "files", { file: path });
    expect(parseHash(href)).toEqual({ runId: ID, view: "files", params: { file: path } });
  });

  it("keeps the overview link short and drops empty selections", () => {
    expect(runHref(ID)).toBe(`#/runs/${ID}`);
    expect(runHref(ID, "files", { file: undefined })).toBe(`#/runs/${ID}/files`);
  });
});
