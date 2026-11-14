import type { RunDetail, RunReport, RunSummary } from "./types";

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
