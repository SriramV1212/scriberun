"""Run-report schema (versions 1 to 3), shared by the MCP adapter and the API server.

The report is written by Claude Code at task completion. It is a *model claim*, not observed
evidence: the server stores it verbatim after validation and never presents it as verified
behavior. Every field is bounded so a report cannot be used to push unbounded data into storage.
The format does not depend on who produces it, so another analysis producer could fill it later.

Each version only adds optional fields, so every stored report of an earlier version is still
valid:

* Version 2: review guidance, per-file explanations with their logic changes, folder notes,
  unchanged context files, invariants, component groups and labelled relations, and the
  interactions behind a behavior change.
* Version 3: affected application ``operations`` (before/after and a flow between nodes),
  system ``impacts`` by category, a ``status`` per node, and the kind, data and condition of each
  flow step. Operations, impacts, nodes and files refer to each other by id and path, so the
  Overview, Review and Files views reuse the same facts instead of repeating them.

Fields that version 3 replaced (``behavior_changes``, ``review_guide.start_here``,
``Node.related_node_ids``) and ``schema_version`` are still accepted and stored, but are left out
of the JSON schema Claude sees (``SkipJsonSchema``), so they cost no context and are not offered
to new reports.
"""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

SCHEMA_VERSION = 3
# One note per changed file. Hooks capture at most 500 changed files per run; reports that large
# give mechanical files a one-line note, and say in a limitation if any still do not fit.
MAX_FILE_NOTES = 300

# Identifiers are short slugs so the UI can use them as stable keys and diagram node names.
_SLUG_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$"

Slug = Annotated[str, StringConstraints(pattern=_SLUG_PATTERN)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Step = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
RunTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Note = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
# What a file does: one sentence for a small file, a few short lines for a large one.
FileRole = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]

_WINDOWS_DRIVE = re.compile(r"^[A-Za-z]:")


def _drop_titles(schema: dict[str, Any]) -> None:
    """Generated titles only repeat the field names; leaving them out keeps the tool schema
    Claude reads (and pays for in tokens) smaller."""
    schema.pop("title", None)
    for prop in schema.get("properties", {}).values():
        prop.pop("title", None)


class _Strict(BaseModel):
    """Reject unknown fields so typos from the model surface as actionable errors."""

    model_config = ConfigDict(extra="forbid", json_schema_extra=_drop_titles)


def check_repo_relative_path(value: str) -> str:
    """Validate a repository-relative path (shared by report source refs and file changes)."""
    if "\x00" in value:
        raise ValueError("path must not contain NUL bytes")
    if value.startswith(("/", "\\", "~")) or _WINDOWS_DRIVE.match(value):
        raise ValueError("path must be relative to the repository root")
    if ".." in re.split(r"[\\/]", value):
        raise ValueError("path must not contain '..' segments")
    return value


RepoPath = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=500),
    AfterValidator(check_repo_relative_path),
]
GroupName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
RelationLabel = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)
]
# A snippet copied from one changed line of the diff. Single line, so it can be searched for.
Anchor = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=3, max_length=160, pattern=r"^[^\n\r]*$"),
]

Significance = Literal["behavior", "supporting", "cosmetic"]
_SIGNIFICANCE_HELP = (
    "behavior: changes what the system does; supporting: wiring, types, tests, refactors; "
    "cosmetic: styling, formatting, renames, docs."
)


class SourceRef(_Strict):
    path: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)] = (
        Field(description="Path relative to the repository root, using forward slashes.")
    )
    symbol: Label | None = Field(
        default=None,
        description="Function, class or component name in that file. Do not guess line numbers.",
    )
    role: Step | None = Field(
        default=None,
        description="How this file takes part in the change for this node, in one short line.",
    )

    @field_validator("path")
    @classmethod
    def _relative_repo_path(cls, value: str) -> str:
        return check_repo_relative_path(value)


