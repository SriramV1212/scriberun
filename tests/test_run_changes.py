"""Plain-text answers of the get_run_changes tool: file lists and diffs split into parts."""

from __future__ import annotations

import re
from typing import Any

import pytest

from scriberun.run_changes import (
    MAX_PART_BYTES,
    file_note,
    format_file_diff,
    format_file_list,
    split_diff,
)

RUN = {"run_id": "r-1", "state": "stopped"}


def listing(*files: dict[str, Any], **head: Any) -> dict[str, Any]:
    return {
        "files": list(files),
        "total_changed": len(files),
        "truncated": False,
        "taken_at": "2026-12-04T10:00:00+00:00",
        **head,
    }


def entry(path: str, **fields: Any) -> dict[str, Any]:
    return {
        "path": path,
        "change_type": "modified",
        "content": "text",
        "additions": 3,
        "deletions": 1,
        "diff_truncated": False,
        "has_diff": True,
        **fields,
    }


def big_diff(hunks: int, lines_per_hunk: int, width: int = 60) -> str:
    out = ["--- a/big.py\n", "+++ b/big.py\n"]
    for h in range(hunks):
        out.append(f"@@ -{h * 100 + 1},{lines_per_hunk} +{h * 100 + 1},{lines_per_hunk} @@\n")
        out.extend(f"+line {h}-{i} {'x' * width}\n" for i in range(lines_per_hunk))
    return "".join(out)


def unmark(parts: list[str]) -> str:
    """Rejoin parts, dropping the continuation markers split_diff adds."""
    return "".join(re.sub(r"\A\(continuing @@[^\n]*@@\)\n", "", p) for p in parts)


# -- file list ------------------------------------------------------------------------------------


def test_list_has_one_line_per_file_and_no_diff_text() -> None:
    text = format_file_list(
        RUN,
        listing(
            entry("app/api.py", diff="SECRET DIFF"),
            entry("app/new.py", change_type="added", additions=40, deletions=0),
            entry("old.py", change_type="deleted", additions=0, deletions=12),
        ),
    )
    assert "M app/api.py +3 -1" in text
    assert "A app/new.py +40 -0" in text
    assert "D old.py +0 -12" in text
    assert "SECRET DIFF" not in text
    assert "Final capture at 2026-12-04T10:00:00+00:00" in text
    assert "not only yours" in text


@pytest.mark.parametrize(
    ("fields", "note"),
    [
        ({"content": "binary", "has_diff": False}, "binary file, no diff"),
        ({"content": "oversize", "has_diff": False}, "larger than 1 MiB, no diff"),
        ({"content": "sensitive", "has_diff": False}, "likely holds secrets, never captured"),
        ({"content": "budget", "has_diff": False}, "capture size limit reached, no diff"),
        ({"diff_truncated": True}, "diff cut at 200 KB when captured"),
        ({"has_diff": False}, "no diff stored"),
    ],
)
def test_each_capture_limitation_is_named(fields: dict[str, Any], note: str) -> None:
    assert file_note(entry("f", **fields)) == note
    assert f"M f +3 -1 [{note}]" in format_file_list(RUN, listing(entry("f", **fields)))


def test_a_complete_diff_has_no_note() -> None:
    assert file_note(entry("f")) is None


def test_a_running_run_says_when_it_was_captured_and_what_may_be_missing() -> None:
    text = format_file_list({**RUN, "state": "running"}, listing(entry("a.py")))
    assert "Captured at 2026-12-04T10:00:00+00:00" in text
    assert "edits made outside Claude Code since then are not included yet" in text


def test_truncated_file_lists_say_how_many_were_left_out() -> None:
    text = format_file_list(RUN, listing(entry("a.py"), total_changed=900, truncated=True))
    assert "Only the first 1 of 900 changed files were captured." in text


def test_nothing_captured_yet_and_nothing_changed_are_distinguished() -> None:
    assert "No changes captured yet." in format_file_list(RUN, listing(taken_at=None))
    assert "No files differ from the starting state." in format_file_list(RUN, listing())


def test_a_report_only_run_was_never_observed() -> None:
    text = format_file_list({**RUN, "state": "unobserved"}, listing())
    assert "not observed by ScribeRun's hooks" in text


# -- splitting ------------------------------------------------------------------------------------


def test_a_small_diff_is_one_part() -> None:
    diff = big_diff(1, 5)
    assert split_diff(diff) == [diff]


def test_parts_stay_under_the_limit_and_lose_nothing() -> None:
    diff = big_diff(hunks=8, lines_per_hunk=300)
    assert len(diff.encode()) > 3 * MAX_PART_BYTES
    parts = split_diff(diff)
    assert len(parts) >= 4
    assert all(len(p.encode()) <= MAX_PART_BYTES for p in parts)
    assert unmark(parts) == diff
    assert all(p.endswith("\n") for p in parts), "parts break at line boundaries"


def test_a_part_that_starts_inside_a_hunk_names_the_hunk() -> None:
    parts = split_diff(big_diff(hunks=1, lines_per_hunk=2000))
    assert parts[0].startswith("--- a/big.py")
    for part in parts[1:]:
        assert part.startswith("(continuing @@ -1,2000 +1,2000 @@)\n")


def test_a_line_longer_than_the_limit_is_cut_without_breaking_characters() -> None:
    line = "+" + "é" * 30 + "\n"  # two bytes per é
    parts = split_diff(line, limit=11)
    assert all(len(p.encode()) <= 11 for p in parts)
    assert "".join(parts) == line
    for part in parts:
        part.encode("utf-8").decode("utf-8")  # every part is valid UTF-8 on its own


def test_an_empty_diff_is_one_empty_part() -> None:
    assert split_diff("") == [""]


# -- one file's diff ------------------------------------------------------------------------------


def test_a_diff_comes_with_a_header() -> None:
    diff = "--- a/a.py\n+++ b/a.py\n@@ -1 +1 @@\n-x\n+y\n"
    text, parts = format_file_diff(
        {**entry("a.py"), "diff": diff, "updated_at": "2026-12-04T10:00:00+00:00"}, 1
    )
    assert parts == 1
    assert text.startswith("a.py: modified, +3 -1. Captured 2026-12-04T10:00:00+00:00.\n")
    assert text.endswith(diff)
    assert "Part" not in text and "More:" not in text


def test_a_large_diff_points_to_the_next_part() -> None:
    file = {**entry("big.py"), "diff": big_diff(hunks=6, lines_per_hunk=300)}
    first, parts = format_file_diff(file, 1)
    assert parts > 2
    assert f"Part 1 of {parts}." in first
    assert first.endswith("[More: call get_run_changes with this path and part=2.]")
    last, _ = format_file_diff(file, parts)
    assert f"Part {parts} of {parts}." in last and "More:" not in last
    with pytest.raises(ValueError, match=f"has {parts} part"):
        format_file_diff(file, parts + 1)


def test_a_truncated_capture_says_the_end_is_missing() -> None:
    file = {**entry("a.py", diff_truncated=True), "diff": "@@ -1 +1 @@\n+x\n… diff truncated …\n"}
    text, _ = format_file_diff(file, 1)
    assert (
        "Note: diff cut at 200 KB when captured; the end of this file's changes is missing." in text
    )


def test_a_file_without_a_diff_says_why_instead_of_inventing_one() -> None:
    text, parts = format_file_diff({**entry("logo.png", content="binary"), "diff": None}, 1)
    assert parts == 0
    assert text == "logo.png: modified, +3 -1. No diff is available: binary file, no diff."
