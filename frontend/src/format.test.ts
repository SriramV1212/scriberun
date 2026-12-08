import { describe, expect, it } from "vitest";
import { formatRelative, runTitleOf, splitTitle, statusLabel, summaryAfterTitle, titleFromSummary, withoutBullets } from "./format";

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
  it("uses the first sentence without its closing period", () => {
    expect(titleFromSummary("Added validation. Then refactored the rest.")).toBe("Added validation");
  });

  it("does not split on dots inside identifiers or versions", () => {
    expect(titleFromSummary("Updated greeter.py to v1.2 handling. More text.")).toBe("Updated greeter.py to v1.2 handling");
  });

  it("uses the first line when there is no sentence end", () => {
    expect(titleFromSummary("Added validation\nsecond line")).toBe("Added validation");
  });

  it("cuts a long sentence at its first clause", () => {
    const summary =
      "Brought the stable parts of Stage 3 onto the main branch without the parked Review tab: " +
      "affected operations and system impact on the Overview, and sharper reporting instructions.";
    expect(splitTitle(summary)).toEqual({
      title: "Brought the stable parts of Stage 3 onto the main branch without the parked Review tab",
      rest: "Affected operations and system impact on the Overview, and sharper reporting instructions.",
    });
  });

  it("prefers a colon to a comma, and never cuts at a comma inside parentheses", () => {
    const summary =
      "Turned the run page into a review workspace with four connected views (Overview, Changes, Behavior, " +
      "Verification) and gave the report schema optional fields for review guidance.";
    const { title, rest } = splitTitle(summary);
    expect(title).toBe("Turned the run page into a review workspace with four connected views…");
    expect(rest.startsWith("…(Overview, Changes")).toBe(true);
  });

  it("shortens a sentence without clauses at a word, and continues the rest from the cut", () => {
    const long = `${"word ".repeat(60).trim()} end.`;
    const { title, rest } = splitTitle(long);
    expect(title.length).toBeLessThanOrEqual(91);
    expect(title.endsWith("…")).toBe(true);
    expect(title).not.toMatch(/wor…$/);
    expect(rest.startsWith("…word")).toBe(true);
    expect(`${title.slice(0, -1)} ${rest.slice(1)}`).toBe(long);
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
});

describe("runTitleOf", () => {
  it("uses the report's own title and keeps the whole summary to read", () => {
    expect(runTitleOf({ title: " Validate greet() input ", summary: "Added a guard. Empty names raise." })).toEqual({
      title: "Validate greet() input",
      source: "report",
      rest: "Added a guard. Empty names raise.",
    });
  });

  it("falls back to the summary, then to the prompt without its markup", () => {
    expect(runTitleOf({ summary: "Added a guard. Empty names raise." }).source).toBe("summary");
    const fromPrompt = runTitleOf({ summary: null, prompt: '<pasted_content id="x">\n### Fix the login page\nIt fails.</pasted_content>' });
    expect(fromPrompt).toMatchObject({ title: "Fix the login page", source: "prompt" });
  });

  it("names a run with nothing to go on plainly instead of inventing a title", () => {
    expect(runTitleOf({ summary: null, prompt: null })).toEqual({ title: "Untitled run", source: "none", rest: "" });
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

describe("withoutBullets", () => {
  it("shows a dashed summary as sentences on one line, and leaves other text alone", () => {
    expect(withoutBullets("- Adds a refund route.\n- Duplicates get 409.")).toBe("Adds a refund route. Duplicates get 409.");
    expect(withoutBullets("- Adds a route. - Duplicates get 409.")).toBe("Adds a route. Duplicates get 409.");
    expect(withoutBullets("Retries wait 5 - 10 seconds.")).toBe("Retries wait 5 - 10 seconds.");
  });
});
