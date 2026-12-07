"""Local stdio MCP adapter exposing ``record_run`` and ``get_run_changes`` to Claude Code.

Claude Code launches this process.

* ``record_run`` validates the report (the tool's input schema is the ``RunReport`` model, so
  Claude sees the exact shape), then forwards it to the localhost ScribeRun API.
* ``get_run_changes`` is read-only: it returns the changes ScribeRun's hooks observed for a run of
  the current repository (the file list, or one file's diff in parts), using the same API the
  dashboard reads. Calling it is optional.

stdout carries only MCP protocol traffic; all logging goes to stderr.
"""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from typing import Annotated, Any
from uuid import UUID

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import Field

from scriberun.common import DEFAULT_API_URL, detect_repository_root, resolve_api_url
from scriberun.run_changes import format_file_diff, format_file_list
from scriberun.schemas import RepoPath, ReportSubmission, RepositoryRef, RunReport

__all__ = ["DEFAULT_API_URL", "build_server", "detect_repository", "main", "resolve_api_url"]

log = logging.getLogger("scriberun.adapter")

REQUEST_TIMEOUT_SECONDS = 10.0

INSTRUCTIONS = (
    "ScribeRun shows the developer the observed diff of each coding task next to your "
    "explanation of it. Short and specific beats complete: put the point first. Call "
    "record_run once, after the task is finished, with the run id given in the ScribeRun "
    "instruction.\n"
    "Every observed changed file needs a file note. If you are unsure which files changed (a long "
    "task, compacted context, files changed by commands or generators), call get_run_changes "
    "without a path for the lightweight file list; fetch a single diff only when you need it. "
    "Skip both when you already know your changes.\n"
    "A run covers only the changes made since its own prompt; files changed under an earlier "
    "prompt (for example before an interruption) belong to that run. When this prompt continues "
    "earlier work, explain this run's changes first; you may keep notes for files changed "
    "earlier when they help, and say in the summary that the task continues earlier work.\n"
    "Report only what you know: say 'unknown' or add an uncertainty instead of inventing earlier "
    "behavior, reasons, relationships, test results or line numbers.\n"
    "Spend words by significance, not by lines changed or by frontend versus backend. Explain in "
    "depth what changes system behavior: business logic and correctness; data handling and "
    "persistence; security and authentication; API contracts; concurrency, retries and "
    "idempotency; caching and state; error handling and reliability; architecture. Styling, "
    "formatting, renames, mechanical edits and docs get one short line. Frontend changes are not "
    "cosmetic when they affect behavior, authentication, caching, API calls or state. No "
    "generic text such as 'updated error handling', and no repetition across fields.\n"
    "file_notes: one for every changed file, never only the important ones. role says what the "
    "file itself does, whatever this task changed in it: it must stay true if the edit is "
    "undone, so never say what was added or changed (that goes in change). Give its main "
    "responsibilities and the logic it contains, specifically even for helpers and utilities "
    "(not 'utility functions'). A small file gets one sentence. A larger or more complex file "
    "gets one short line per main responsibility (3 to 5 at most, one per line), each naming "
    "the real functions, classes or constants in backticks, for example 'Reads events from the "
    "Kafka topic (`consume_events()`)'. Never list every helper. Use only what you have "
    "already seen of the file, copy names from the code and never invent them; if you saw only "
    "part of a large file, describe that part and do not imply you know the rest. Do not read "
    "more of a file just to write this. change is one specific line on what changed in "
    "this file, which the dashboard lists beside it; why says why it was needed. Say each thing "
    "once: role, change, why and the logic changes must not repeat each other. group is a short "
    "functional group shared by related files (API, Database, Tests, Docs); give one to every "
    "note, so the dashboard can list files by function. Depth follows technical significance, "
    "not file type: any file with a meaningful logic change gets logic_changes, tests and "
    "supporting files included; docs, styling and mechanical edits get a concise but meaningful "
    "role and change line. A logic change describes the mechanism: before and after name the "
    "condition, call, state change, data transformation, transaction, API contract, error path "
    "or security check, never 'improved error handling'. For example: 'If the database "
    "transaction fails, the consumer now rolls back without committing the Kafka offset, so the "
    "event is redelivered' or 'The consumer inserts the event id into processed_events in the "
    "same transaction as the payment update; a duplicate id stops the payment being processed "
    "again'. consequences is the effect on behavior: what callers, data or failure paths see "
    "now. symbols name the functions, classes or conditions responsible; copy anchors exactly "
    "from changed lines so Show in diff finds them. review only when there is something to "
    "check that the logic changes do not already say. related lists only files that really "
    "interact with this one and how (what it calls, passes, reads or returns), never files that "
    "merely belong to the same change. Group related edits; never leave a significant change "
    "out. Unchanged files you read that explain the change go in "
    "context_files. If a very large run cannot fit a note for every file, add a limitation "
    "starting 'Analysis incomplete:' saying how many files are not explained.\n"
    "operations: the application operations whose behavior changed. Explain the most "
    "significant (about six) with a summary and the files that implement them (paths); give the "
    "rest a title and summary only. Add before/after steps and a flow only when you need them to "
    "explain significant behavior that spans several files; then follow the actual execution: "
    "the order calls happen, the data passed, branch conditions, async hand-offs, retries and "
    "failure paths, including unchanged nodes needed to follow it. Set status 'added' for an "
    "operation that did not exist before; leave before empty when you do not know how it "
    "worked. A simple or local change needs no steps or flow. If a significant operation does "
    "not fit, add a limitation starting "
    "'Analysis incomplete:' that names it. Leave trigger out when the title already says it. "
    "nodes: a specific responsibility (what it receives, decides, stores or returns) and a "
    "concrete behavior_change, never just 'New' or 'The X view'; source_refs give the exact "
    "file and symbol. "
    "impacts: only areas really affected, each linked to the files that implement the change "
    "(paths; the dashboard lists them as links). summary: the specific change, one short "
    "technical point per line: the endpoint, table, constraint, check or transaction, and what "
    "it accepts, stores or returns; never 'improved reliability'. implication: one point per "
    "line on what that means for callers, operators or data, never a repeat of the summary. "
    "high is only for a real risk to correctness, security or data.\n"
    "summary: three to five points of about fifteen words, each a distinct outcome for someone "
    "using the software, not how "
    "it was built or what you ran (no 'not committed', test counts or file names); the dashboard "
    "shows them as bullet points. limitations: the assumptions, unresolved issues and caveats "
    "that change how far the result can be trusted, most important first, one short sentence "
    "each; leave out trivia and anything that is not a caveat. "
    "review_guide.items: only changes whose consequences deserve a closer look; set high only "
    "when justified. next_actions: only what the developer must do for the change to work or be "
    "trusted (a migration, an environment variable, a manual check, a dependency), one step "
    "each with every command in backticks; never commit, review or continue."
)


