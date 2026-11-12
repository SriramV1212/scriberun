"""Response models for the run-query endpoints."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel

from scriberun.schemas import RunReport


class RepositorySummary(BaseModel):
    id: UUID
    name: str
    path: str


class RunSummary(BaseModel):
    run_id: UUID
    repository: RepositorySummary
    # What ScribeRun itself observed about the run ('unobserved' = report only, no hook data).
    state: str
    # 'received' when a structured report was saved, otherwise 'missing'.
    report_status: str
    # Model-claimed values from the report; None when there is no report.
    task_status: str | None
    summary: str | None
    created_at: datetime
    updated_at: datetime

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
            summary=row["summary"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )


class RunDetail(RunSummary):
    report: RunReport | None

    @classmethod
    def from_row(cls, row: dict[str, Any]) -> RunDetail:
        base = RunSummary.from_row(row)
        report = RunReport.model_validate(row["report"]) if row["report"] is not None else None
        return cls(**base.model_dump(), report=report)
