import { describe, expect, it } from "vitest";
import { lineKey, locate, parseDiff, splitRows, startLine } from "./diff";

const DIFF = [
  "--- a/greeter.py",
  "+++ b/greeter.py",
  "@@ -1,3 +1,4 @@ def greet(n):",
  " def greet(n):",
  "-    return n",
  "+    if not n:",
  "+        raise ValueError",
  " # end",
  "@@ -20,2 +21,1 @@",
  " tail",
  "-gone",
  "\\ No newline at end of file",
  "",
].join("\n");

describe("parseDiff", () => {
  it("splits a diff into hunks and skips the file preamble", () => {
    const hunks = parseDiff(DIFF);
    expect(hunks).toHaveLength(2);
    expect(hunks[0].context).toBe("def greet(n):");
    expect(hunks[0]).toMatchObject({ additions: 2, deletions: 1 });
    expect(hunks[1]).toMatchObject({ additions: 0, deletions: 1, context: "" });
  });

  it("numbers old and new lines independently from the hunk header", () => {
    const [first, second] = parseDiff(DIFF);
    expect(first.lines.map((l) => [l.kind, l.oldNo, l.newNo])).toEqual([
      ["ctx", 1, 1],
      ["del", 2, null],
      ["add", null, 2],
      ["add", null, 3],
      ["ctx", 3, 4],
    ]);
    expect(second.lines.map((l) => [l.kind, l.oldNo, l.newNo])).toEqual([
      ["ctx", 20, 21],
      ["del", 21, null],
      ["meta", null, null],
    ]);
  });

  it("keeps line text without its marker, and does not treat content as markup", () => {
    const [hunk] = parseDiff("@@ -1 +1 @@\n-<b>old</b>\n+++x\n");
    expect(hunk.lines.map((l) => l.text)).toEqual(["<b>old</b>", "++x"]);
  });

  it("returns no hunks for text that is not a unified diff", () => {
    expect(parseDiff("just some text\n")).toEqual([]);
    expect(parseDiff("")).toEqual([]);
  });
});

describe("splitRows", () => {
  it("pairs removed lines with the added lines that follow and keeps context on both sides", () => {
    const [first, second] = parseDiff(DIFF);
    expect(splitRows(first)).toEqual([
      { left: 0, right: 0 },
      { left: 1, right: 2 },
      { left: null, right: 3 },
      { left: 4, right: 4 },
    ]);
    // A removal with nothing added leaves the right side empty; the "\ No newline" note spans both.
    expect(splitRows(second)).toEqual([
      { left: 0, right: 0 },
      { left: 1, right: null },
      { left: 2, right: 2 },
    ]);
  });

  it("puts every line on a row exactly once per side", () => {
    const hunk = parseDiff(["@@ -1,3 +1,3 @@", "-a", "-b", "-c", "+x", " k", "+y", "+z"].join("\n"))[0];
    const rows = splitRows(hunk);
    expect(rows.map((r) => r.left).filter((n) => n !== null)).toEqual([0, 1, 2, 4]);
    expect(rows.map((r) => r.right).filter((n) => n !== null)).toEqual([3, 4, 5, 6]);
  });
});

const TWO_SECTIONS = parseDiff(
  [
    "@@ -1,3 +1,4 @@ def charge(order):",
    " def charge(order):",
    "-    key = None",
    "+    key = idempotency_key(order)",
    "+    retry(send, key)",
    "@@ -40,2 +41,3 @@ def refund(order):",
    " def refund(order):",
    "+    retry(send, None)",
    "     log('x')",
  ].join("\n"),
);

describe("locate", () => {
  it("finds a snippet copied from a changed line, ignoring spacing and case", () => {
    const where = locate(TWO_SECTIONS, ["KEY =  idempotency_key(order)"], []);
    expect(where).toEqual({ status: "found", by: "snippet", hunks: [0], lines: new Set([lineKey(0, 2)]) });
  });

  it("never highlights a snippet that appears in more than one section", () => {
    expect(locate(TWO_SECTIONS, ["retry(send"], [])).toEqual({ status: "ambiguous", sections: 2 });
  });

  it("uses the unique snippets and ignores the ambiguous ones", () => {
    const where = locate(TWO_SECTIONS, ["retry(send", "key = None"], []);
    expect(where.status).toBe("found");
    if (where.status === "found") expect([...where.lines]).toEqual([lineKey(0, 1)]);
  });

  it("prefers changed lines, and uses an unchanged line shown in the diff only when no changed line matches", () => {
    // Only on an unchanged line: still exact text from the captured diff, and unique.
    expect(locate(TWO_SECTIONS, ["log('x')"], [])).toEqual({
      status: "found",
      by: "snippet",
      hunks: [1],
      lines: new Set([lineKey(1, 2)]),
    });
    // "def charge(order):" is unchanged, but the other snippet matches a changed line, so only that one is used.
    const both = locate(TWO_SECTIONS, ["def charge(order):", "retry(send, key)"], []);
    expect(both).toEqual({ status: "found", by: "snippet", hunks: [0], lines: new Set([lineKey(0, 3)]) });
    // A snippet that matches changed lines ambiguously is never resolved through unchanged lines.
    expect(locate(TWO_SECTIONS, ["retry(send"], [])).toEqual({ status: "ambiguous", sections: 2 });
    expect(locate(TWO_SECTIONS, ["nowhere at all"], [])).toEqual({ status: "none" });
  });

  it("finds a unique name on an unchanged line when no changed line or header has it", () => {
    const plain = parseDiff(["@@ -1,2 +1,3 @@", " def greet(n):", "+    check(n)", "     return n"].join("\n"));
    expect(locate(plain, [], ["greet"])).toEqual({ status: "found", by: "name", hunks: [0], lines: new Set([lineKey(0, 0)]) });
    // A name already found on a changed line is not looked for again elsewhere.
    expect(locate(plain, [], ["check"])).toEqual({ status: "found", by: "name", hunks: [0], lines: new Set([lineKey(0, 1)]) });
  });

  it("gives the line a found change starts at, and none otherwise", () => {
    expect(startLine(TWO_SECTIONS, locate(TWO_SECTIONS, ["retry(send, key)"], []))).toBe(3);
    expect(startLine(TWO_SECTIONS, locate(TWO_SECTIONS, ["key = None"], []))).toBe(2); // removed: old number
    expect(startLine(TWO_SECTIONS, locate(TWO_SECTIONS, ["retry(send"], []))).toBeNull();
    expect(startLine(TWO_SECTIONS, null)).toBeNull();
  });

  it("falls back to a unique function name, including in the section header", () => {
    const byLine = locate(TWO_SECTIONS, ["not in the diff"], ["idempotency_key"]);
    expect(byLine).toMatchObject({ status: "found", by: "name", hunks: [0] });
    const byHeader = locate(TWO_SECTIONS, [], ["billing.refund"]);
    expect(byHeader.status).toBe("found");
    if (byHeader.status === "found") expect([...byHeader.lines]).toEqual([lineKey(1, 1)]);
  });

  it("matches names as whole words only and reports names found in several sections", () => {
    expect(locate(TWO_SECTIONS, [], ["idempotency"])).toEqual({ status: "none" });
    expect(locate(TWO_SECTIONS, [], ["send"])).toEqual({ status: "ambiguous", sections: 2 });
  });

  it("finds nothing without snippets or names", () => {
    expect(locate(TWO_SECTIONS, [], [])).toEqual({ status: "none" });
    expect(locate([], ["anything"], ["f"])).toEqual({ status: "none" });
  });
});
