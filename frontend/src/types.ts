// Mirrors the API models in src/scriberun/api/models.py and src/scriberun/schemas.py.

export interface Repository {
  id: string;
  name: string;
  path: string;
}

export interface RunSummary {
  run_id: string;
  repository: Repository;
  /** What ScribeRun observed; 'unobserved' means a report arrived with no hook evidence. */
  state: string;
  report_status: "received" | "missing";
  task_status: string | null;
  summary: string | null;
  created_at: string;
  updated_at: string;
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

export interface RunDetail extends RunSummary {
  report: RunReport | null;
}