class LogicChange(_Strict):
    """One meaningful change to the logic of a file, explained next to its diff."""

    title: Label = Field(description="Specific, e.g. 'Retries stop after 3 attempts'.")
    significance: Significance = Field(default="behavior", description=_SIGNIFICANCE_HELP)
    before: Note | None = Field(
        default=None, description="How it worked before. Omit for new code or when unknown."
    )
    after: Note = Field(
        description=(
            "How it works now, specifically. For example: 'If the database transaction fails, "
            "the consumer rolls back without committing the Kafka offset, so the event is "
            "redelivered'."
        )
    )
    why: Note | None = Field(default=None, description="Why the change was needed.")
    consequences: Note | None = Field(
        default=None,
        description=(
            "The effect on behavior: what callers, data or failure paths see now. Not a repeat "
            "of after."
        ),
    )
    symbols: list[Label] = Field(
        default_factory=list, max_length=6, description="Functions or classes involved."
    )
    anchors: list[Anchor] = Field(
        default_factory=list,
        max_length=4,
        description=(
            "Distinctive text copied exactly from an added or removed line, so Show in diff "
            "finds it."
        ),
    )


class RelatedFile(_Strict):
    path: RepoPath = Field(description="A file this one calls, uses or is used by.")
    how: Step = Field(
        description="What it calls, passes, reads or returns, e.g. 'sends the key it builds'."
    )


class FileNote(_Strict):
    """What one changed file is for. The observed diff comes from ScribeRun, not from here."""

    path: RepoPath = Field(description="Repository-relative path of a file you changed.")
    role: FileRole = Field(
        description=(
            "What this file does, whatever this task changed in it: it must stay true if the edit "
            "is undone, so never say what was added or changed (that goes in change). Its main "
            "responsibilities and the logic it contains. A small file gets one specific sentence. "
            "A larger file gets a few short lines (one per main responsibility, 3 to 5 at "
            "most) that name the real functions, classes or constants in backticks, never an "
            "inventory of every helper. Be specific even for helpers and utilities (not "
            "'utility functions'). Describe only what you have seen of the file and never "
            "invent names; if you saw only part of a large file, describe that part and do not "
            "imply you know the rest, and do not read more of it just to write this. For a "
            "deleted file: what it did."
        )
    )
    change: Step | None = Field(
        default=None, description="What you changed in it during this task, in one short line."
    )
    group: GroupName | None = Field(
        default=None,
        description=(
            "Short functional group shared by related files, e.g. 'API', 'Tests', 'Docs'. Give "
            "every note one, so the dashboard can list files by function."
        ),
    )
    significance: Significance | None = Field(default=None, description=_SIGNIFICANCE_HELP)
    why: Note | None = Field(
        default=None,
        description="Why it changed, was added or was removed.",
    )
    logic_changes: list[LogicChange] = Field(
        default_factory=list,
        max_length=8,
        description=(
            "Most significant first. Any file with a meaningful logic change gets these, tests "
            "included. One item per distinct mechanism (an access check, a query, a transaction, "
            "an error path, a retry rule each get their own, with their own symbols and "
            "anchors), not one per file. Fold trivial edits into the mechanism they belong to; "
            "never drop a significant one. Describe the mechanism (the condition, call, state "
            "change, data transformation, transaction, API contract, error path or security "
            "check), never 'improved error handling'. Empty for cosmetic or mechanical files."
        ),
    )
    related: list[RelatedFile] = Field(
        default_factory=list,
        max_length=8,
        description=(
            "Files this one calls, reads, writes or passes data to, or that call it, and what "
            "passes between them. Add them whenever such an interaction exists; never files "
            "that just share a change."
        ),
    )
    review: Note | None = Field(
        default=None,
        description="What to check here, only if the logic changes do not already say it.",
    )


class DirectoryNote(_Strict):
    path: RepoPath = Field(description="Folder of changed files.")
    role: Step = Field(description="Responsibility.")
    contribution: Step | None = Field(
        default=None, description="How it contributes to this change."
    )


class ContextFile(_Strict):
    """An unchanged file you already read and that helps explain the change."""

    path: RepoPath = Field(description="A file you did not change.")
    role: Step = Field(description="Responsibility.")
    relevance: Step = Field(description="Why it matters for this change.")


