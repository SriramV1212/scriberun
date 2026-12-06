/**
 * What a recorded test command's exit code does and does not show.
 *
 * ScribeRun records how each shell command ended, not what the tests inside it reported. An exit
 * code speaks for the tests only when nothing else in the command decides it. In
 * `pytest -q | tail -3` the exit code is `tail`'s, so a failing suite still ends with exit 0, and
 * in `ruff check && pytest` a lint error fails the command before any test runs. Such results are
 * "unclear" rather than passed or failed. The server's recognition of test commands is also loose
 * (it matches the word anywhere on the line), so a search such as `grep -n pytest notes.md` is not
 * counted as a test run here.
 *
 * Only the stored one-line summary is available: a command cut short or spread over several lines
 * (shown ending in "…") is unclear too.
 */
import type { ActivityEvent, TestOutcome } from "./types";

export type { TestOutcome };

/** A test runner, anywhere in one simple command (same list as the server's). */
const TEST_RUNNER =
  /\b(pytest|py\.test|unittest|tox|nox|vitest|jest|mocha|playwright\s+test|cypress\s+run|go\s+test|cargo\s+(?:nextest|test)|dotnet\s+test|rspec|phpunit|ctest|(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?(?:test|t)|make\s+(?:test|check)|(?:gradle|gradlew|\.\/gradlew|mvn)\s+(?:\S+\s+)*test)\b/;

/** Commands that only read or print text: naming a test runner there does not run it. */
const TEXT_TOOLS = new Set([
  "grep", "egrep", "rg", "ag", "ack", "sed", "awk", "cat", "echo", "printf", "head", "tail", "less", "more", "git",
  "ls", "find", "fd", "wc", "sort", "uniq", "diff", "vim", "vi", "nano", "code", "open", "which", "man", "jq", "tee",
]);

/** A command that sets up where or how the next one runs, and practically never fails. */
const SETUP = /^(?:cd|pushd|export|source|\.|set|unset)\b|^[A-Za-z_][A-Za-z0-9_]*=\S*$/;

/** Split a shell line into simple commands and the operators between them, outside quotes. */
export function splitCommand(line: string): { segments: string[]; ops: string[] } {
  const segments: string[] = [];
  const ops: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      current += ch;
      if (ch === "\\" && quote === '"') current += line[++i] ?? "";
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "\\") {
      current += ch + (line[++i] ?? "");
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    const two = line.slice(i, i + 2);
    let op: string | null = null;
    if (two === "&&" || two === "||") op = two;
    else if (two === "|&") op = "|";
    else if (ch === "|" || ch === ";" || ch === "\n") op = ch === "\n" ? ";" : ch;
    // `&` alone runs in the background; `2>&1`, `&>` and `>&` are redirections.
    else if (ch === "&" && !/[<>]/.test(line[i - 1] ?? "") && line[i + 1] !== ">") op = "&";
    if (!op) {
      current += ch;
      continue;
    }
    segments.push(current.trim());
    ops.push(op);
    current = "";
    if (two === "&&" || two === "||" || two === "|&") i++;
  }
  segments.push(current.trim());
  return { segments, ops };
}

/** The first word that is a command, after variable assignments and wrappers like `time`. */
function commandWord(segment: string): string {
  const words = segment.replace(/^[({\s]+/, "").split(/\s+/);
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || ["time", "env", "exec", "command", "nice", "sudo"].includes(words[i]))) i++;
  return (words[i] ?? "").replace(/^.*\//, "");
}

export function isTestSegment(segment: string): boolean {
  return TEST_RUNNER.test(segment) && !TEXT_TOOLS.has(commandWord(segment));
}

/**
 * What a recorded command shows about its tests; null when it runs none (only mentions a runner).
 * See the module comment for the rules.
 */
export function testOutcomeOf(event: ActivityEvent): TestOutcome | null {
  if (!event.detail.test_run) return null;
  // An export without shell commands carries the result that was worked out before they were removed.
  if (event.detail.redacted) return event.detail.redacted.outcome;
  const text = event.summary.replace(/^\$\s*/, "");
  const cut = /…\s*$/.test(text);
  const { segments, ops } = splitCommand(text.replace(/\s*…\s*$/, ""));
  const tests = segments.map(isTestSegment);
  const first = tests.indexOf(true);
  if (first === -1) return null;
  if (event.status === "interrupted") return "interrupted";
  const masked =
    cut ||
    ops.includes("&") ||
    // After the first test, only `&&` keeps the exit code the tests' (or an earlier failure's).
    ops.slice(first).some((op) => op !== "&&") ||
    // `a || pytest` does not run the tests when `a` succeeds.
    ops[first - 1] === "||";
  if (masked) return "unclear";
  if (event.status === "ok") return "passed";
  // A failure is the tests' only when no other real command in the same `&&` chain could fail.
  let k = first - 1;
  while (k >= 0 && ops[k] === "&&") {
    if (!SETUP.test(segments[k])) return "unclear";
    k--;
  }
  return tests.slice(first + 1).every(Boolean) ? "failed" : "unclear";
}

/** The command a test run is grouped by: its text, so a repeated command counts once. */
export const commandOf = (event: ActivityEvent) =>
  event.detail.redacted ? `test command ${event.detail.redacted.command}` : event.summary.replace(/^\$\s*/, "").trim();
