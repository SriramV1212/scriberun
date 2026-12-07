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
  /** The report's short title; older reports have none. */
  title?: string | null;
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
  /** How this file takes part in the change for the component that references it. */
  role: string | null;
}

export type InteractionKind = "call" | "return" | "async" | "data" | "failure";

/** One call or hand-off between two components, as part of a behavior change or operation. */
export interface Interaction {
  source: string;
  target: string;
  action: string;
  /** "before": only before the change; "after": only after it; "both": unchanged. */
  phase: "before" | "after" | "both";
  // Report schema 3. The API fills defaults for older reports; absent in hand-built fixtures.
  kind?: InteractionKind;
  /** What is passed, if it matters. */
  data?: string | null;
  /** When this step happens, for a branch. */
  condition?: string | null;
}

/** A labelled dependency, read as "<this node> <label> <target>". */
export interface Relation {
  target: string;
  label: string;
}

export interface BehaviorChange {
  id: string;
  title: string;
  description: string;
  representation: "flow" | "comparison";
  before_steps: string[];
  after_steps: string[];
  uncertainties: string[];
  /** Nodes that implement this change (report schema 2; empty for older reports). */
  node_ids: string[];
  /** How those nodes call each other, in order. Empty when the agent did not report it. */
  interactions: Interaction[];
  /** Files that take part in this behavior change. */
  paths: string[];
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
  /** Functional area shared by related components. */
  group: string | null;
  relations: Relation[];
  /** Report schema 3: whether the run added, changed or removed this component. */
  status?: NodeStatus | null;
}

export type NodeStatus = "added" | "changed" | "removed" | "unchanged";

/** An application operation whose behavior changed (report schema 3). */
export interface Operation {
  id: string;
  title: string;
  /** "added": did not exist before this run; "removed": no longer exists. Absent when not reported. */
  status?: "added" | "changed" | "removed" | null;
  summary: string;
  /** One line each on how it behaved before and now. Absent in older reports. */
  before_summary?: string | null;
  after_summary?: string | null;
  why: string | null;
  trigger: string | null;
  before: string[];
  after: string[];
  /** Steps between nodes in order; empty for an operation listed only briefly. */
  flow: Interaction[];
  node_ids: string[];
  paths: string[];
  uncertainties: string[];
}

export type ImpactCategory =
  | "business_logic"
  | "api"
  | "security"
  | "auth"
  | "data"
  | "reliability"
  | "concurrency"
  | "caching"
  | "performance"
  | "observability"
  | "configuration"
  | "architecture";

/** One place to inspect to judge an impact, and what to look for there. */
export interface ImpactCheck {
  path: string;
  symbol?: string | null;
  look_for: string;
}

/** How the change affects one part of the system, linked to operations, nodes or files. */
export interface Impact {
  category: ImpactCategory;
  /** What changed in this area. */
  summary: string;
  /** What it means for callers, operators or data. Absent in older reports. */
  implication?: string | null;
  /** The agent's assessment of risk to correctness, security or data. */
  high: boolean;
  /** The agent's assessment of how much depends on the change. Absent in older reports; never inferred. */
  reach?: "local" | "broad" | null;
  /** Files to inspect and what to check in each. Absent in older reports. */
  checks?: ImpactCheck[];
  operation_ids: string[];
  node_ids: string[];
  paths: string[];
}

export interface Decision {
  choice: string;
  reason: string;
  alternatives_recorded: string[];
}

export interface Verification {
  check: string;
  outcome: "passed" | "failed" | "unknown";
  /** What the agent says it saw, e.g. "42 passed". */
  evidence: string | null;
}

export type Priority = "high" | "medium" | "low";

/** Where the agent suggests starting the review. */
export interface ReviewFocus {
  path: string;
  symbol: string | null;
  why: string;
  priority: Priority;
}

/** Something that deserves a reviewer's attention because of its consequences. */
export interface ReviewItem {
  title: string;
  why: string;
  check: string;
  path: string;
  symbol: string | null;
  high: boolean;
}

export interface ReviewGuide {
  /** Review priorities by consequence. Newer reports; older ones use `start_here`. */
  items: ReviewItem[];
  start_here: ReviewFocus[];
  next_actions: string[];
}

/** "behavior" changes what the system does; "supporting" wiring, types, tests; "cosmetic" style, docs. */
export type Significance = "behavior" | "supporting" | "cosmetic";

/** One meaningful logic change in a file. `anchors` are snippets the viewer looks up in the diff. */
export interface LogicChange {
  title: string;
  significance: Significance;
  before: string | null;
  after: string;
  why: string | null;
  consequences: string | null;
  symbols: string[];
  anchors: string[];
}

