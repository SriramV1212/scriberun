"""Turn raw hook tool payloads into short, safe activity summaries.

Claude Code's hook payloads carry full file contents (Read/Write/Edit responses) and command
output. ScribeRun records none of that: only a whitelisted summary per tool (repo-relative path,
the first line of a command with obvious secrets masked) and the outcome. Redaction is best-effort
and cannot recognise every secret, which the README states.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

SUMMARY_MAX = 200

# Tools that cannot modify the working tree: no rescan after them.
READ_ONLY_TOOLS = frozenset(
    {
        "Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch", "TodoWrite", "TaskCreate",
        "TaskUpdate", "TaskList", "TaskGet", "ToolSearch", "AskUserQuestion", "Skill",
        "mcp__scriberun__record_run", "mcp__scriberun__get_run_changes",
    }
)  # fmt: skip
_PATH_TOOLS = frozenset({"Read", "Edit", "Write", "MultiEdit", "NotebookEdit"})

_REDACTIONS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(
            r"(?i)\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API[_-]?KEY|ACCESS[_-]?KEY|"
            r"PRIVATE[_-]?KEY|CREDENTIAL)[A-Z0-9_]*)=(\"[^\"]*\"|'[^']*'|\S+)"
        ),
        r"\1=[REDACTED]",
    ),
    (
        re.compile(
            r"(?i)(--?(?:token|password|passwd|secret|api-?key|auth(?:-?token)?)(?:=|\s+))"
            r"(\"[^\"]*\"|'[^']*'|\S+)"
        ),
        r"\1[REDACTED]",
    ),
    (re.compile(r"(?i)(authorization:\s*(?:bearer|basic|token)\s+)\S+"), r"\1[REDACTED]"),
    (re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{12,}"), "Bearer [REDACTED]"),
    (re.compile(r"(://)[^/\s:@]+:[^/\s@]+@"), r"\1[REDACTED]@"),
    (
        re.compile(
            r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|"
            r"AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})"
        ),
        "[REDACTED]",
    ),
)

_TEST_COMMAND = re.compile(
    r"\b(pytest|py\.test|unittest|tox|nox|vitest|jest|mocha|playwright\s+test|cypress\s+run|"
    r"go\s+test|cargo\s+(?:nextest|test)|dotnet\s+test|rspec|phpunit|ctest|"
    r"(?:npm|yarn|pnpm|bun)\s+(?:run\s+)?(?:test|t)|make\s+(?:test|check)|"
    r"(?:gradle|gradlew|\./gradlew|mvn)\s+(?:\S+\s+)*test)\b"
)
_EXIT_CODE = re.compile(r"^Exit code (\d+)")


def redact_command(command: str) -> str:
    """First line of a command with common secret shapes masked.

    Only the first line is kept: later lines are usually heredoc bodies (file contents).
    """
    first = command.strip().split("\n", 1)[0]
    for pattern, replacement in _REDACTIONS:
        first = pattern.sub(replacement, first)
    return _clip(first + (" …" if "\n" in command.strip() else ""))


def is_test_command(command: str) -> bool:
    return bool(_TEST_COMMAND.search(command.split("\n", 1)[0]))


def _clip(text: str, limit: int = SUMMARY_MAX) -> str:
    text = text.replace("\0", "")
    return text if len(text) <= limit else text[: limit - 1] + "…"


def repo_relative(root: Path, file_path: object) -> str | None:
    """Return ``file_path`` relative to ``root`` (forward slashes), or None if it is outside."""
    if not isinstance(file_path, str) or not file_path or "\0" in file_path:
        return None
    candidate = Path(file_path)
    if not candidate.is_absolute():
        candidate = root / candidate
    try:
        # resolve() so /var vs /private/var style aliases still compare equal.
        return candidate.resolve().relative_to(root.resolve()).as_posix()
    except (ValueError, OSError):
        return None


def summarize_tool(root: Path, tool_name: str, tool_input: object) -> str:
    data: dict[str, Any] = tool_input if isinstance(tool_input, dict) else {}
    if tool_name in _PATH_TOOLS:
        raw = data.get("file_path") or data.get("notebook_path")
        rel = repo_relative(root, raw)
        return _clip(f"{tool_name} {rel if rel else '(outside repository)'}")
    if tool_name == "Bash":
        command = data.get("command")
        return _clip(f"$ {redact_command(command)}") if isinstance(command, str) else "Bash"
    if tool_name in {"Grep", "Glob"}:
        pattern = data.get("pattern")
        if isinstance(pattern, str):
            return _clip(f"{tool_name} {redact_command(pattern)}")
        return tool_name
    # Everything else (MCP tools, web tools, subagents, ...): the name only, never the input.
    return _clip(tool_name)


def bash_command(tool_input: object) -> str | None:
    if isinstance(tool_input, dict) and isinstance(tool_input.get("command"), str):
        return tool_input["command"]
    return None


def exit_code_from_error(error: object) -> int | None:
    """Claude Code reports failed commands as ``Exit code N`` in PostToolUseFailure.error."""
    if isinstance(error, str):
        match = _EXIT_CODE.match(error)
        if match:
            return int(match.group(1))
    return None


def was_interrupted(tool_response: object) -> bool:
    """Bash responses arrive either as an object or as a JSON-encoded string."""
    value = tool_response
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return False
    return isinstance(value, dict) and value.get("interrupted") is True