class ReviewItem(_Strict):
    """Something that deserves a reviewer's attention because of its consequences."""

    title: Label = Field(description="Descriptive, e.g. 'Duplicate payments on retry'.")
    why: Note = Field(description="Why it matters: what could go wrong.")
    check: Note = Field(description="What specifically to check.")
    path: RepoPath = Field(description="Where the implementation is.")
    symbol: Label | None = Field(default=None, description="Function or class there, if any.")
    high: bool = Field(
        default=False,
        description="Only for real risks to correctness, security or data.",
    )


class ReviewFocus(_Strict):
    path: RepoPath = Field(description="Repository-relative path the reviewer should open.")
    symbol: Label | None = Field(default=None, description="Function or class to look at there.")
    why: Step = Field(description="Why this deserves the reviewer's attention, in one line.")
    priority: Literal["high", "medium", "low"] = "medium"


class ReviewGuide(_Strict):
    items: list[ReviewItem] = Field(
        default_factory=list,
        max_length=8,
        description="By consequence, not size; most important first. Empty if trivial.",
    )
    # Older form of review priorities (version 2), replaced by ``items``.
    start_here: SkipJsonSchema[list[ReviewFocus]] = Field(default_factory=list, max_length=8)
    next_actions: list[Step] = Field(
        default_factory=list,
        max_length=10,
        description=(
            "Only what the developer must do for the change to work or be trusted (a migration, "
            "an environment variable, a manual check, a dependency), one step each with every "
            "command in backticks. A migration to apply, an environment variable or a manual "
            "check is a next action, never a limitation. Never commit, review or continue."
        ),
    )


InteractionKind = Literal["call", "return", "async", "data", "failure"]


class Interaction(_Strict):
    """One call or hand-off between two nodes, as part of a behavior change or an operation."""

    source: Slug = Field(description="Id of the node that acts.")
    target: Slug = Field(description="Id of the node it calls, reads from or passes data to.")
    action: Step = Field(description="What happens, e.g. 'calls with the parsed route'.")
    phase: Literal["before", "after", "both"] = Field(
        default="after",
        description="'before': only before the change; 'after': only after it; 'both': unchanged.",
    )
    # Added in version 3.
    kind: InteractionKind = Field(
        default="call",
        description=(
            "call: request or call; return: response; async: message, event or background work; "
            "data: reads or writes stored data; failure: error path."
        ),
    )
    data: Step | None = Field(default=None, description="What is passed, if it matters.")
    condition: Step | None = Field(
        default=None, description="When this step happens, for a branch, e.g. 'if already seen'."
    )


class BehaviorChange(_Strict):
    """Older form of a before/after comparison. Version 3 producers use ``operations``."""

    id: Slug = Field(description="Stable identifier, e.g. 'change-1'.")
    title: Label
    description: Text = Field(
        description="What the affected code does differently, in technical terms."
    )
    representation: Literal["flow", "comparison"] = Field(
        description="'flow' for ordered steps; 'comparison' for a before/after property list."
    )
    before_steps: list[Step] = Field(
        default_factory=list,
        max_length=30,
        description="Old behavior in order. Empty if unknown (add an uncertainty).",
    )
    after_steps: list[Step] = Field(default_factory=list, max_length=30)
    uncertainties: list[Note] = Field(default_factory=list, max_length=20)
    node_ids: list[Slug] = Field(
        default_factory=list,
        max_length=20,
        description="Ids of the nodes (components) that implement this behavior change.",
    )
    paths: list[RepoPath] = Field(
        default_factory=list,
        max_length=20,
        description="Files that take part in this behavior change.",
    )
    interactions: list[Interaction] = Field(
        default_factory=list,
        max_length=40,
        description="Calls between nodes, in order. Only ones you saw; never guess.",
    )


