import { vi } from "vitest";
import type {
  ActivityEvent,
  BehaviorChange,
  ChangedFile,
  FileList,
  FileNote,
  LogicChange,
  ReportNode,
  RunDetail,
  RunReport,
  RunSummary,
} from "./types";

/** Phase 2 fields for a run the hooks never observed (a report-only run). */
export const noObservation = {
  session_id: null,
  code_changed: false,
  files_changed: 0,
  prompt_excerpt: null,
} satisfies Partial<RunSummary>;

export function asDetail(summary: RunSummary, report: RunReport | null): RunDetail {
  return {
    ...summary,
    report,
    claude_session_id: null,
    prompt: null,
    prompt_id: null,
    stopped_at: null,
    stop_reason: null,
    baseline: null,
    changes_truncated: false,
    snapshot_at: null,
    event_count: 0,
    dev_metrics: false,
    usage: null,
  };
}

/**
 * A report as the API serves one written before schema version 2: the new fields are present
 * but empty (the server fills them in), and `schema_version` stays 1.
 */
export function reportOf(runId: string, overrides: Partial<RunReport> = {}): RunReport {
  return {
    schema_version: 1,
    run_id: runId,
    task_status: "completed",
    summary: "Added validation to greet().",
    behavior_changes: [],
    nodes: [],
    decisions: [],
    verification: [],
    incomplete_work: [],
    limitations: [],
    review_guide: { items: [], start_here: [], next_actions: [] },
    file_notes: [],
    invariants: [],
    directory_notes: [],
    context_files: [],
    operations: [],
    impacts: [],
    ...overrides,
  };
}

/** A component as the API serves it: optional fields present but empty unless given. */
export function nodeOf(
  id: string,
  extra: Partial<Omit<ReportNode, "source_refs">> & { paths?: string[]; symbol?: string | null } = {},
): ReportNode {
  const { paths = [], symbol = null, ...rest } = extra;
  return {
    id,
    parent_id: null,
    kind: "function",
    name: id,
    responsibility: `What ${id} is for.`,
    behavior_change: `What changed in ${id}.`,
    related_node_ids: [],
    source_refs: paths.map((path) => ({ path, symbol, role: null })),
    group: null,
    relations: [],
    ...rest,
  };
}

export function changeOf(id: string, extra: Partial<BehaviorChange> = {}): BehaviorChange {
  return {
    id,
    title: id,
    description: "What behaves differently.",
    representation: "flow",
    before_steps: [],
    after_steps: [],
    uncertainties: [],
    node_ids: [],
    interactions: [],
    paths: [],
    ...extra,
  };
}

/** A file explanation as the API serves it: optional fields present but empty unless given. */
export function noteOf(path: string, extra: Partial<FileNote> = {}): FileNote {
  return {
    path,
    role: `What ${path} is for.`,
    change: null,
    group: null,
    significance: null,
    why: null,
    logic_changes: [],
    related: [],
    review: null,
    ...extra,
  };
}

export function logicOf(title: string, extra: Partial<LogicChange> = {}): LogicChange {
  return {
    title,
    significance: "behavior",
    before: null,
    after: `How ${title} works now.`,
    why: null,
    consequences: null,
    symbols: [],
    anchors: [],
    ...extra,
  };
}

export const event = (id: number, summary: string, extra: Partial<ActivityEvent> = {}): ActivityEvent => ({
  id,
  occurred_at: `2026-11-12T10:00:${String(10 + id).padStart(2, "0")}Z`,
  type: "tool",
  tool_name: "Edit",
  status: "ok",
  summary,
  detail: { exit_code: null, duration_ms: 5, test_run: false, subagent: false },
  ...extra,
});

export const file = (path: string, extra: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  change_type: "modified",
  content: "text",
  additions: 2,
  deletions: 1,
  diff_truncated: false,
  has_diff: true,
  updated_at: "2026-11-12T10:00:20Z",
  ...extra,
});

export const fileList = (list: ChangedFile[]): FileList => ({
  files: list,
  total_changed: list.length,
  truncated: false,
  taken_at: "2026-11-12T10:00:20Z",
});

export type RouteValue = unknown | (() => unknown);

/** Stub `fetch` with fixed JSON per URL; a function value is called on every request. */
export function mockApi(routes: Record<string, RouteValue>) {
  const fetchMock = vi.fn(async (requested: string) => {
    // The run list asks for its page size; tests name the plain list route.
    const url = requested.startsWith("/api/runs?") ? "/api/runs" : requested;
    if (url in routes) {
      const value = routes[url];
      const read = () => (typeof value === "function" ? (value as () => unknown)() : value);
      return {
        ok: true,
        status: 200,
        json: async () => read(),
        // A page or file route (like the export viewer) is plain text.
        text: async () => String(read()),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
