"""End to end without Claude: MCP client -> adapter subprocess (stdio) -> API -> PostgreSQL."""

from __future__ import annotations

import subprocess
import sys
import uuid
from pathlib import Path

import httpx
import pytest
from mcp import Client, StdioServerParameters

from conftest import make_report

pytestmark = pytest.mark.anyio


async def test_record_run_over_real_stdio_persists_report(live_api: str, tmp_path: Path) -> None:
    repo = tmp_path / "disposable-repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-q", str(repo)], check=True)

    params = StdioServerParameters(
        command=sys.executable,
        args=["-m", "scriberun.adapter"],
        env={"SCRIBERUN_API_URL": live_api, "CLAUDE_PROJECT_DIR": str(repo)},
        cwd=str(repo),
    )
    run_id = str(uuid.uuid4())
    async with Client(params) as client:
        result = await client.call_tool(
            "record_run", {"run_id": run_id, "report": make_report(run_id)}
        )
    assert not result.is_error, result

    runs = httpx.get(f"{live_api}/api/runs").json()
    assert [r["run_id"] for r in runs] == [run_id]
    assert runs[0]["repository"]["name"] == "disposable-repo"
    assert runs[0]["repository"]["path"] == str(repo.resolve())
    detail = httpx.get(f"{live_api}/api/runs/{run_id}").json()
    assert detail["report"]["summary"].startswith("Added input validation")
