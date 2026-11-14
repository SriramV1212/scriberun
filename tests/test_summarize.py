"""What the hook records about a tool call: safe summaries, redaction, outcomes."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from scriberun.monitor.summarize import (
    READ_ONLY_TOOLS,
    exit_code_from_error,
    is_test_command,
    redact_command,
    repo_relative,
    summarize_tool,
    was_interrupted,
)


@pytest.mark.parametrize(
    ("command", "secret"),
    [
        ("curl -H 'Authorization: Bearer abcdef1234567890xyz' https://x", "abcdef1234567890xyz"),
        ("API_TOKEN=s3cr3tvalue123 python run.py", "s3cr3tvalue123"),
        ("export GITHUB_PASSWORD='hunter2 hunter2'", "hunter2"),
        ("deploy --token abc123def456 --env prod", "abc123def456"),
        ("git clone https://user:pa55word@example.com/repo.git", "pa55word"),
        ("echo ghp_abcdefghijklmnopqrstuvwxyz0123456789", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"),
        ("aws s3 ls AKIAABCDEFGHIJKLMNOP", "AKIAABCDEFGHIJKLMNOP"),
        ("curl --password=topsecret1 host", "topsecret1"),
    ],
)  # fmt: skip
def test_secrets_are_masked_in_commands(command: str, secret: str) -> None:
    redacted = redact_command(command)
    assert secret not in redacted
    assert "[REDACTED]" in redacted


def test_only_the_first_line_of_a_command_is_kept(tmp_path: Path) -> None:
    command = "cat > settings.py <<'EOF'\nPASSWORD = 'hunter2'\nEOF"
    summary = summarize_tool(tmp_path, "Bash", {"command": command})
    assert summary.startswith("$ cat > settings.py")
    assert "hunter2" not in summary and summary.endswith("…")


def test_ordinary_commands_pass_through(tmp_path: Path) -> None:
    assert summarize_tool(tmp_path, "Bash", {"command": "uv run pytest -q"}) == "$ uv run pytest -q"


def test_file_tools_show_repo_relative_paths_and_never_content(tmp_path: Path) -> None:
    root = tmp_path.resolve()
    tool_input = {"file_path": str(root / "src" / "a.py"), "content": "SECRET_BODY = 1"}
    summary = summarize_tool(root, "Write", tool_input)
    assert summary == "Write src/a.py"
    assert "SECRET_BODY" not in summary


def test_paths_outside_the_repository_are_not_disclosed(tmp_path: Path) -> None:
    root = tmp_path / "repo"
    root.mkdir()
    summary = summarize_tool(root, "Read", {"file_path": "/etc/passwd"})
    assert summary == "Read (outside repository)"
    assert repo_relative(root, "../escape.txt") is None
    assert repo_relative(root, "a\x00b") is None and repo_relative(root, 5) is None


def test_unknown_and_mcp_tools_record_the_name_only(tmp_path: Path) -> None:
    secret_input = {"query": "internal-hostname.corp", "api_key": "abc"}
    assert summarize_tool(tmp_path, "mcp__db__query", secret_input) == "mcp__db__query"
    assert summarize_tool(tmp_path, "WebFetch", {"url": "https://x/?t=secret"}) == "WebFetch"


def test_summaries_are_bounded_and_nul_free(tmp_path: Path) -> None:
    summary = summarize_tool(tmp_path, "Bash", {"command": "echo " + "x" * 1000 + "\x00"})
    assert len(summary) <= 200 and "\x00" not in summary


@pytest.mark.parametrize(
    ("command", "expected"),
    [
        ("pytest -q", True),
        ("uv run pytest tests/", True),
        ("npm test", True),
        ("npm run test -- --watch=false", True),
        ("pnpm test", True),
        ("go test ./...", True),
        ("cargo test", True),
        ("make test", True),
        ("npx vitest run", True),
        ("ls -la", False),
        ("git status", False),
        ("cat pytest.ini", True),  # best-effort heuristic: a label, not a verdict
        ("echo hello", False),
    ],
)
def test_test_command_heuristic(command: str, expected: bool) -> None:
    assert is_test_command(command) is expected


def test_exit_code_is_parsed_from_failure_text() -> None:
    assert exit_code_from_error("Exit code 3") == 3
    assert exit_code_from_error("Exit code 127\nstderr...") == 127
    assert exit_code_from_error("some other failure") is None
    assert exit_code_from_error(None) is None


def test_interrupted_flag_from_object_or_json_string() -> None:
    assert was_interrupted({"stdout": "", "interrupted": True})
    assert was_interrupted(json.dumps({"interrupted": True}))
    assert not was_interrupted({"interrupted": False})
    assert not was_interrupted("not json") and not was_interrupted(None)


def test_read_only_tools_skip_rescans_but_mutating_ones_do_not() -> None:
    assert {"Read", "Grep", "Glob"} <= READ_ONLY_TOOLS
    assert not ({"Bash", "Edit", "Write", "MultiEdit", "NotebookEdit"} & READ_ONLY_TOOLS)
