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
    "explanation of it. Call record_run once, after the task is finished, with the run id given "
    "in the ScribeRun instruction.\n"
    "Every observed changed file needs a file note. If you are unsure which files changed (a long "
    "task, compacted context, files changed by commands or generators), call get_run_changes "
    "without a path for the lightweight file list; fetch a single diff only when you need it. "
    "Skip both when you already know your changes.\n"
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
    "file does, what it contains and its role in the application, specifically even for helpers "
    "and utilities (not 'utility functions'). Then what changed and why. Depth follows "
    "significance: significant files get logic changes with before, after, why and "
    "consequences; tests, docs, styling and mechanical edits get a concise but meaningful role "
    "and change line. Group related edits; never leave a significant change out. Copy anchors "
    "exactly from changed lines. Unchanged files you read that explain the change go in "
    "context_files. If a very large run cannot fit a note for every file, add a limitation "
    "starting 'Analysis incomplete:' saying how many files are not explained.\n"
    "operations: the application operations whose behavior changed. Prioritize: explain the "
    "most significant (about six) in full, with before/after steps and a flow that follows the "
    "actual execution: the order calls happen, the data passed, branch conditions, async "
    "hand-offs, retries and failure paths, including unchanged nodes needed to follow it. Set "
    "status 'added' for an operation that did not exist before; leave before empty when you do "
    "not know how it worked. Give the rest a title and summary only. A simple or local change "
    "needs no flow. If a significant operation does not fit, add a limitation starting "
    "'Analysis incomplete:' that names it. nodes: a specific responsibility (what it receives, "
    "decides, stores or returns) and a concrete behavior_change, never just 'New' or 'The X "
    "view'; source_refs give the exact file and symbol. "
    "impacts: only categories really affected, each linked to an operation, node or file.\n"
    "review_guide.items: only changes whose consequences deserve a closer look; set high only "
    "when justified. next_actions: what the developer still has to do."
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
            return f"ScribeRun report {status} for run {run_id}."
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
