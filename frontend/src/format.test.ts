import { describe, expect, it } from "vitest";
import { formatRelative, statusLabel, summaryAfterTitle, titleFromSummary } from "./format";

const NOW = new Date("2026-11-11T12:00:00Z").getTime();
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("formatRelative", () => {
  it.each([
    [10_000, "just now"],
    [5 * 60_000, "5 min ago"],
    [3 * 3_600_000, "3 h ago"],
    [2 * 86_400_000, "2 d ago"],
  ])("formats %i ms ago as %s", (ms, expected) => {
    expect(formatRelative(ago(ms), NOW)).toBe(expected);
  });

  it("falls back to a date for older events", () => {
    expect(formatRelative(ago(30 * 86_400_000), NOW)).not.toMatch(/ago|just now/);
  });

  it("returns the input when it is not a date", () => {
    expect(formatRelative("not-a-date", NOW)).toBe("not-a-date");
  });
});

describe("titleFromSummary", () => {
  it("uses the first sentence", () => {
    expect(titleFromSummary("Added validation. Then refactored the rest.")).toBe("Added validation.");
  });

  it("does not split on dots inside identifiers or versions", () => {
    expect(titleFromSummary("Updated greeter.py to v1.2 handling. More text.")).toBe(
      "Updated greeter.py to v1.2 handling.",
    );
  });

  it("uses the first line when there is no sentence end", () => {
    expect(titleFromSummary("Added validation\nsecond line")).toBe("Added validation");
  });

  it("shortens long sentences at a word boundary", () => {
    const long = `${"word ".repeat(60).trim()}.`;
    const title = titleFromSummary(long);
    expect(title.length).toBeLessThanOrEqual(141);
    expect(title.endsWith("…")).toBe(true);
    expect(title).not.toMatch(/wor…$/);
  });

  it("copes with an unbroken long token", () => {
    expect(titleFromSummary("x".repeat(300)).endsWith("…")).toBe(true);
  });
});

describe("summaryAfterTitle", () => {
  it("drops the first sentence, which is already the title", () => {
    expect(summaryAfterTitle("Added a guard. Empty names now raise.")).toBe("Empty names now raise.");
  });

  it("leaves nothing when the summary is one sentence", () => {
    expect(summaryAfterTitle("  Added a guard.  ")).toBe("");
  });

  it("keeps the whole summary when the title had to be shortened", () => {
    const long = `${"word ".repeat(40)}end. Second sentence.`;
    expect(titleFromSummary(long).endsWith("…")).toBe(true);
    expect(summaryAfterTitle(long)).toBe(long.trim());
  });
});

describe("statusLabel", () => {
  it("labels known statuses and falls back to Unknown", () => {
    expect(statusLabel("completed")).toBe("Completed");
    expect(statusLabel("failed")).toBe("Failed");
    expect(statusLabel(null)).toBe("Unknown");
    expect(statusLabel("weird")).toBe("Unknown");
  });
});
