"""The script that checks whether Claude Code gave a session all of ScribeRun's guidance."""

from __future__ import annotations

import asyncio
import json
import subprocess
import sys
from pathlib import Path

from mcp import Client

from scriberun.adapter import INSTRUCTIONS, build_server
from scriberun.schemas import RepositoryRef

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "check_instruction_delivery.py"


def record_run_schema() -> dict:
    async def fetch() -> dict:
        server = build_server("http://127.0.0.1:8000", RepositoryRef(path="/x", name="x"))
        async with Client(server) as client:
            tools = (await client.list_tools()).tools
        return next(t.input_schema for t in tools if t.name == "record_run")

    return asyncio.run(fetch())


def transcript(tmp_path: Path, instructions: str, schema: dict) -> Path:
    rows = [
        {
            "type": "attachment",
            "attachment": {
                "type": "mcp_instructions_delta",
                "addedBlocks": [f"## scriberun\n{instructions}"],
            },
        },
        {
            "type": "api-request-shape",
            "tools": [{"name": "mcp__scriberun__record_run", "input_schema": schema}],
        },
    ]
    path = tmp_path / "session.jsonl"
    path.write_text("\n".join(json.dumps(row) for row in rows))
    return path


def run_check(path: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(SCRIPT), str(path)], capture_output=True, text=True)


def test_complete_delivery_passes(tmp_path: Path) -> None:
    result = run_check(transcript(tmp_path, INSTRUCTIONS, record_run_schema()))
    assert result.returncode == 0, result.stdout
    assert "complete and current" in result.stdout


def test_cut_instructions_and_missing_descriptions_are_reported(tmp_path: Path) -> None:
    cut = INSTRUCTIONS[:2000] + "… [truncated]"
    result = run_check(transcript(tmp_path, cut, {"properties": {}}))
    assert result.returncode == 1
    assert "CUT OFF" in result.stdout and "missing:" in result.stdout
