"""Opt-in end to end with a *real* Claude Code session (costs a few cents of API usage).

Run with:  SCRIBERUN_E2E_CLAUDE=1 SCRIBERUN_REQUIRE_DB=1 uv run pytest tests/test_e2e_claude.py -s

It installs the hooks into a disposable git repository with ``scriberun init``, registers the real
MCP adapter, and lets ``claude -p`` perform a small coding task in a repository that already has
an uncommitted change. Skipped unless explicitly enabled and the ``claude`` CLI is available.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import httpx
import pytest

from conftest import make_repo, write_file
from scriberun import cli

pytestmark = pytest.mark.skipif(
    os.environ.get("SCRIBERUN_E2E_CLAUDE") != "1" or shutil.which("claude") is None,
    reason="set SCRIBERUN_E2E_CLAUDE=1 (and install the claude CLI) to run the real-Claude test",
)


def run_claude(
    repo: Path, prompt: str, api_url: str, home: Path, mcp_config: Path
) -> dict[str, Any]:
    env = {**os.environ, "SCRIBERUN_HOME": str(home), "SCRIBERUN_API_URL": api_url}
    result = subprocess.run(  # noqa: S603
        [
            "claude", "-p", prompt,
            "--permission-mode", "acceptEdits",
            "--allowedTools", "mcp__scriberun__record_run",
            "--strict-mcp-config", "--mcp-config", str(mcp_config),
            "--max-turns", "15",
            "--output-format", "json",
        ],
        cwd=repo,
        env=env,
        capture_output=True,
        text=True,
        stdin=subprocess.DEVNULL,
        timeout=300,
        check=False,
    )  # fmt: skip
    assert result.returncode == 0, result.stderr or result.stdout
    data: dict[str, Any] = json.loads(result.stdout[result.stdout.index("{") :])
    print(f"claude run: turns={data.get('num_turns')} cost=${data.get('total_cost_usd')}")
    return data


def test_real_claude_session_is_monitored_and_reports_on_the_same_run(
    live_api: str, tmp_path: Path
) -> None:
    repo = make_repo(
        tmp_path / "project",
        {"greeter.py": 'def greet(name):\n    return "Hello, " + name\n', "README.md": "# demo\n"},
    )
    write_file(repo, "README.md", "# demo\n\nUncommitted note written by a human.\n")  # dirty tree

    assert (
        cli.main(["init", "--repo", str(repo), "--api-url", live_api, "--python", sys.executable])
        == 0
    )
    mcp_config = tmp_path / "mcp.json"
    mcp_config.write_text(
        json.dumps(
            {
                "mcpServers": {
                    "scriberun": {
                        "command": sys.executable,
                        "args": ["-m", "scriberun.adapter"],
                        "env": {"SCRIBERUN_API_URL": live_api},
                    }
                }
            }
        )
    )
    home = tmp_path / "home"

    run_claude(
        repo,
        "Edit greeter.py so greet(name) raises ValueError when name is empty or whitespace. "
        "Change no other file. When you have finished, follow the ScribeRun instruction you were "
        "given and record the run with the record_run tool.",
        live_api,
        home,
        mcp_config,
    )

    runs = httpx.get(f"{live_api}/api/runs").json()
    assert len(runs) == 1, runs
    run = runs[0]
    assert run["state"] == "stopped" and run["code_changed"] is True
    assert run["report_status"] == "received", "Claude should have reported on the observed run"
    detail = httpx.get(f"{live_api}/api/runs/{run['run_id']}").json()
    assert detail["prompt"].startswith("Edit greeter.py")
    assert detail["report"]["run_id"] == run["run_id"]

    files = httpx.get(f"{live_api}/api/runs/{run['run_id']}/files").json()["files"]
    assert [(f["path"], f["change_type"]) for f in files] == [("greeter.py", "modified")]
    diff = httpx.get(
        f"{live_api}/api/runs/{run['run_id']}/files/diff", params={"path": "greeter.py"}
    ).json()["diff"]
    assert "ValueError" in diff and "Uncommitted note" not in diff

    events = httpx.get(f"{live_api}/api/runs/{run['run_id']}/events").json()["events"]
    assert {e["tool_name"] for e in events} & {"Edit", "Write", "MultiEdit"}, events

    # A read-only prompt in the same repository does not become a coding run.
    run_claude(
        repo,
        "Without changing anything, explain in one sentence what greeter.py does.",
        live_api,
        home,
        mcp_config,
    )
    assert [r["run_id"] for r in httpx.get(f"{live_api}/api/runs").json()] == [run["run_id"]]

    assert cli.main(["uninit", "--repo", str(repo)]) == 0
    assert not (repo / ".claude" / "settings.local.json").exists()
