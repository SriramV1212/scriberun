import { describe, expect, it } from "vitest";
import { coversEarlierRun, invocationsOf, sameTests, splitCommand, testOutcomeOf } from "./tests";
import { event } from "./test-fixtures";
import type { ActivityEvent } from "./types";

const run = (command: string, status: ActivityEvent["status"] = "ok", exit: number | null = status === "ok" ? 0 : 1) =>
  testOutcomeOf(event(1, `$ ${command}`, { tool_name: "Bash", status, detail: { exit_code: exit, test_run: true } }));

describe("splitCommand", () => {
  it("splits on shell operators outside quotes, keeping redirections", () => {
    expect(splitCommand(`cd web && npm test 2>&1 | tail -3; echo "a | b && c" &`)).toEqual({
      segments: ["cd web", "npm test 2>&1", "tail -3", 'echo "a | b && c"', ""],
      ops: ["&&", "|", ";", "&"],
    });
    expect(splitCommand("pytest &> log.txt || true").ops).toEqual(["||"]);
  });
});

describe("testOutcomeOf", () => {
  it("trusts the exit code when the tests decide it", () => {
    expect(run("pytest -q")).toBe("passed");
    expect(run("cd frontend && npx vitest run")).toBe("passed");
    expect(run("uv run ruff check . && uv run pytest")).toBe("passed");
    expect(run("pytest && vitest run")).toBe("passed");
    expect(run("FOO=1 uv run pytest -q", "failed")).toBe("failed");
    expect(run("cd api && pytest", "failed")).toBe("failed");
  });

  it("calls a result unclear when another command could decide the exit code", () => {
    // Piped output: tail or grep decides the exit code.
    expect(run("pytest -q 2>&1 | tail -3")).toBe("unclear");
    expect(run("npx vitest run | grep -E 'Tests'")).toBe("unclear");
    // Exit codes thrown away, or the tests skipped when the first command succeeds.
    expect(run("pytest || true")).toBe("unclear");
    expect(run("pytest; echo done")).toBe("unclear");
    expect(run("ls || pytest")).toBe("unclear");
    expect(run("pytest &")).toBe("unclear");
    // A failure that may come from the linter or the build, not the tests.
    expect(run("uv run ruff check . && uv run pytest", "failed")).toBe("unclear");
    expect(run("pytest && npm run build", "failed")).toBe("unclear");
    // Cut short or spread over lines: the rest is not stored.
    expect(run("pytest -q …")).toBe("unclear");
  });

  it("reports an interrupted test run as interrupted", () => {
    expect(run("pytest", "interrupted", null)).toBe("interrupted");
  });

  it("does not count a command that only mentions a test runner", () => {
    expect(run('grep -rn "pytest" src')).toBeNull();
    expect(run('git commit -m "fix vitest config"')).toBeNull();
    expect(run("sed -n 1,20p jest.config.js")).toBeNull();
    expect(testOutcomeOf(event(1, "$ pytest", { detail: { exit_code: 0 } }))).toBeNull();
  });
});

describe("tests that could not run", () => {
  it("tells a command the shell could not start from tests that ran and failed", () => {
    // The real case: macOS has no `timeout`, so nothing ran.
    expect(run("sed -n 1,5p a.tsx | grep -n x | head; timeout 240 npx vitest run e2e/a.test.js", "failed", 127)).toBe("not_run");
    expect(run("cd api && pytest", "failed", 127)).toBe("not_run");
    expect(run("pytest", "failed", 126)).toBe("not_run");
    expect(run("pytest", "failed", 1)).toBe("failed");
    expect(run("pytest", "failed", 2)).toBe("failed");
  });

  it("does not say a command could not run when another command decided the exit code", () => {
    expect(run("pytest 2>&1 | tail -3", "failed", 127)).toBe("unclear");
    expect(run("uv run ruff check . && uv run pytest", "failed", 127)).toBe("unclear");
    expect(run("pytest || true", "failed", 127)).toBe("unclear");
  });

  it("keeps a result that was worked out before the command text was left out", () => {
    const redacted = event(1, "(command not included in this export)", {
      status: "failed",
      detail: { exit_code: 127, test_run: true, redacted: { outcome: "not_run", command: 2 } },
    });
    expect(testOutcomeOf(redacted)).toBe("not_run");
  });
});

