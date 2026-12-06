"""Plain-text answers for the ``get_run_changes`` MCP tool.

The tool lets Claude read the changes ScribeRun observed for a run instead of relying on its own
conversation context. Answers are compact plain text rather than JSON, because every character is
paid for in Claude's context: the file list carries metadata only, and a diff is returned for one
file at a time, split into parts of at most ``MAX_PART_BYTES`` so no single answer is large.

Pure functions over the API's JSON, so they can be tested without a server.
"""

from __future__ import annotations

from typing import Any

MAX_PART_BYTES = 40_000

_CHANGE_LETTER = {"added": "A", "modified": "M", "deleted": "D"}

# Why a file has no diff. Keys are the stored content kinds (see monitor_schemas.FileContent).
_NO_DIFF_REASON = {
    "binary": "binary file, no diff",
    "oversize": "larger than 1 MiB, no diff",
    "sensitive": "likely holds secrets, never captured",
    "budget": "capture size limit reached, no diff",
}
_TRUNCATED_NOTE = "diff cut at 200 KB when captured"


def file_note(file: dict[str, Any]) -> str | None:
    """Why a file's diff is missing or incomplete, or None when it is complete."""
    if file.get("content") in _NO_DIFF_REASON:
        return _NO_DIFF_REASON[file["content"]]
    if not file.get("has_diff", file.get("diff") is not None):
        return "no diff stored"
    if file.get("diff_truncated"):
        return _TRUNCATED_NOTE
    return None


def format_file_list(run: dict[str, Any], listing: dict[str, Any]) -> str:
    """The run's observed changed files, one line each, without any diff."""
    run_id = run["run_id"]
    state = run.get("state", "unknown")
    if state == "unobserved":
        return (
            f"Run {run_id} was not observed by ScribeRun's hooks (only a report was received), "
            "so no file changes were captured."
        )
    files: list[dict[str, Any]] = listing.get("files") or []
    taken = listing.get("taken_at")
    lines = [f"Observed changes for run {run_id} (state: {state})."]
    if taken is None:
        lines.append("No changes captured yet.")
        return "\n".join(lines)
    if state == "running":
        lines.append(
            f"Captured at {taken}, after the last file-changing tool call; edits made outside "
            "Claude Code since then are not included yet."
        )
    else:
        lines.append(f"Final capture at {taken}.")
    lines.append(
        "Measured from when the prompt was submitted. Includes every edit made during the run, "
        "not only yours."
    )
    if not files:
        lines.append("No files differ from the starting state.")
        return "\n".join(lines)

    total = listing.get("total_changed", len(files))
    if listing.get("truncated"):
        lines.append(f"Only the first {len(files)} of {total} changed files were captured.")
    lines.append(f"{len(files)} files (A added, M modified, D deleted):")
    for file in files:
        letter = _CHANGE_LETTER.get(file.get("change_type", ""), "?")
        line = f"{letter} {file['path']} +{file.get('additions', 0)} -{file.get('deletions', 0)}"
        note = file_note(file)
        lines.append(f"{line} [{note}]" if note else line)
    lines.append("For a file's diff, call get_run_changes again with its path.")
    return "\n".join(lines)


def split_diff(diff: str, limit: int = MAX_PART_BYTES) -> list[str]:
    """Split a diff into parts of at most ``limit`` UTF-8 bytes, at line boundaries.

    A part that starts inside a hunk begins with a marker naming that hunk's header, so the line
    numbers stay readable. A single line longer than the limit is cut at a character boundary.
    """
    if not diff:
        return [""]
    parts: list[str] = []
    current: list[str] = []
    size = 0
    hunk: str | None = None

    def flush() -> None:
        nonlocal current, size
        if current:
            parts.append("".join(current))
        current, size = [], 0

    for line in diff.splitlines(keepends=True):
        if line.startswith("@@"):
            hunk = line.rstrip("\n")
        for piece in _cut(line, limit):
            length = len(piece.encode("utf-8"))
            if size + length > limit:
                flush()
                if hunk is not None and not piece.startswith("@@"):
                    marker = f"(continuing {hunk})\n"
                    if len(marker.encode("utf-8")) + length <= limit:
                        current.append(marker)
                        size = len(marker.encode("utf-8"))
            current.append(piece)
            size += length
    flush()
    return parts


def _cut(line: str, limit: int) -> list[str]:
    """``line`` in pieces of at most ``limit`` UTF-8 bytes, never splitting a character."""
    encoded = line.encode("utf-8")
    if len(encoded) <= limit:
        return [line]
    pieces: list[str] = []
    start = 0
    while start < len(encoded):
        end = min(start + limit, len(encoded))
        while end < len(encoded) and (encoded[end] & 0xC0) == 0x80:  # continuation byte
            end -= 1
        pieces.append(encoded[start:end].decode("utf-8"))
        start = end
    return pieces


def format_file_diff(file: dict[str, Any], part: int) -> tuple[str, int]:
    """One part of a file's captured diff, with a header. Returns the text and the part count.

    Raises ValueError when ``part`` is beyond the last part.
    """
    path = file["path"]
    change = file.get("change_type", "changed")
    counts = f"+{file.get('additions', 0)} -{file.get('deletions', 0)}"
    diff = file.get("diff")
    note = file_note(file)
    if diff is None:
        reason = note or "no diff stored"
        return f"{path}: {change}, {counts}. No diff is available: {reason}.", 0

    parts = split_diff(diff)
    if part > len(parts):
        raise ValueError(
            f"the diff of '{path}' has {len(parts)} part(s); part {part} does not exist"
        )
    header = f"{path}: {change}, {counts}. Captured {file.get('updated_at', 'at an unknown time')}."
    if len(parts) > 1:
        header += f" Part {part} of {len(parts)}."
    if note:
        header += f" Note: {note}; the end of this file's changes is missing."
    text = f"{header}\n{parts[part - 1]}"
    if part < len(parts):
        text += f"\n[More: call get_run_changes with this path and part={part + 1}.]"
    return text, len(parts)