class Operation(_Strict):
    """An application operation whose behavior changed, e.g. 'Process a payment event'."""

    id: Slug = Field(description="Stable identifier, e.g. 'op-1'.")
    title: Label = Field(description="The operation as a user or caller knows it.")
    status: Literal["added", "changed", "removed"] | None = Field(
        default=None,
        description=(
            "added: the operation did not exist before this run; removed: it no longer exists. "
            "Leave out when unsure."
        ),
    )
    summary: Note = Field(description="What changed in it, specifically.")
    # One-line comparison (added in version 3 with the first Overview). No view shows it now, so it
    # is accepted and stored but left out of the schema Claude sees.
    before_summary: SkipJsonSchema[Step | None] = Field(default=None)
    after_summary: SkipJsonSchema[Step | None] = Field(default=None)
    why: Note | None = Field(default=None, description="Why, if known and not obvious.")
    trigger: Step | None = Field(
        default=None,
        description=(
            "What starts it, e.g. 'POST /payments' or 'a queue message'. Leave out when the "
            "title already says it."
        ),
    )
    before: list[Step] = Field(
        default_factory=list,
        max_length=20,
        description=(
            "How it worked before, in order. Empty for a new operation (status 'added') or when "
            "you do not know; never reconstruct it without evidence."
        ),
    )
    after: list[Step] = Field(default_factory=list, max_length=20, description="How it works now.")
    flow: list[Interaction] = Field(
        default_factory=list,
        max_length=40,
        description=(
            "The steps as the code executes them, in order: each call, response, async hand-off, "
            "data access and failure path between nodes, with its branch condition and the data "
            "passed when they matter. Include unchanged nodes needed to follow it. Mark steps "
            "that only existed before or only exist now. Leave empty for a simple change."
        ),
    )
    node_ids: list[Slug] = Field(
        default_factory=list, max_length=20, description="Nodes involved, if not all in flow."
    )
    paths: list[RepoPath] = Field(
        default_factory=list, max_length=20, description="Files that implement the change."
    )
    uncertainties: list[Note] = Field(default_factory=list, max_length=10)


ImpactCategory = Literal[
    "business_logic",
    "api",
    "security",
    "auth",
    "data",
    "reliability",
    "concurrency",
    "caching",
    "performance",
    "observability",
    "configuration",
    "architecture",
]
_IMPACT_HELP = (
    "business_logic: rules, calculations, correctness. api: contracts callers rely on "
    "(endpoints, request/response, public functions, CLI). security: validation, secrets, "
    "exposure. auth: who may do what. data: stored data, schema, queries, transactions. "
    "reliability: errors, retries, timeouts. concurrency: parallel access, ordering. caching: "
    "cached or stale state. performance: speed, resource use. observability: logs, metrics, "
    "traces. configuration: settings, build, deployment. architecture: module boundaries, "
    "dependencies."
)


class ImpactCheck(_Strict):
    """One place a reviewer should look to judge an impact, and what to look for there."""

    path: RepoPath = Field(description="Where the implementation is.")
    symbol: Label | None = Field(default=None, description="Function or class there, if any.")
    look_for: Note = Field(description="Exactly what to inspect there and why it matters.")


class Impact(_Strict):
    """How the change affects one part of the system. Only for categories really affected."""

    category: ImpactCategory = Field(description=_IMPACT_HELP)
    summary: Note = Field(
        description=(
            "The specific change in this area, one short technical point per line (the endpoint, "
            "table, constraint or check, and what it accepts, stores or returns)."
        )
    )
    implication: Note | None = Field(
        default=None,
        description=(
            "What it means for callers, operators or data, one point per line. Not a repeat of "
            "the summary."
        ),
    )
    high: bool = Field(
        default=False, description="Only for real risks to correctness, security or data."
    )
    # Accepted and stored, but no view shows them and Claude is not asked for them: the Overview
    # lists an area's points and files, and what to check in a file belongs in its file note.
    reach: SkipJsonSchema[Literal["local", "broad"] | None] = Field(default=None)
    checks: SkipJsonSchema[list[ImpactCheck]] = Field(default_factory=list, max_length=12)
    operation_ids: list[Slug] = Field(default_factory=list, max_length=6)
    node_ids: list[Slug] = Field(default_factory=list, max_length=10)
    paths: list[RepoPath] = Field(
        default_factory=list,
        max_length=10,
        description="Link each impact to at least one operation, node or file.",
    )


NodeKind = Literal["function", "method", "class", "component", "module", "service", "other"]
NodeStatus = Literal["added", "changed", "removed", "unchanged"]


class Relation(_Strict):
    target: Slug = Field(description="Id of the node this one depends on or acts on.")
    label: RelationLabel = Field(
        description="Short verb phrase read as '<this node> <label> <target>', e.g. 'calls'."
    )