def detect_repository(start: Path | None = None) -> RepositoryRef:
    """Identify the repository Claude is working in (see ``detect_repository_root``)."""
    root = detect_repository_root(start)
    return RepositoryRef(path=str(root), name=root.name or str(root))


def build_server(api_url: str | None = None, repository: RepositoryRef | None = None) -> MCPServer:
    base_url = resolve_api_url(api_url)
    server = MCPServer("scriberun", instructions=INSTRUCTIONS)

    @server.tool(
        name="record_run",
        description=(
            "Record the final structured explanation of the coding task you just completed "
            "(or attempted) with ScribeRun. Call once at the end of the task, passing the "
            "run id from the ScribeRun instruction. Reports are best-effort; if the call "
            "fails, read the error, fix the report and retry once."
        ),
    )
    def record_run(
        run_id: Annotated[UUID, Field(description="The ScribeRun run id for this task.")],
        report: RunReport,
    ) -> str:
        if report.run_id != run_id:
            raise ToolError(
                f"run_id argument ({run_id}) does not match report.run_id ({report.run_id})"
            )
        submission = ReportSubmission(repository=repository or detect_repository(), report=report)
        try:
            response = httpx.post(
                f"{base_url}/api/reports",
                content=submission.model_dump_json(),
                headers={"content-type": "application/json"},
                timeout=REQUEST_TIMEOUT_SECONDS,
            )
        except httpx.HTTPError as exc:
            log.error("report not delivered: %s", type(exc).__name__, extra={"run_id": str(run_id)})
            raise ToolError(
                f"ScribeRun API is not reachable at {base_url} ({type(exc).__name__}). "
                "Is the ScribeRun stack running (docker compose up)? The report was not saved."
            ) from None

        if response.status_code == 200:
            status = response.json().get("status", "saved")
            log.info("report %s", status, extra={"run_id": str(run_id)})
            note = coverage_note(base_url, run_id, report)
            return f"ScribeRun report {status} for run {run_id}.{note}"
        if response.status_code == 422:
            raise ToolError(f"ScribeRun rejected the report: {_summarize_422(response)}")
        if response.status_code == 409:
            raise ToolError(
                "ScribeRun rejected the report: this run_id belongs to another repository."
            )
        log.error(
            "report rejected by API",
            extra={"run_id": str(run_id), "http_status": response.status_code},
        )
        raise ToolError(
            f"ScribeRun API returned HTTP {response.status_code}; the report was not saved."
        )

    @server.tool(
        name="get_run_changes",
        description=(
            "Optional, read-only. Returns the file changes ScribeRun observed for the current or "
            "an earlier run of this repository: without path, the changed files with their change "
            "type and line counts (no diffs); with path, that file's captured diff, in parts if "
            "it is large. Use it only when your own context is not enough to explain the changes."
        ),
    )
    def get_run_changes(
        run_id: Annotated[UUID, Field(description="The ScribeRun run id.")],
        path: Annotated[
            RepoPath | None,
            Field(description="A changed file from the list. Omit to get the list."),
        ] = None,
        part: Annotated[
            int, Field(ge=1, le=50, description="Which part of a large diff, from 1.")
        ] = 1,
    ) -> str:
        current = repository or detect_repository()
        run = _api_get(base_url, f"/api/runs/{run_id}", run_id)
        if run is None:
            raise ToolError(f"ScribeRun has no run {run_id}. Check the run id.")
        if run.get("repository", {}).get("path") != current.path:
            raise ToolError(
                f"Run {run_id} belongs to another repository; only runs of this repository "
                "can be read."
            )
        if path is None:
            listing = _api_get(base_url, f"/api/runs/{run_id}/files", run_id) or {}
            return format_file_list(run, listing)
        file = _api_get(base_url, f"/api/runs/{run_id}/files/diff", run_id, {"path": path})
        if file is None:
            raise ToolError(
                f"'{path}' is not among the observed changed files of run {run_id}. Call "
                "get_run_changes without a path for the list."
            )
        try:
            text, _ = format_file_diff(file, part)
        except ValueError as exc:
            raise ToolError(str(exc)) from None
        return text

    return server


