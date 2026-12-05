"""Wire schemas for hook-observed data (``/api/monitor/*``).

Unlike a ``RunReport`` (the model's claims), everything here was observed by ScribeRun's hook
process. Fields are strict and bounded; the API re-validates what the hook sends.
"""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from scriberun.schemas import RepositoryRef, check_repo_relative_path

# Session / prompt ids become file names on the host and database keys: keep the alphabet small.
Ident = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
ShortText = Annotated[str, StringConstraints(min_length=1, max_length=300)]

MAX_PROMPT_CHARS = 4000
MAX_DIFF_CHARS = 250_000
MAX_FILES_PER_SNAPSHOT = 500


def _no_nul(value: str | None) -> str | None:
    if value is not None and "\x00" in value:
        raise ValueError("must not contain NUL bytes")  # PostgreSQL text cannot store them
    return value


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SkippedCounts(_Strict):
    binary: int = Field(default=0, ge=0, le=10_000_000)
    oversize: int = Field(default=0, ge=0, le=10_000_000)
    sensitive: int = Field(default=0, ge=0, le=10_000_000)
    budget: int = Field(default=0, ge=0, le=10_000_000)


class BaselineInfo(_Strict):
    """How complete the starting-state capture was (counts only: no paths, no content)."""

    status: Literal["complete", "partial", "unavailable"]
    tracked_files: int = Field(ge=0, le=10_000_000)
    skipped: SkippedCounts = Field(default_factory=SkippedCounts)
    note: Annotated[str, StringConstraints(max_length=300)] | None = None

    check_note = field_validator("note")(_no_nul)


class RunStart(_Strict):
    run_id: UUID
    repository: RepositoryRef
    claude_session_id: Ident
    prompt_id: Ident | None = None
    prompt: Annotated[str, StringConstraints(max_length=MAX_PROMPT_CHARS)] = ""
    started_at: AwareDatetime
    baseline: BaselineInfo

    check_prompt = field_validator("prompt")(_no_nul)


class EventDetail(_Strict):
    exit_code: int | None = Field(default=None, ge=-1000, le=1000)
    duration_ms: int | None = Field(default=None, ge=0, le=10**10)
    test_run: bool = False
    subagent: bool = False


class ActivityEvent(_Strict):
    occurred_at: AwareDatetime
    type: Literal["tool"] = "tool"
    tool_name: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    status: Literal["ok", "failed", "interrupted"]
    summary: ShortText
    detail: EventDetail = Field(default_factory=EventDetail)

    check_tool = field_validator("tool_name")(_no_nul)
    check_summary = field_validator("summary")(_no_nul)


FileChangeType = Literal["added", "modified", "deleted"]
# What was captured: "text" has a diff; the others are recorded by path and change type only.
FileContent = Literal["text", "binary", "oversize", "sensitive", "budget"]


class FileChange(_Strict):
    path: Annotated[str, StringConstraints(min_length=1, max_length=500)]
    change_type: FileChangeType
    content: FileContent
    diff: Annotated[str, StringConstraints(max_length=MAX_DIFF_CHARS)] | None = None
    additions: int = Field(default=0, ge=0, le=10_000_000)
    deletions: int = Field(default=0, ge=0, le=10_000_000)
    diff_truncated: bool = False

    check_path = field_validator("path")(check_repo_relative_path)
    check_diff = field_validator("diff")(_no_nul)


class ChangeSnapshot(_Strict):
    """The complete set of changes since the run's baseline at ``taken_at``.

    Snapshots *replace* the stored set, so a lost or reordered delivery cannot leave stale rows.
    """

    taken_at: AwareDatetime
    files: list[FileChange] = Field(default_factory=list, max_length=MAX_FILES_PER_SNAPSHOT)
    total_changed: int = Field(ge=0, le=10_000_000)
    truncated: bool = False

    @model_validator(mode="after")
    def _check(self) -> ChangeSnapshot:
        paths = [f.path for f in self.files]
        if len(set(paths)) != len(paths):
            raise ValueError("duplicate paths in snapshot")
        if self.total_changed < len(self.files):
            raise ValueError("total_changed is smaller than the number of files")
        return self


class EventSubmission(_Strict):
    """Body of ``POST /api/monitor/runs/{id}/events``."""

    event: ActivityEvent | None = None
    changes: ChangeSnapshot | None = None

    @model_validator(mode="after")
    def _non_empty(self) -> EventSubmission:
        if self.event is None and self.changes is None:
            raise ValueError("an event or a change snapshot is required")
        return self


class RunFinish(_Strict):
    """Body of ``POST /api/monitor/runs/{id}/finish``."""

    state: Literal["stopped", "interrupted", "errored"]
    reason: Annotated[str, StringConstraints(max_length=100)] | None = None
    finished_at: AwareDatetime
    changes: ChangeSnapshot | None = None

    check_reason = field_validator("reason")(_no_nul)


# -- development-only token metrics ----------------------------------------------------------------

UsageNote = Literal[
    "transcript_unavailable",
    "offset_unavailable",
    "prompt_boundary_guessed",
    "read_truncated",
    "unparseable_lines",
    "usage_without_message_id",
    "subagents_used",
]
_TOKENS = Field(ge=0, le=10**13)


class TokenCounts(_Strict):
    input: int = _TOKENS  # fresh (uncached) input
    output: int = _TOKENS
    cache_creation: int = _TOKENS
    cache_read: int = _TOKENS


class ReportCost(_Strict):
    """Size of the record_run call. Only ``message_output_tokens`` is exact, and it is an upper
    bound; ``estimated_tokens`` is derived from the size of the call's arguments."""

    calls: int = Field(ge=1, le=1000)
    input_chars: int = _TOKENS
    estimated_tokens: int = _TOKENS
    message_output_tokens: int = _TOKENS


class LookupCost(_Strict):
    """What the get_run_changes answers added to Claude's context, estimated from their size."""

    calls: int = Field(ge=1, le=10_000)
    result_chars: int = _TOKENS
    estimated_tokens: int = _TOKENS


class RunUsage(_Strict):
    """Token usage of one prompt, measured from the local transcript (numbers only)."""

    measured_at: AwareDatetime
    completeness: Literal["complete", "partial", "unavailable"]
    notes: list[UsageNote] = Field(default_factory=list, max_length=len(UsageNote.__args__))
    tokens: TokenCounts
    model_turns: int = Field(ge=0, le=10**7)
    models: list[Annotated[str, StringConstraints(min_length=1, max_length=100)]] = Field(
        default_factory=list, max_length=5
    )
    report: ReportCost | None = None
    lookups: LookupCost | None = None

    check_models = field_validator("models")(lambda v: [_no_nul(m) or "" for m in v])
