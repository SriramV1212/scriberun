"""End to end without Claude: real hook processes + real git repo -> live API -> PostgreSQL.

Claude Code is replaced by a script that sends it the same hook payloads (shapes captured from a
real session) while genuinely editing files in a disposable git repository. The MCP adapter is the
real stdio process. Nothing here calls a model, so these tests are free to run.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import httpx
import pytest
from mcp import Client, StdioServerParameters

from conftest import fill_repo_path, git, make_repo, make_report, real_payloads, write_file

pytestmark = pytest.mark.anyio

SESSION = "33333333-3333-4333-8333-333333333333"


class FakeClaude:
    """Fires hook events at the real ``python -m scriberun.hook`` process."""

    def __init__(self, repo: Path, api_url: str, home: Path) -> None:
        self.repo = repo
        self.env = {
            **os.environ,
            "SCRIBERUN_API_URL": api_url,
            "SCRIBERUN_HOME": str(home),
            "CLAUDE_PROJECT_DIR": str(repo),
        }

    def fire(self, payload: dict[str, Any]) -> str:
        payload = fill_repo_path(payload, self.repo) | {"session_id": SESSION}
        result = subprocess.run(  # noqa: S603
            [sys.executable, "-m", "scriberun.hook"],
            input=json.dumps(payload),
            capture_output=True,
            text=True,
            env=self.env,
            timeout=60,
            check=False,
        )
        assert result.returncode == 0 and result.stderr == "", result.stderr
        return result.stdout

    def payload(self, event: str, tool: str | None = None, nth: int = 0) -> dict[str, Any]:
        matches = [
            p
            for p in real_payloads()
            if p["hook_event_name"] == event and (tool is None or p.get("tool_name") == tool)
        ]
        return matches[nth]

    def prompt(self, prompt_id: str, text: str) -> str:
        out = self.fire(self.payload("UserPromptSubmit") | {"prompt_id": prompt_id, "prompt": text})
        context = json.loads(out)["hookSpecificOutput"]["additionalContext"]
        return context.split("Run id: ")[1].split(".")[0]

    def tool(self, name: str, nth: int = 0, **overrides: Any) -> None:
        self.fire(self.payload("PostToolUse", name, nth) | overrides)

    def stop(self) -> None:
        self.fire(self.payload("Stop"))


@pytest.fixture
def claude(live_api: str, tmp_path: Path) -> FakeClaude:
    # A developer's tree that is already dirty before any prompt is submitted.
    repo = make_repo(
        tmp_path / "project",
        {"greeter.py": 'def greet(n):\n    return "Hello, " + n\n', "README.md": "# project\n"},
    )
    write_file(repo, "README.md", "# project\n\nHand-written note, uncommitted.\n")
    write_file(repo, "scratch.txt", "personal scratch file\n")
    return FakeClaude(repo, live_api, tmp_path / "home")


def get(api: str, path: str) -> Any:
    response = httpx.get(f"{api}{path}")
    response.raise_for_status()
    return response.json()


async def test_monitored_coding_run_with_a_mcp_report(claude: FakeClaude, live_api: str) -> None:
    run_id = claude.prompt("prompt-1", "Reject empty names in greet()")

    # Hooks created the run, but nothing has changed yet, so it is not (yet) a coding run.
    assert get(live_api, "/api/runs") == []
    detail = get(live_api, f"/api/runs/{run_id}")
    assert detail["state"] == "running" and detail["prompt"] == "Reject empty names in greet()"
    assert detail["baseline"]["tracked_files"] == 3

    # Claude edits a file; the dashboard sees it before the task finishes.
    write_file(
        claude.repo,
        "greeter.py",
        'def greet(n):\n    if not n:\n        raise ValueError("empty")\n    return "Hello, " + n\n',
    )
    write_file(claude.repo, "tests/test_greeter.py", "def test_x():\n    assert True\n")
    claude.tool("Write", 0)
    claude.tool("Read")
    claude.tool("Bash", 0)

    (live,) = get(live_api, "/api/runs")
    assert live["run_id"] == run_id and live["state"] == "running" and live["files_changed"] == 2
    files = {f["path"]: f for f in get(live_api, f"/api/runs/{run_id}/files")["files"]}
    assert files["greeter.py"]["change_type"] == "modified"
    assert files["tests/test_greeter.py"]["change_type"] == "added"
    assert "README.md" not in files and "scratch.txt" not in files, "pre-existing edits excluded"

    diff = get(live_api, f"/api/runs/{run_id}/files/diff?path=greeter.py")["diff"]
    assert '+        raise ValueError("empty")' in diff and "Hand-written" not in diff
    events = get(live_api, f"/api/runs/{run_id}/events")
    assert [e["tool_name"] for e in events["events"]] == ["Write", "Read", "Bash"]

    # The real MCP adapter reports on the same run: one run, report attached, state unchanged.
    params = StdioServerParameters(
        command=sys.executable,
        args=["-m", "scriberun.adapter"],
        env={"SCRIBERUN_API_URL": live_api, "CLAUDE_PROJECT_DIR": str(claude.repo)},
        cwd=str(claude.repo),
    )
    async with Client(params) as client:
        result = await client.call_tool(
            "record_run", {"run_id": run_id, "report": make_report(run_id)}
        )
    assert not result.is_error, result
    assert [r["run_id"] for r in get(live_api, "/api/runs")] == [run_id]

    claude.stop()
    final = get(live_api, f"/api/runs/{run_id}")
    assert final["state"] == "stopped" and final["report_status"] == "received"
    assert final["files_changed"] == 2 and final["report"]["run_id"] == run_id
    home = Path(claude.env["SCRIBERUN_HOME"])
    assert list((home / "runs").glob("*")) == [], "baseline copies are removed when the run ends"


def adapter_params(repo: Path, api_url: str) -> StdioServerParameters:
    return StdioServerParameters(
        command=sys.executable,
        args=["-m", "scriberun.adapter"],
        env={"SCRIBERUN_API_URL": api_url, "CLAUDE_PROJECT_DIR": str(repo)},
        cwd=str(repo),
    )


async def changes(client: Client, **arguments: Any) -> tuple[bool, str]:
    result = await client.call_tool("get_run_changes", arguments)
    return bool(result.is_error), "".join(getattr(c, "text", "") for c in result.content)


async def test_claude_can_read_the_observed_changes_before_reporting(
    claude: FakeClaude, live_api: str, tmp_path: Path
) -> None:
    run_id = claude.prompt("prompt-gc", "Reject empty names in greet()")
    write_file(
        claude.repo,
        "greeter.py",
        'def greet(n):\n    if not n:\n        raise ValueError("empty")\n    return "Hello, " + n\n',
    )
    write_file(claude.repo, "logo.png", b"\x89PNG\r\n\x1a\n\x00\x00binary")
    claude.tool("Write", 0)

    async with Client(adapter_params(claude.repo, live_api)) as client:
        # While the run is still active (record_run comes before Stop), the list is current as of
        # the last file-changing tool call, and carries no diff text.
        is_error, listing = await changes(client, run_id=run_id)
        assert not is_error, listing
        assert "state: running" in listing
        assert "M greeter.py +2 -0" in listing
        assert "A logo.png" in listing and "[binary file, no diff]" in listing
        assert "README.md" not in listing and "scratch.txt" not in listing, "pre-existing edits"
        assert "ValueError" not in listing

        is_error, diff = await changes(client, run_id=run_id, path="greeter.py")
        assert not is_error, diff
        assert '+        raise ValueError("empty")' in diff and "Hand-written" not in diff

        is_error, text = await changes(client, run_id=run_id, path="README.md")
        assert is_error and "not among the observed changed files" in text

        # The lookup is a read-only tool: the hook records it without rescanning the repository,
        # so a file written outside any tool shows up only at the next capture (here: Stop).
        write_file(claude.repo, "late.py", "x = 1\n")
        claude.tool("Read", tool_name="mcp__scriberun__get_run_changes", tool_input={})
        files = [f["path"] for f in get(live_api, f"/api/runs/{run_id}/files")["files"]]
        assert "late.py" not in files
        result = await client.call_tool(
            "record_run", {"run_id": run_id, "report": make_report(run_id)}
        )
        assert not result.is_error, result

    claude.stop()
    # After the run ends, the same run can still be read, now as a final capture.
    async with Client(adapter_params(claude.repo, live_api)) as client:
        is_error, listing = await changes(client, run_id=run_id)
    assert not is_error and "state: stopped" in listing and "Final capture" in listing
    assert "A late.py +1 -0" in listing

    # Another repository cannot read this run, even with its id.
    other = make_repo(tmp_path / "other-project")
    async with Client(adapter_params(other, live_api)) as client:
        is_error, text = await changes(client, run_id=run_id)
    assert is_error and "another repository" in text


async def test_read_only_prompts_leave_no_trace(claude: FakeClaude, live_api: str) -> None:
    run_id = claude.prompt("prompt-ro", "Explain how greet() works")
    claude.tool("Read")
    claude.stop()
    assert get(live_api, "/api/runs") == []
    assert httpx.get(f"{live_api}/api/runs/{run_id}").status_code == 404


async def test_runs_without_a_report_stay_accessible_with_observed_evidence(
    claude: FakeClaude, live_api: str
) -> None:
    run_id = claude.prompt("prompt-2", "Add a util module")
    write_file(claude.repo, "util.py", "def add(a, b):\n    return a + b\n")
    claude.tool("Write", 0)
    claude.stop()  # no record_run call was ever made

    (run,) = get(live_api, "/api/runs")
    assert run["run_id"] == run_id and run["report_status"] == "missing"
    assert run["state"] == "stopped" and run["files_changed"] == 1
    detail = get(live_api, f"/api/runs/{run_id}")
    assert detail["report"] is None
    assert get(live_api, f"/api/runs/{run_id}/files")["files"][0]["path"] == "util.py"


async def test_deleted_files_and_interrupted_runs(claude: FakeClaude, live_api: str) -> None:
    run_id = claude.prompt("prompt-3", "Remove the scratch file and the greeter")
    (claude.repo / "greeter.py").unlink()
    claude.tool("Bash", 0)
    # The user pressed Esc: Stop never fires. The next prompt closes the run as interrupted.
    claude.prompt("prompt-4", "never mind")
    interrupted = get(live_api, f"/api/runs/{run_id}")
    assert interrupted["state"] == "interrupted" and interrupted["files_changed"] == 1
    (file,) = get(live_api, f"/api/runs/{run_id}/files")["files"]
    assert (file["path"], file["change_type"]) == ("greeter.py", "deleted")


async def test_two_consecutive_runs_get_independent_diffs(
    claude: FakeClaude, live_api: str
) -> None:
    first = claude.prompt("prompt-5", "first change")
    write_file(claude.repo, "a.py", "a = 1\n")
    claude.tool("Write", 0)
    claude.stop()
    second = claude.prompt("prompt-6", "second change")
    write_file(claude.repo, "b.py", "b = 2\n")
    claude.tool("Write", 0)
    claude.stop()

    paths = lambda rid: [f["path"] for f in get(live_api, f"/api/runs/{rid}/files")["files"]]  # noqa: E731
    assert paths(first) == ["a.py"] and paths(second) == ["b.py"]
    assert git(claude.repo, "status", "--porcelain").count("\n") >= 2  # repo itself untouched by us


async def test_hooks_fail_open_when_the_api_is_down_and_recover(
    claude: FakeClaude, live_api: str
) -> None:
    """With the API unreachable nothing breaks; the next event after recovery restores the run."""
    good_url = claude.env["SCRIBERUN_API_URL"]
    claude.env["SCRIBERUN_API_URL"] = "http://127.0.0.1:1"
    run_id = claude.prompt("prompt-7", "work during an outage")
    write_file(claude.repo, "outage.py", "x = 1\n")
    claude.tool("Write", 0)  # delivered nowhere

    claude.env["SCRIBERUN_API_URL"] = good_url
    claude.tool("Bash", 0)  # re-creates the run and sends the complete snapshot
    claude.stop()
    detail = get(live_api, f"/api/runs/{run_id}")
    assert detail["state"] == "stopped" and detail["prompt"] == "work during an outage"
    assert [f["path"] for f in get(live_api, f"/api/runs/{run_id}/files")["files"]] == ["outage.py"]