NOTE_NAMES = 8


def _names(paths: list[str]) -> str:
    shown = ", ".join(paths[:NOTE_NAMES])
    return shown if len(paths) <= NOTE_NAMES else f"{shown} and {len(paths) - NOTE_NAMES} more"


def coverage_note(base_url: str, run_id: UUID, report: RunReport) -> str:
    """
    Compare the files the report explains with the files ScribeRun has observed so far for this
    run. Informational only: the report is already saved, the final snapshot is taken when the
    session stops, and any failure here returns an empty note.
    """
    try:
        response = httpx.get(f"{base_url}/api/runs/{run_id}/files", timeout=REQUEST_TIMEOUT_SECONDS)
        if response.status_code != 200:
            return ""
        listing = response.json()
    except (httpx.HTTPError, ValueError):
        return ""
    if not isinstance(listing, dict) or not listing.get("taken_at"):
        return ""  # nothing observed yet (or a run without hooks): there is nothing to compare
    observed = {f.get("path") for f in listing.get("files", []) if isinstance(f, dict)}
    explained = [note.path for note in report.file_notes]
    lines = []
    # A shortened list cannot prove a file is missing from it.
    not_changed = [] if listing.get("truncated") else [p for p in explained if p not in observed]
    if not_changed:
        lines.append(
            f"{len(not_changed)} explained file(s) have no change observed in this run so far: "
            f"{_names(not_changed)}. The dashboard lists them apart from this run's changed "
            "files, which is expected for files changed under an earlier prompt."
        )
    unexplained = sorted(p for p in observed - set(explained) if p)
    if unexplained:
        lines.append(
            f"{len(unexplained)} observed changed file(s) have no file note: {_names(unexplained)}."
        )
    if not lines:
        return ""
    return (
        "\nFor information (nothing was rejected): "
        + " ".join(lines)
        + " ScribeRun takes its final snapshot when the session stops; calling record_run "
        "again is optional."
    )


def _api_get(base_url: str, path: str, run_id: UUID, params: dict[str, str] | None = None) -> Any:
    """GET a read endpoint of the local API. Returns the JSON body, or None for a 404."""
    try:
        response = httpx.get(f"{base_url}{path}", params=params, timeout=REQUEST_TIMEOUT_SECONDS)
    except httpx.HTTPError as exc:
        log.error("changes not read: %s", type(exc).__name__, extra={"run_id": str(run_id)})
        raise ToolError(
            f"ScribeRun API is not reachable at {base_url} ({type(exc).__name__}). "
            "Is the ScribeRun stack running (docker compose up)?"
        ) from None
    if response.status_code == 404:
        return None
    if response.status_code != 200:
        log.error(
            "changes request failed",
            extra={"run_id": str(run_id), "http_status": response.status_code},
        )
        raise ToolError(f"ScribeRun API returned HTTP {response.status_code}.")
    return response.json()


def _summarize_422(response: httpx.Response) -> str:
    try:
        items = response.json()["detail"]
        return "; ".join(f"{'.'.join(i['loc'])}: {i['msg']}" for i in items[:10])
    except (ValueError, KeyError, TypeError):
        return "validation failed"


def main() -> None:
    logging.basicConfig(
        stream=sys.stderr,
        level=os.environ.get("SCRIBERUN_LOG_LEVEL", "INFO"),
        format='{"level":"%(levelname)s","logger":"%(name)s","message":"%(message)s"}',
    )
    build_server().run("stdio")


if __name__ == "__main__":
    main()
