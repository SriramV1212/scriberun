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
 *
 * Exit 126 and 127 mean the shell could not start the command (not executable, not found). The tests
 * did not run, which is not the same as tests that ran and failed ("not_run" and "failed").
 *
 * A failed or not-run command is resolved only when a later passing run demonstrably covers it (see
 * `coversEarlierRun`): another run of the same runner does not, since it may execute other tests.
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
  if (!tests.slice(first + 1).every(Boolean)) return "unclear";
  return COULD_NOT_START.has(event.detail.exit_code ?? NaN) ? "not_run" : "failed";
}

/** Exit codes the shell itself gives when it cannot start a command: not executable, not found. */
const COULD_NOT_START = new Set([126, 127]);

/** The command a test run is grouped by: its text, so a repeated command counts once. */
export const commandOf = (event: ActivityEvent) =>
  event.detail.redacted ? `test command ${event.detail.redacted.command}` : event.summary.replace(/^\$\s*/, "").trim();

// -------------------------------------------------------------------------------------------------
// When a later run covers an earlier one
// -------------------------------------------------------------------------------------------------

/** One test runner call, reduced to what decides which tests it runs and under what conditions. */
export interface Invocation {
  runner: string;
  /** Variable assignments before the command, sorted, for example `CI=1 DEBUG=0`. */
  env: string;
  /** The directory a `cd` before it moved to, as written; empty when there was none. */
  cwd: string;
  /** Flags that can change which tests run or how (anything not known to be harmless). */
  options: string[];
  /** Files, directories and test names it was told to run. */
  targets: string[];
}

/** Flags that change only how results are shown, never which tests run. */
const HARMLESS_FLAG = /^(?:-q+|-v+|-s|--quiet|--verbose|--no-header|--no-color|--color(?:=.*)?|--tb=.*|-r[a-zA-Z]+|--reporter=.*|--silent|--disable-warnings)$/;

/** Split on spaces outside quotes. */
function words(text: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const ch of text) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      current += ch;
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) out.push(current);
      current = "";
    } else current += ch;
  }
  if (current) out.push(current);
  return out;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** How the runner is named, so `uv run pytest`, `python -m pytest` and `pytest` are the same. */
function runnerName(matched: string): string {
  const name = matched.replace(/\s+/g, " ");
  if (name === "pytest" || name === "py.test") return "pytest";
  const script = /^(npm|yarn|pnpm|bun) (?:run )?(?:test|t)$/.exec(name);
  return script ? `${script[1]} test` : name;
}

/**
 * The test runner calls in a command line, with the directory and variables they run under; null
 * when the text cannot be trusted (cut short, or its text was left out of an export).
 */
export function invocationsOf(event: ActivityEvent): Invocation[] | null {
  if (event.detail.redacted || !event.detail.test_run) return null;
  return invocationsIn(event.summary);
}

/** The test runner calls in a command as written, for example one the agent names in its report. */
function invocationsIn(command: string): Invocation[] | null {
  const text = command.replace(/^\$\s*/, "");
  if (/…\s*$/.test(text)) return null;
  const { segments } = splitCommand(text);
  const found: Invocation[] = [];
  let cwd = "";
  const exported: string[] = [];
  for (const segment of segments) {
    if (isTestSegment(segment)) {
      const match = TEST_RUNNER.exec(segment)!;
      const before = words(segment.slice(0, match.index)).filter((word) => ASSIGNMENT.test(word));
      const after = words(segment.slice(match.index + match[0].length));
      const runner = runnerName(match[1]);
      // `vitest run` and `vitest` both run the tests once when not interactive.
      if (runner === "vitest" && after[0] === "run") after.shift();
      const flags = after.filter((word) => word.startsWith("-") && !HARMLESS_FLAG.test(word));
      const rest = after.filter((word) => !word.startsWith("-"));
      // A value that follows a flag (`-k name`) is part of that flag, not a target.
      const hasValueFlag = flags.some((flag) => !flag.includes("="));
      found.push({
        runner,
        env: [...exported, ...before].sort().join(" "),
        cwd,
        options: hasValueFlag ? [...flags, ...rest] : flags,
        targets: hasValueFlag ? [] : rest,
      });
    } else {
      const parts = words(segment);
      if (parts[0] === "cd" && parts[1]) cwd = parts[1];
      else if (parts[0] === "export") exported.push(...parts.slice(1).filter((word) => ASSIGNMENT.test(word)));
    }
  }
  return found.length > 0 ? found : null;
}

const clean = (path: string) => path.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");

/** Whether running `later` runs every test that `earlier` names. */
function targetCovers(later: string, earlier: string): boolean {
  const l = clean(later);
  const e = clean(earlier);
  if (l === e) return true;
  if (l === "." || l === "") return !e.startsWith("/") && !e.startsWith("..");
  return e.startsWith(`${l}/`) || e.startsWith(`${l}::`);
}

function covers(later: Invocation, earlier: Invocation): boolean {
  if (later.runner !== earlier.runner || later.env !== earlier.env || later.cwd !== earlier.cwd) return false;
  // With flags that can narrow or change the run, only an identical call is known to cover it.
  if (later.options.length > 0 || earlier.options.length > 0) {
    return later.options.join(" ") === earlier.options.join(" ") && later.targets.join(" ") === earlier.targets.join(" ");
  }
  // Running without targets leaves the choice of tests to configuration, so it covers only another
  // run without targets.
  if (earlier.targets.length === 0) return later.targets.length === 0;
  if (later.targets.length === 0) return false;
  return earlier.targets.every((target) => later.targets.some((wider) => targetCovers(wider, target)));
}

/**
 * Whether a later run that passed demonstrably ran the tests an earlier run that failed (or could
 * not start) was meant to run: the same runner, the same directory and variables, no flag that
 * could change the selection, and the same or wider targets. Anything else, including a run with
 * different variables or without its command text, is not shown to cover it.
 */
export function coversEarlierRun(later: ActivityEvent, earlier: ActivityEvent): boolean {
  const before = invocationsOf(earlier);
  const after = invocationsOf(later);
  if (!before || !after) return false;
  return before.every((call) => after.some((wider) => covers(wider, call)));
}

const sameTestsKey = (call: Invocation) =>
  [call.runner, [...call.options].sort().join(" "), [...call.targets].map(clean).sort().join(" ")].join("|");

/**
 * Whether a command the agent names in its report runs the same tests as a recorded one: the same
 * runner, flags and targets, however it was reached (`python -m pytest x` or `uv run pytest x`) and
 * wherever it ran. False when either command cannot be read.
 */
export function sameTests(command: string, event: ActivityEvent): boolean {
  const named = invocationsIn(command);
  const recorded = invocationsOf(event);
  if (!named || !recorded) return false;
  const keys = new Set(named.map(sameTestsKey));
  const others = new Set(recorded.map(sameTestsKey));
  return keys.size === others.size && [...keys].every((key) => others.has(key));
}
