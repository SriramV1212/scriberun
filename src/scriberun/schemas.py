"""Version 1 run-report schema, shared by the MCP adapter and the API server.

The report is written by Claude Code at task completion. It is a *model claim*, not observed
evidence: the server stores it verbatim after validation and never presents it as verified
behavior. Every field is bounded so a report cannot be used to push unbounded data into storage.
"""

from __future__ import annotations

import re
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

SCHEMA_VERSION = 1

# Identifiers are short slugs so the UI can use them as stable keys and diagram node names.
_SLUG_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$"

Slug = Annotated[str, StringConstraints(pattern=_SLUG_PATTERN)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Step = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]

_WINDOWS_DRIVE = re.compile(r"^[A-Za-z]:")


class _Strict(BaseModel):
    """Reject unknown fields so typos from the model surface as actionable errors."""

    model_config = ConfigDict(extra="forbid")


def check_repo_relative_path(value: str) -> str:
    """Validate a repository-relative path (shared by report source refs and file changes)."""
    if "\x00" in value:
        raise ValueError("path must not contain NUL bytes")
    if value.startswith(("/", "\\", "~")) or _WINDOWS_DRIVE.match(value):
        raise ValueError("path must be relative to the repository root")
    if ".." in re.split(r"[\\/]", value):
        raise ValueError("path must not contain '..' segments")
    return value


class SourceRef(_Strict):
    path: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)] = (
        Field(description="Path relative to the repository root, using forward slashes.")
    )
    symbol: Label | None = Field(
        default=None,
        description="Function, class or component name in that file. Do not guess line numbers.",
    )

    @field_validator("path")
    @classmethod
    def _relative_repo_path(cls, value: str) -> str:
        return check_repo_relative_path(value)


class BehaviorChange(_Strict):
    id: Slug = Field(description="Stable identifier, e.g. 'change-1'.")
    title: Label
    description: Text = Field(description="Focused explanation of what behaves differently.")
    representation: Literal["flow", "comparison"] = Field(
        description="'flow' for ordered steps; 'comparison' for a before/after property list."
    )
    before_steps: list[Step] = Field(
        default_factory=list,
        max_length=30,
        description="Behavior before the change. Leave empty if unknown; add an uncertainty.",
    )
    after_steps: list[Step] = Field(default_factory=list, max_length=30)
    uncertainties: list[Note] = Field(default_factory=list, max_length=20)


NodeKind = Literal["function", "method", "class", "component", "module", "service", "other"]


class Node(_Strict):
    id: Slug = Field(description="Stable identifier, e.g. 'component-1'.")
    parent_id: Slug | None = Field(
        default=None, description="Id of the enclosing node (e.g. the class of a method)."
    )
    kind: NodeKind
    name: Label
    responsibility: Text
    behavior_change: Text = Field(description="What changed in this node, or 'unchanged'.")
    related_node_ids: list[Slug] = Field(
        default_factory=list, max_length=30, description="Immediate dependencies / dependents."
    )
    source_refs: list[SourceRef] = Field(default_factory=list, max_length=20)


class Decision(_Strict):
    choice: Text
    reason: Text
    alternatives_recorded: list[Note] = Field(
        default_factory=list,
        max_length=10,
        description="Only alternatives actually considered during the task; never invented ones.",
    )


class Verification(_Strict):
    check: Text = Field(description="The check that was run, e.g. the exact test command.")
    outcome: Literal["passed", "failed", "unknown"]


class RunReport(_Strict):
    schema_version: Literal[1] = SCHEMA_VERSION
    run_id: UUID = Field(description="The run id given in the ScribeRun instruction.")
    task_status: Literal["completed", "incomplete", "failed", "unknown"]
    summary: Text = Field(description="What was implemented or attempted.")
    behavior_changes: list[BehaviorChange] = Field(default_factory=list, max_length=25)
    nodes: list[Node] = Field(default_factory=list, max_length=100)
    decisions: list[Decision] = Field(default_factory=list, max_length=25)
    verification: list[Verification] = Field(default_factory=list, max_length=25)
    incomplete_work: list[Note] = Field(default_factory=list, max_length=25)
    limitations: list[Note] = Field(default_factory=list, max_length=25)

    @model_validator(mode="after")
    def _check_references(self) -> RunReport:
        _require_unique([c.id for c in self.behavior_changes], "behavior_changes")
        _require_unique([n.id for n in self.nodes], "nodes")

        parents = {n.id: n.parent_id for n in self.nodes}
        for node in self.nodes:
            if node.parent_id is not None and node.parent_id not in parents:
                raise ValueError(f"node '{node.id}' has unknown parent_id '{node.parent_id}'")
            for related in node.related_node_ids:
                if related not in parents:
                    raise ValueError(f"node '{node.id}' references unknown node '{related}'")
        for node_id in parents:
            _require_acyclic(node_id, parents)
        return self


def _require_unique(ids: list[str], what: str) -> None:
    seen: set[str] = set()
    for item in ids:
        if item in seen:
            raise ValueError(f"duplicate id '{item}' in {what}")
        seen.add(item)


def _require_acyclic(start: str, parents: dict[str, str | None]) -> None:
    current: str | None = start
    for _ in range(len(parents) + 1):
        if current is None:
            return
        current = parents[current]
        if current == start:
            raise ValueError(f"parent_id cycle involving node '{start}'")


class RepositoryRef(_Strict):
    """Identity of the repository a report was produced in (stored as text only)."""

    path: Annotated[str, StringConstraints(min_length=1, max_length=4096)]
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]

    @field_validator("path")
    @classmethod
    def _no_nul(cls, value: str) -> str:
        if "\x00" in value:
            raise ValueError("path must not contain NUL bytes")
        return value


class ReportSubmission(_Strict):
    """Body of ``POST /api/reports`` sent by the MCP adapter."""

    repository: RepositoryRef
    report: RunReport
