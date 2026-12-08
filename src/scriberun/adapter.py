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

# Claude Code cuts an MCP server's instructions at 4,096 characters (v2.1.296 and later; older
# versions at 2,048) and tells nobody, so anything past the cut never reaches Claude. Keep this text
# well under the limit (tests enforce INSTRUCTIONS_BUDGET), with the most important guidance first.
# Per-field guidance belongs in the schema field descriptions (schemas.py), which are not cut.
INSTRUCTIONS = (
    "ScribeRun shows the developer the observed diff of each coding task next to your "
    "explanation of it. Short and specific beats complete: put the point first. Call "
    "record_run once, after the task is finished, with the run id given in the ScribeRun "
    "instruction.\n"
    "The developer reads these first, so fill them whenever they apply: impacts (each area really "
    "affected, linked to the files that implement it); review_guide.next_actions (what the "
    "developer must do for the change to work, such as a migration, an environment variable or a "
    "manual check); limitations (only caveats that change how far the result can be trusted, "
    "never a required action, deferred work or a failed check already in verification); "
    "file_notes (one for every changed file, never only the important ones).\n"
    "Report only what you know: say 'unknown' or add an uncertainty instead of inventing earlier "
    "behavior, reasons, relationships, test results or line numbers.\n"
    "Spend words by significance, not by lines changed or by frontend versus backend. Explain in "
    "depth what changes system behavior: business logic and correctness; data handling and "
    "persistence; security and authentication; API contracts; concurrency, retries and "
    "idempotency; caching and state; error handling and reliability; architecture. Styling, "
    "formatting, renames, mechanical edits and docs get one short line. Frontend changes are not "
    "cosmetic when they affect behavior, authentication, caching, API calls or state. No "
    "generic text such as 'updated error handling'. Say each thing once: role, change, why and "
    "the logic changes must not repeat each other.\n"
    "file_notes: role says what the file itself does and must stay true if the edit is undone; "
    "change and why say what this task did. Depth follows technical significance, not file type: "
    "any file with a meaningful logic change gets logic_changes, tests included, one per "
    "distinct mechanism and not one per file, and every significant change is explained. "
    "related lists the files a file calls or is called by. Copy anchors exactly from changed "
    "lines so Show in diff finds them. Unchanged files you read that explain the change go in "
    "context_files. If a very large run cannot fit a note for every file, add a limitation "
    "starting 'Analysis incomplete:' saying how many files are not explained.\n"
    "If you are unsure which files changed (a long task, compacted context, files changed by "
    "commands or generators), call get_run_changes without a path for the lightweight file list; "
    "fetch a single diff only when you need it. Skip both when you already know your changes.\n"
    "A run covers only the changes made since its own prompt; files changed under an earlier "
    "prompt belong to that run. When this prompt continues earlier work, explain this run's "
    "changes first; you may keep notes for files changed earlier when they help, and say in the "
    "summary that the task continues earlier work.\n"
    "operations: the application operations whose behavior changed. Explain the most "
    "significant (about six) with a summary and the files that implement them; give the rest a "
    "title and summary only. Add before/after steps and a flow only when you need them to "
    "explain significant behavior that spans several files. If a significant operation does "
    "not fit, add a limitation starting 'Analysis incomplete:' that names it."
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
