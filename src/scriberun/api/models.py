"""Response models for the run-query endpoints."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel

from scriberun.monitor_schemas import BaselineInfo, RunUsage
from scriberun.schemas import RunReport


class RepositorySummary(BaseModel):
    id: UUID
    name: str
    path: str


class RunSummary(BaseModel):
    run_id: UUID
    repository: RepositorySummary
    # What ScribeRun itself observed: running | stopped | interrupted | errored | stale, or
    # 'unobserved' (a report arrived with no hook evidence). 'stopped' means Claude Code stopped
    # responding, not that the work is correct.
    state: str
    # 'received' when a structured report was saved, otherwise 'missing'.
    report_status: str
    # Model-claimed values from the report; None when there is no report.
    task_status: str | None
    # The report's short title (newer reports only); the frontend falls back to the summary.
    title: str | None = None
    summary: str | None
    created_at: datetime
    updated_at: datetime
    session_id: UUID | None = None
    # Observed by hooks (independent of the report): any file change seen, and how many files
    # currently differ from the run's baseline.
    code_changed: bool = False
    files_changed: int = 0
    # First characters of the prompt (observed runs only); the full prompt is on RunDetail.
    prompt_excerpt: str | None = None

    @classmethod
    def from_row(cls, row: dict[str, Any]) -> RunSummary:
        return cls(
            run_id=row["run_id"],
            repository=RepositorySummary(
                id=row["repository_id"],
                name=row["repository_name"],
                path=row["repository_path"],
            ),
            state=row["state"],
            report_status="received" if row["has_report"] else "missing",
            task_status=row["task_status"],
            title=row.get("title"),
            summary=row["summary"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            session_id=row["session_id"],
            code_changed=row["code_changed"],
            files_changed=row["files_changed"],
            prompt_excerpt=row["prompt_excerpt"],
        )


class RunDetail(RunSummary):
    report: RunReport | None
    claude_session_id: str | None = None
    prompt: str | None = None
    prompt_id: str | None = None
    stopped_at: datetime | None = None
    stop_reason: str | None = None
    baseline: BaselineInfo | None = None
    changes_truncated: bool = False
    snapshot_at: datetime | None = None
    event_count: int = 0
    # Development-only token metrics. Both stay at their defaults unless the server runs with
    # SCRIBERUN_DEV_METRICS enabled (the route fills them in), so normal responses are unchanged.
    dev_metrics: bool = False
    usage: RunUsage | None = None

    @classmethod
    def from_row(cls, row: dict[str, Any], *, dev_metrics: bool = False) -> RunDetail:
        base = RunSummary.from_row(row)
        report = RunReport.model_validate(row["report"]) if row["report"] is not None else None
        baseline = BaselineInfo.model_validate(row["baseline"]) if row["baseline"] else None
        return cls(
            **base.model_dump(),
            report=report,
            claude_session_id=row["claude_session_id"],
            prompt=row["prompt"],
            prompt_id=row["prompt_id"],
            stopped_at=row["stopped_at"],
            stop_reason=row["stop_reason"],
            baseline=baseline,
            changes_truncated=row["changes_truncated"],
            snapshot_at=row["snapshot_at"],
            event_count=row["event_count"],
            dev_metrics=dev_metrics,
            usage=RunUsage.model_validate(row["usage"])
            if dev_metrics and row.get("usage")
            else None,
        )


class EventOut(BaseModel):
    id: int
    occurred_at: datetime
    type: str
    tool_name: str | None
    status: str
    summary: str
    detail: dict[str, Any]

    @classmethod
    def from_row(cls, row: dict[str, Any]) -> EventOut:
        return cls(
            id=row["id"],
            occurred_at=row["occurred_at"],
            type=row["event_type"],
            tool_name=row["tool_name"],
            status=row["status"],
            summary=row["summary"],
            detail=row["detail"],
        )


class EventList(BaseModel):
    events: list[EventOut]
    # Events stored for the run; may exceed len(events) when the list is limited.
    total: int


class FileOut(BaseModel):
    path: str
    change_type: str
    # "text" has a diff; binary/oversize/sensitive/budget are recorded by path only.
    content: str
    additions: int
    deletions: int
    diff_truncated: bool
    has_diff: bool
    updated_at: datetime


class FileList(BaseModel):
    files: list[FileOut]
    total_changed: int
    truncated: bool
    taken_at: datetime | None


class FileDiff(BaseModel):
    path: str
    change_type: str
    content: str
    diff: str | None
    additions: int
    deletions: int
    diff_truncated: bool
    updated_at: datetime


# Version of the RunBundle layout, written into every export so a reader can tell what it holds.
BUNDLE_VERSION = 1


class RunBundle(BaseModel):
    """One run as stored, everything an export needs, read in a single consistent snapshot.

    The same models as the granular endpoints, so a bundle holds exactly what the dashboard shows.
    Development token metrics are never part of it. What an export leaves out (activity, local
    paths, the agent's analysis) is decided by the exporter after this is read.
    """

    bundle_version: int = BUNDLE_VERSION
    run: RunDetail
    events: EventList
    files: FileList
    # The captured diff of every file that has one, by path.
    diffs: dict[str, FileDiff]
