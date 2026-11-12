"""Local stdio MCP adapter exposing ``record_run`` to Claude Code.

Claude Code launches this process. It validates the report (the tool's input schema is the
``RunReport`` model, so Claude sees the exact shape), then forwards it to the localhost
ScribeRun API. stdout carries only MCP protocol traffic; all logging goes to stderr.
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
from pathlib import Path
from typing import Annotated
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import Field

from scriberun.schemas import ReportSubmission, RepositoryRef, RunReport

log = logging.getLogger("scriberun.adapter")

DEFAULT_API_URL = "http://127.0.0.1:8000"
REQUEST_TIMEOUT_SECONDS = 10.0
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}

INSTRUCTIONS = (
    "ScribeRun records a structured explanation of the coding task you just performed so the "
    "developer can review it locally. Call record_run once, after the task is finished, with "
    "the run id given in the ScribeRun instruction. Report only what you observed: use 'unknown' "
    "or an uncertainty note instead of inventing earlier behavior, alternatives, test results "
    "or line numbers."
)


def resolve_api_url(raw: str | None = None) -> str:
    """Return the API base URL, refusing anything that is not a loopback address.

    Reports contain prompts-derived and code-derived text; they must not leave the machine.
    """
    url = (raw or os.environ.get("SCRIBERUN_API_URL") or DEFAULT_API_URL).rstrip("/")
    parts = urlsplit(url)
    if parts.scheme not in {"http", "https"} or parts.hostname not in _LOOPBACK_HOSTS:
        raise ValueError(
            f"SCRIBERUN_API_URL must be an http(s) loopback URL (localhost/127.0.0.1), got {url!r}"
        )
    return url


def detect_repository(start: Path | None = None) -> RepositoryRef:
    """Identify the repository Claude is working in.

    Uses ``CLAUDE_PROJECT_DIR`` (set by Claude Code for MCP servers) and falls back to the
    process working directory, then asks git for the top level (read-only).
    """
    base = start or Path(os.environ.get("CLAUDE_PROJECT_DIR") or Path.cwd())
    base = base.resolve()
    root = base
    try:
        out = subprocess.run(  # noqa: S603 - fixed argv, no shell, no user-controlled input
            ["git", "-C", str(base), "rev-parse", "--show-toplevel"],  # noqa: S607
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if out.returncode == 0 and out.stdout.strip():
            root = Path(out.stdout.strip()).resolve()
    except (OSError, subprocess.SubprocessError):
        log.warning("git not available; using the working directory as repository identity")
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