export interface RelatedFile {
  path: string;
  how: string;
}

/** The agent's explanation of a file; the observed diff comes from ScribeRun. */
export interface FileNote {
  path: string;
  role: string;
  change: string | null;
  group: string | null;
  significance: Significance | null;
  why: string | null;
  logic_changes: LogicChange[];
  related: RelatedFile[];
  review: string | null;
}

export interface DirectoryNote {
  path: string;
  role: string;
  contribution: string | null;
}

/** An unchanged file the agent read and lists because it helps explain the change. */
export interface ContextFile {
  path: string;
  role: string;
  relevance: string;
}

export interface RunReport {
  schema_version: number;
  run_id: string;
  task_status: string;
  /** Added to schema 3 later; older reports are titled from their summary. */
  title?: string | null;
  summary: string;
  behavior_changes: BehaviorChange[];
  nodes: ReportNode[];
  decisions: Decision[];
  verification: Verification[];
  incomplete_work: string[];
  limitations: string[];
  // Added in report schema 2. The API fills these with empty values for older reports.
  review_guide: ReviewGuide;
  file_notes: FileNote[];
  invariants: string[];
  directory_notes: DirectoryNote[];
  context_files: ContextFile[];
  // Added in report schema 3; empty for older reports.
  operations: Operation[];
  impacts: Impact[];
}

export interface BaselineInfo {
  status: "complete" | "partial" | "unavailable";
  tracked_files: number;
  skipped: { binary: number; oversize: number; sensitive: number; budget: number };
  note: string | null;
}

/** Why a token measurement may be incomplete (closed set, mirrored from the API). */
export type UsageNote =
  | "transcript_unavailable"
  | "offset_unavailable"
  | "prompt_boundary_guessed"
  | "read_truncated"
  | "unparseable_lines"
  | "usage_without_message_id"
  | "subagents_used";

/** Development-only token usage of one prompt, measured from the local transcript. */
export interface RunUsage {
  measured_at: string;
  completeness: "complete" | "partial" | "unavailable";
  notes: UsageNote[];
  tokens: { input: number; output: number; cache_creation: number; cache_read: number };
  model_turns: number;
  models: string[];
  /** Size of the record_run call; null when the run made none. */
  report: {
    calls: number;
    input_chars: number;
    /** Estimated from the size of the call's arguments. */
    estimated_tokens: number;
    /** Exact, but an upper bound: the same message may also hold thinking or text. */
    message_output_tokens: number;
  } | null;
  /** What get_run_changes answers added to the context; null when it was not called. */
  lookups?: {
    calls: number;
    result_chars: number;
    /** Estimated from the size of the answers. */
    estimated_tokens: number;
  } | null;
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
  /** True only when the server runs with development metrics enabled. */
  dev_metrics: boolean;
  usage: RunUsage | null;
}

/** What a recorded test command's exit code shows (see tests.ts). */
/**
 * "not_run": the shell could not start the command (exit 126 or 127), so its tests did not execute.
 * Different from "failed", where the tests ran and reported a failure.
 */
export type TestOutcome = "passed" | "failed" | "not_run" | "unclear" | "interrupted";

export interface ActivityEvent {
  id: number;
  occurred_at: string;
  type: string;
  tool_name: string | null;
  status: "ok" | "failed" | "interrupted";
  /** A sanitized one-line summary; raw tool input and output are never stored. */
  summary: string;
  detail: {
    exit_code?: number | null;
    duration_ms?: number | null;
    test_run?: boolean;
    subagent?: boolean;
    /**
     * Only in an export that leaves shell commands out: the command text is gone, so what its
     * exit code showed was worked out before it was removed, and `command` numbers the distinct
     * test commands (1, 2, ...) so a repeated command still counts once.
     */
    redacted?: { outcome: TestOutcome; command: number };
  };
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

/** What an export includes. */
export interface ExportOptions {
  /** The agent's report: summary, explanations, groupings, impacts and priorities. */
  analysis: boolean;
  /** The activity log, shell commands and the repository's absolute path on this machine. */
  activity: boolean;
}

/** Added to a bundle by the exporter; the API's own bundle has none. */
export interface ExportInfo {
  exported_at: string;
  options: ExportOptions;
}

/**
 * One run as stored: the run, its events, its files and every captured diff, read in one
 * consistent snapshot (`GET /api/runs/{id}/bundle`). Both export formats are built from it.
 */
export interface RunBundle {
  bundle_version: number;
  run: RunDetail;
  events: EventList;
  files: FileList;
  /** The captured diff of every file that has one, by path. */
  diffs: Record<string, FileDiff>;
  export?: ExportInfo;
}
