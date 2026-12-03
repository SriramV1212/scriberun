"""Local stdio MCP adapter exposing ``record_run`` to Claude Code.

Claude Code launches this process. It validates the report (the tool's input schema is the
``RunReport`` model, so Claude sees the exact shape), then forwards it to the localhost
ScribeRun API. stdout carries only MCP protocol traffic; all logging goes to stderr.
"""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from typing import Annotated
from uuid import UUID

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import Field

from scriberun.common import DEFAULT_API_URL, detect_repository_root, resolve_api_url
from scriberun.schemas import ReportSubmission, RepositoryRef, RunReport

__all__ = ["DEFAULT_API_URL", "build_server", "detect_repository", "main", "resolve_api_url"]

log = logging.getLogger("scriberun.adapter")

REQUEST_TIMEOUT_SECONDS = 10.0

INSTRUCTIONS = (
    "ScribeRun records a structured explanation of the coding task you just performed so the "
    "developer can review it next to the real diff. Call record_run once, after the task is "
    "finished, with the run id given in the ScribeRun instruction.\n"
    "Report only what you observed: say 'unknown' or add an uncertainty instead of inventing "
    "earlier behavior, alternatives, test results, execution paths or line numbers.\n"
    "Spend words by significance, not by lines changed or by frontend versus backend. Explain in "
    "depth what changes system behavior: business logic and correctness; database operations, "
    "transactions and schema; authentication and authorization; API contracts and requests; "
    "concurrency, async work, retries and idempotency; caching, state and data consistency; "
    "error handling and failure cases; architecture and dependencies. Styling, layout, "
    "formatting, renames and docs get one short line. Leave fields empty rather than filling "
    "them with generic text such as 'updated error handling'.\n"
    "For each changed file (file_notes): its responsibility, why it changed, and each "
    "meaningful logic change (logic_changes) with how it worked before, how it works now, why, "
    "and its consequences. Group related edits; never leave a significant change out. Add "
    "anchors copied exactly from changed lines so the viewer can find the code. Name related "
    "files and how they work together. Unchanged files you already read and that explain the "
    "change go in context_files. Folders that need explaining go in directory_notes.\n"
    "review_guide.items: only changes whose consequences deserve a closer look, with a "
    "descriptive title, why it matters, what to check and where; set high only when justified. "
    "Use behavior_changes for a before/after comparison that spans files; add nodes and "
    "interactions only when a diagram of calls between components helps."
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

    return server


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
