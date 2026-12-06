import { describe, expect, it } from "vitest";
import { EARLIER_RUNS_SEARCHED, earlierRunsOf } from "./earlier";
import type { RunSummary } from "./types";

const at = (hour: number) => `2026-11-12T${String(hour).padStart(2, "0")}:00:00Z`;

function run(id: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    run_id: id,
    repository: { id: "r1", name: "app", path: "/work/app" },
    state: "stopped",
    report_status: "received",
    task_status: "completed",
    summary: null,
    created_at: at(10),
    updated_at: at(10),
    session_id: "s1",
    code_changed: true,
    files_changed: 2,
    prompt_excerpt: null,
    ...overrides,
  };
}

describe("earlier runs of a resumed prompt", () => {
  const current = { run_id: "now", session_id: "s1", created_at: at(12) };

  it("are the same session's earlier runs that observed changes, newest first", () => {
    const runs = [
      run("interrupted", { state: "interrupted", created_at: at(11) }),
      run("older", { created_at: at(9) }),
      run("later", { created_at: at(13) }),
      run("other-session", { session_id: "s2", created_at: at(11) }),
      run("read-only", { files_changed: 0, created_at: at(10) }),
      run("report-only", { state: "unobserved", created_at: at(10) }),
      run("now", { created_at: at(12) }),
    ];
    expect(earlierRunsOf(current, runs).map((r) => r.run_id)).toEqual(["interrupted", "older"]);
  });

  it("are limited, and none without a session", () => {
    const many = Array.from({ length: 6 }, (_, i) => run(`r${i}`, { created_at: at(i + 1) }));
    expect(earlierRunsOf(current, many)).toHaveLength(EARLIER_RUNS_SEARCHED);
    expect(earlierRunsOf({ ...current, session_id: null }, many)).toEqual([]);
  });
});
