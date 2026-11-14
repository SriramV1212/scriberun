// Mirrors the API models in src/scriberun/api/models.py and src/scriberun/schemas.py.

export interface Repository {
  id: string;
  name: string;
  path: string;
}

/**
 * What ScribeRun itself observed about the run. 'stopped' means Claude Code stopped responding,
 * not that the work is correct; 'stale' is a run that has been silent for 30+ minutes;
 * 'unobserved' means a report arrived with no hook evidence.
 */
export type RunState = "running" | "stopped" | "interrupted" | "errored" | "stale" | "unobserved";

export interface RunSummary {
  run_id: string;
  repository: Repository;
  state: RunState;
  report_status: "received" | "missing";
  task_status: string | null;
  summary: string | null;
  created_at: string;
  updated_at: string;
  session_id: string | null;
  /** Observed by hooks, independent of any report: a file change was seen during the run. */
  code_changed: boolean;
  /** Files that currently differ from the run's starting state. */
  files_changed: number;
  prompt_excerpt: string | null;
}

export interface SourceRef {
  path: string;
  symbol: string | null;
}

export interface BehaviorChange {
  id: string;
  title: string;
  description: string;
  representation: "flow" | "comparison";
  before_steps: string[];
  after_steps: string[];
  uncertainties: string[];
}

export interface ReportNode {
  id: string;
  parent_id: string | null;
  kind: string;
  name: string;
  responsibility: string;
  behavior_change: string;
  related_node_ids: string[];
  source_refs: SourceRef[];
}

export interface Decision {
  choice: string;
  reason: string;
  alternatives_recorded: string[];
}

export interface Verification {
  check: string;
  outcome: "passed" | "failed" | "unknown";
}

export interface RunReport {
  schema_version: number;
  run_id: string;
  task_status: string;
  summary: string;
  behavior_changes: BehaviorChange[];
  nodes: ReportNode[];
  decisions: Decision[];
  verification: Verification[];
  incomplete_work: string[];
  limitations: string[];
}

export interface BaselineInfo {
  status: "complete" | "partial" | "unavailable";
  tracked_files: number;
  skipped: { binary: number; oversize: number; sensitive: number; budget: number };
  note: string | null;
}

export interface RunDetail extends RunSummary {
  report: RunReport | null;
  claude_session_id: string | null;
  prompt: string | null;
  prompt_id: string | null;
  stopped_at: string | null;
  stop_reason: string | null;
  baseline: BaselineInfo | null;
  changes_truncated: boolean;
  snapshot_at: string | null;
  event_count: number;
}

export interface ActivityEvent {
  id: number;
  occurred_at: string;
  type: string;
  tool_name: string | null;
  status: "ok" | "failed" | "interrupted";
  /** A sanitized one-line summary; raw tool input and output are never stored. */
  summary: string;
  detail: { exit_code?: number | null; duration_ms?: number | null; test_run?: boolean; subagent?: boolean };
}

export interface EventList {
  events: ActivityEvent[];
  total: number;
}

export type ChangeType = "added" | "modified" | "deleted";
/** What was captured: only "text" has a diff. */
export type ContentKind = "text" | "binary" | "oversize" | "sensitive" | "budget";

export interface ChangedFile {
  path: string;
  change_type: ChangeType;
  content: ContentKind;
  additions: number;
  deletions: number;
  diff_truncated: boolean;
  has_diff: boolean;
  updated_at: string;
}

export interface FileList {
  files: ChangedFile[];
  total_changed: number;
  truncated: boolean;
  taken_at: string | null;
}

export interface FileDiff {
  path: string;
  change_type: ChangeType;
  content: ContentKind;
  diff: string | null;
  additions: number;
  deletions: number;
  diff_truncated: boolean;
  updated_at: string;
}