class Node(_Strict):
    id: Slug = Field(description="Stable identifier, e.g. 'component-1'.")
    parent_id: Slug | None = Field(
        default=None, description="Id of the enclosing node (e.g. the class of a method)."
    )
    kind: NodeKind
    name: Label
    responsibility: Text = Field(
        description=(
            "What this node does in the application and in this flow, specifically: what it "
            "receives, decides, stores or returns. Never only its name or kind."
        )
    )
    behavior_change: Text = Field(
        description=(
            "What it does differently now, concretely (the new check, call, state or error), or "
            "'unchanged'. Not just 'New' or 'Updated'."
        )
    )
    # Unlabelled links (versions 1 and 2), replaced by ``relations``.
    related_node_ids: SkipJsonSchema[list[Slug]] = Field(default_factory=list, max_length=30)
    source_refs: list[SourceRef] = Field(default_factory=list, max_length=20)
    group: GroupName | None = Field(
        default=None,
        description="Functional area shared by related nodes, e.g. 'Routing', 'Report schema'.",
    )
    relations: list[Relation] = Field(
        default_factory=list,
        max_length=20,
        description="Labelled dependencies on other nodes.",
    )
    status: NodeStatus | None = Field(
        default=None, description="Whether this run added, changed or removed it."
    )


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
    evidence: Note | None = Field(
        default=None,
        description="What you actually saw, e.g. '42 passed'. Omit rather than guess.",
    )


