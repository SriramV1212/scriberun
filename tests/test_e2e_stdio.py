"""End to end without Claude: MCP client -> adapter subprocess (stdio) -> API -> PostgreSQL."""

from __future__ import annotations

import socket
import subprocess
import sys
import threading
import time
import uuid
from collections.abc import Iterator
from pathlib import Path

import httpx
import pytest
import uvicorn
from mcp import Client, StdioServerParameters

from conftest import make_report
from scriberun.api.app import create_app
from scriberun.api.config import Settings

pytestmark = pytest.mark.anyio


@pytest.fixture
def live_api(clean_db: str) -> Iterator[str]:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = uvicorn.Server(
        uvicorn.Config(
            create_app(Settings(database_url=clean_db)),
            host="127.0.0.1",
            port=port,
            log_level="warning",
        )
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 15
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.05)
    assert server.started, "uvicorn did not start"
    yield f"http://127.0.0.1:{port}"
    server.should_exit = True
    thread.join(timeout=10)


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
