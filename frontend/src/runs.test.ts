import { describe, expect, it } from "vitest";
import { matchesQuery, parseSort, repositoriesOf, selectRuns, sortRuns } from "./runs";
import type { RunSummary } from "./types";

function run(id: string, overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    run_id: id,
    repository: { id: "r1", name: "shop-api", path: "/work/shop-api" },
    state: "stopped",
    report_status: "received",
    task_status: "completed",
    summary: null,
    created_at: "2026-11-11T12:00:00Z",
    session_id: null,
    code_changed: true,
    files_changed: 1,
    prompt_excerpt: null,
    ...overrides,
    updated_at: overrides.updated_at ?? overrides.created_at ?? "2026-11-11T12:00:00Z",
  };
}

const webhook = run("a", { title: "Retry failed webhook deliveries", summary: "Adds a retry queue.", files_changed: 4, created_at: "2026-11-10T09:00:00Z" });
const login = run("b", {
  summary: "Fixed the login redirect. Sessions now survive a reload.",
  repository: { id: "r2", name: "web-app", path: "/work/web-app" },
  files_changed: 9,
  created_at: "2026-11-12T09:00:00Z",
});
const prompted = run("c", { report_status: "missing", task_status: null, prompt_excerpt: "Add rate limiting to checkout", files_changed: 4, created_at: "2026-11-11T09:00:00Z" });
const all = [webhook, login, prompted];

describe("search", () => {
  it("finds runs by title, summary, prompt and repository, ignoring case", () => {
    expect(matchesQuery(webhook, "WEBHOOK")).toBe(true);
    expect(matchesQuery(webhook, "retry queue")).toBe(true);
    expect(matchesQuery(prompted, "rate limiting")).toBe(true);
    expect(matchesQuery(login, "web-app")).toBe(true);
  });

  it("needs every word to match, anywhere in the run", () => {
    expect(matchesQuery(login, "login reload")).toBe(true);
    expect(matchesQuery(login, "login webhook")).toBe(false);
    expect(matchesQuery(login, "   ")).toBe(true);
  });
});

describe("sort", () => {
  it("orders by time either way, and by files changed with the newest first on ties", () => {
    const ids = (runs: RunSummary[]) => runs.map((r) => r.run_id);
    expect(ids(sortRuns(all, "newest"))).toEqual(["b", "c", "a"]);
    expect(ids(sortRuns(all, "oldest"))).toEqual(["a", "c", "b"]);
    expect(ids(sortRuns(all, "most-files"))).toEqual(["b", "c", "a"]);
    expect(ids(sortRuns(all, "fewest-files"))).toEqual(["c", "a", "b"]);
  });

  it("falls back to newest for an unknown sort in the address", () => {
    expect(parseSort("largest")).toBe("newest");
    expect(parseSort(undefined)).toBe("newest");
    expect(parseSort("oldest")).toBe("oldest");
  });
});

describe("repositories", () => {
  it("lists each repository once with its run count, busiest first", () => {
    expect(repositoriesOf(all)).toEqual([
      { id: "r1", name: "shop-api", path: "/work/shop-api", count: 2 },
      { id: "r2", name: "web-app", path: "/work/web-app", count: 1 },
    ]);
  });

  it("combines the repository filter, search and sort", () => {
    expect(selectRuns(all, { query: "", repo: "r1", sort: "oldest" }).map((r) => r.run_id)).toEqual(["a", "c"]);
    expect(selectRuns(all, { query: "checkout", repo: "r1", sort: "newest" }).map((r) => r.run_id)).toEqual(["c"]);
    expect(selectRuns(all, { query: "checkout", repo: "r2", sort: "newest" })).toEqual([]);
  });
});