describe("when a later passing run covers an earlier one", () => {
  const ev = (command: string) => event(1, `$ ${command}`, { tool_name: "Bash", detail: { exit_code: 0, test_run: true } });
  const covered = (earlier: string, later: string) => coversEarlierRun(ev(later), ev(earlier));

  it("accepts the same call, whatever only changes how results are shown", () => {
    expect(covered("pytest tests/a.py", "pytest tests/a.py")).toBe(true);
    expect(covered("pytest -q tests/a.py", "pytest -vv tests/a.py")).toBe(true);
    expect(covered("pytest", "pytest -q --tb=short")).toBe(true);
    expect(covered("npx vitest run src/a.test.ts", "npx vitest src/a.test.ts --reporter=dot")).toBe(true);
    expect(covered("uv run pytest tests", "python -m pytest tests/")).toBe(true);
    expect(covered("cd web && npm test", "cd web && npm run test")).toBe(true);
  });

  it("accepts a later run of a directory or file that contains the earlier targets", () => {
    expect(covered("pytest tests/a.py", "pytest tests")).toBe(true);
    expect(covered("pytest tests/a.py::test_x", "pytest tests/a.py")).toBe(true);
    expect(covered("pytest tests/unit/a.py tests/unit/b.py", "pytest tests/unit")).toBe(true);
    expect(covered("pytest ./tests/a.py", "pytest tests/")).toBe(true);
    expect(covered("pytest tests/a.py", "pytest .")).toBe(true);
  });

  it("does not accept another run of the same runner that may run other tests", () => {
    expect(covered("pytest tests/a.py", "pytest tests/b.py")).toBe(false);
    expect(covered("pytest tests/a.py", "pytest tests/a")).toBe(false);
    expect(covered("pytest tests", "pytest tests/a.py")).toBe(false);
    // Without targets, configuration decides what runs, so it is not known to include the file.
    expect(covered("pytest tests/a.py", "pytest")).toBe(false);
    expect(covered("pytest", "pytest tests")).toBe(false);
    expect(covered("pytest tests/a.py::test_x", "pytest tests/a.py::test_y")).toBe(false);
  });

  it("does not accept a run under different conditions", () => {
    // The real case: the later run set a variable the failing one lacked.
    expect(covered("npx vitest run e2e/viewer.browser.test.js", "SCRIBERUN_REQUIRE_BROWSER=1 npx vitest run")).toBe(false);
    expect(covered("CI=1 pytest tests", "pytest tests")).toBe(false);
    expect(covered("export CI=1 && pytest tests/a.py", "export CI=1 && pytest tests")).toBe(true);
    expect(covered("cd frontend && npx vitest run src/a.test.ts", "npx vitest run src")).toBe(false);
    expect(covered("cd frontend && npx vitest run src/a.test.ts", "cd frontend && npx vitest run src")).toBe(true);
    expect(covered("pytest tests", "vitest run tests")).toBe(false);
  });

  it("does not accept a later run that could be narrower", () => {
    expect(covered("pytest tests", "pytest -k slow tests")).toBe(false);
    expect(covered("pytest tests", "pytest -x tests")).toBe(false);
    expect(covered("pytest tests", "pytest --lf tests")).toBe(false);
    expect(covered("pytest tests", "pytest tests --deselect tests/a.py::t")).toBe(false);
    expect(covered("pytest -k slow tests", "pytest tests")).toBe(false);
    expect(covered("pytest -k slow tests", "pytest -k slow tests")).toBe(true);
    expect(covered("npm test -- a.test.ts", "npm test -- b.test.ts")).toBe(false);
  });

  it("needs every earlier call covered", () => {
    expect(covered("pytest tests/a.py && pytest tests/b.py", "pytest tests/a.py")).toBe(false);
    expect(covered("pytest tests/a.py && pytest tests/b.py", "pytest tests")).toBe(true);
  });

  it("never assumes when the command text is not there", () => {
    const cut = event(1, "$ pytest tests/a.py …", { detail: { exit_code: 0, test_run: true } });
    const redacted = event(2, "(command not included in this export)", { detail: { exit_code: 0, test_run: true, redacted: { outcome: "passed", command: 1 } } });
    expect(coversEarlierRun(ev("pytest tests"), cut)).toBe(false);
    expect(coversEarlierRun(cut, ev("pytest tests/a.py"))).toBe(false);
    expect(coversEarlierRun(redacted, ev("pytest tests/a.py"))).toBe(false);
    expect(invocationsOf(redacted)).toBeNull();
  });
});

describe("sameTests", () => {
  const recorded = (command: string) => event(1, `$ ${command}`, { tool_name: "Bash", status: "failed", detail: { exit_code: 1, test_run: true } });

  it("matches the agent's command with the recorded one when they run the same tests", () => {
    expect(sameTests("python -m pytest tests/integration -q", recorded("/venv/bin/python -m pytest tests/integration -q -rfE"))).toBe(true);
    expect(sameTests("pytest ./tests/a.py tests/b.py", recorded("uv run pytest tests/b.py tests/a.py"))).toBe(true);
  });

  it("does not match other tests, other flags or text that is not a test command", () => {
    expect(sameTests("pytest tests/unit -q", recorded("pytest tests/integration -q"))).toBe(false);
    expect(sameTests("pytest tests -k slow", recorded("pytest tests"))).toBe(false);
    expect(sameTests("npm test", recorded("pytest tests"))).toBe(false);
    expect(sameTests("manual check in a browser", recorded("pytest tests"))).toBe(false);
  });
});