class RunReport(_Strict):
    # Set by the producer's ScribeRun version; Claude never needs to send it.
    schema_version: SkipJsonSchema[Literal[1, 2, 3]] = SCHEMA_VERSION
    run_id: UUID = Field(description="The run id given in the ScribeRun instruction.")
    task_status: Literal["completed", "incomplete", "failed", "unknown"]
    # Added in version 3 (optional): older reports have none and get a title from their summary.
    title: RunTitle | None = Field(
        default=None,
        description=(
            "A short name for the task, like a pull request title: about eight words, no "
            "trailing period, e.g. 'Retry failed webhook deliveries'. Not the summary's first "
            "sentence."
        ),
    )
    summary: Text = Field(
        description=(
            "What was implemented or attempted: three to five points of about fifteen words, "
            "each a distinct outcome for someone using the software, not how it was built or "
            "what you ran (no 'not committed', test counts or file names). Write plain "
            "sentences with no dashes or bullet characters; the dashboard shows each as a "
            "bullet point."
        )
    )
    # Older form of before/after comparisons (versions 1 and 2), replaced by ``operations``.
    behavior_changes: SkipJsonSchema[list[BehaviorChange]] = Field(
        default_factory=list, max_length=25
    )
    nodes: list[Node] = Field(
        default_factory=list,
        max_length=100,
        description="Components that operations, impacts and flows refer to by id.",
    )
    decisions: list[Decision] = Field(default_factory=list, max_length=25)
    verification: list[Verification] = Field(
        default_factory=list,
        max_length=25,
        description=(
            "One entry per check you ran, with its real result. For a failure, say in evidence "
            "which test failed and why; the dashboard shows it, so do not repeat it elsewhere."
        ),
    )
    incomplete_work: list[Note] = Field(
        default_factory=list,
        max_length=25,
        description=(
            "Work this task asked for and you did not finish. Stages or parts the developer "
            "deferred or told you not to start are not incomplete."
        ),
    )
    limitations: list[Note] = Field(
        default_factory=list,
        max_length=25,
        description=(
            "Assumptions, unresolved issues and caveats that change how far the result can be "
            "trusted, most important first, one short sentence each. Leave out trivia and "
            "anything that is not a caveat: not a step the developer must take (that is a next "
            "action), not work deferred or not started on request, and not a failed check "
            "already listed under verification."
        ),
    )
    # Added in version 2. All optional, so version 1 reports validate unchanged.
    review_guide: ReviewGuide = Field(default_factory=ReviewGuide)
    file_notes: list[FileNote] = Field(
        default_factory=list,
        max_length=MAX_FILE_NOTES,
        description=(
            "One entry for every changed file, whatever its significance. Depth follows "
            "significance: tests, docs, styling and mechanical edits get a short role and change."
        ),
    )
    invariants: list[Note] = Field(
        default_factory=list,
        max_length=15,
        description="Rules the change relies on or must keep true, e.g. 'hooks always exit 0'.",
    )
    directory_notes: list[DirectoryNote] = Field(
        default_factory=list,
        max_length=20,
        description="What the folders holding the changed files are for. Skip obvious ones.",
    )
    context_files: list[ContextFile] = Field(
        default_factory=list,
        max_length=10,
        description="Unchanged files you already read that explain how the change works.",
    )
    # Added in version 3.
    operations: list[Operation] = Field(
        default_factory=list,
        max_length=12,
        description=(
            "Affected application operations, most significant first. Detail the most "
            "significant (about six); give the others a title and summary only."
        ),
    )
    impacts: list[Impact] = Field(
        default_factory=list,
        max_length=12,
        description=(
            "Only areas really affected, each linked to the files that implement the change "
            "(paths; the dashboard lists them as links)."
        ),
    )

    @model_validator(mode="after")
    def _check_references(self) -> RunReport:
        _require_unique([c.id for c in self.behavior_changes], "behavior_changes")
        _require_unique([o.id for o in self.operations], "operations")
        _require_unique([n.id for n in self.nodes], "nodes")
        _require_unique([f.path for f in self.file_notes], "file_notes")
        _require_unique([d.path for d in self.directory_notes], "directory_notes")
        _require_unique([c.path for c in self.context_files], "context_files")
        explained = {f.path for f in self.file_notes}
        for context in self.context_files:
            if context.path in explained:
                raise ValueError(
                    f"'{context.path}' is in both file_notes and context_files; context files "
                    "are files you did not change"
                )

        parents = {n.id: n.parent_id for n in self.nodes}
        for node in self.nodes:
            if node.parent_id is not None and node.parent_id not in parents:
                raise ValueError(f"node '{node.id}' has unknown parent_id '{node.parent_id}'")
            for related in node.related_node_ids:
                if related not in parents:
                    raise ValueError(f"node '{node.id}' references unknown node '{related}'")
            for relation in node.relations:
                if relation.target not in parents:
                    raise ValueError(
                        f"node '{node.id}' has a relation to unknown node '{relation.target}'"
                    )
                if relation.target == node.id:
                    raise ValueError(f"node '{node.id}' has a relation to itself")
        for change in self.behavior_changes:
            for node_id in change.node_ids:
                if node_id not in parents:
                    raise ValueError(
                        f"behavior change '{change.id}' references unknown node '{node_id}'"
                    )
            for step in change.interactions:
                for node_id in (step.source, step.target):
                    if node_id not in parents:
                        raise ValueError(
                            f"behavior change '{change.id}' has an interaction with unknown "
                            f"node '{node_id}'"
                        )
        self._check_operations(set(parents))
        for node_id in parents:
            _require_acyclic(node_id, parents)
        return self

    def _check_operations(self, node_ids: set[str]) -> None:
        for operation in self.operations:
            for node_id in operation.node_ids:
                if node_id not in node_ids:
                    raise ValueError(
                        f"operation '{operation.id}' references unknown node '{node_id}'"
                    )
            for step in operation.flow:
                for node_id in (step.source, step.target):
                    if node_id not in node_ids:
                        raise ValueError(
                            f"operation '{operation.id}' has a flow step with unknown node "
                            f"'{node_id}'"
                        )
        operation_ids = {o.id for o in self.operations}
        for impact in self.impacts:
            if not (impact.operation_ids or impact.node_ids or impact.paths):
                raise ValueError(
                    f"impact '{impact.category}' must reference an operation, node or path"
                )
            for operation_id in impact.operation_ids:
                if operation_id not in operation_ids:
                    raise ValueError(
                        f"impact '{impact.category}' references unknown operation '{operation_id}'"
                    )
            for node_id in impact.node_ids:
                if node_id not in node_ids:
                    raise ValueError(
                        f"impact '{impact.category}' references unknown node '{node_id}'"
                    )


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
