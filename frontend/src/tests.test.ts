import { describe, expect, it } from "vitest";
import { splitCommand, testOutcomeOf } from "./tests";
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
