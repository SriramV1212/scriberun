"""Development-only token metrics: parsing a Claude Code transcript into numbers."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from scriberun.monitor import usage as usage_module
from scriberun.monitor.usage import collect_usage, per_prompt_table
from scriberun.monitor_schemas import RunUsage

FIXTURES = Path(__file__).parent / "fixtures" / "transcripts"

# -- transcript builders (mirror the real line structure: one line per streamed content block,
#    every line of a message repeating that message's usage) ---------------------------------------


def user(text: str = "SECRET prompt text", pid: str = "p1", **flags: Any) -> dict[str, Any]:
    return {"type": "user", "promptId": pid, "message": {"role": "user", "content": text}, **flags}


def tool_result(pid: str = "p1") -> dict[str, Any]:
    block = {"type": "tool_result", "content": "SECRET tool output"}
    return {"type": "user", "promptId": pid, "message": {"role": "user", "content": [block]}}


def tool_use(name: str, tool_input: Any, block_id: str = "toolu_1") -> dict[str, Any]:
    return {"type": "tool_use", "id": block_id, "name": name, "input": tool_input}


TEXT = {"type": "text", "text": "SECRET reply text"}
THINKING = {"type": "thinking", "thinking": "SECRET reasoning"}


def assistant(
    mid: str,
    out: int,
    blocks: list[dict[str, Any]] | None = None,
    inp: int = 3,
    cc: int = 100,
    cr: int = 1000,
    model: str = "claude-test-1",
) -> list[dict[str, Any]]:
    usage = {
        "input_tokens": inp,
        "output_tokens": out,
        "cache_creation_input_tokens": cc,
        "cache_read_input_tokens": cr,
    }
    lines = [
        {
            "type": "assistant",
            "message": {
                "id": mid,
                "role": "assistant",
                "model": model,
                "usage": usage,
                "content": [b],
            },
        }
        for b in (blocks or [TEXT])
    ]
    return lines


def write(path: Path, lines: list[dict[str, Any]] | list[str]) -> Path:
    path.write_text("\n".join(x if isinstance(x, str) else json.dumps(x) for x in lines) + "\n")
    return path


@pytest.fixture
def transcript(tmp_path: Path) -> Path:
    return tmp_path / "session.jsonl"


def check_wire(result: dict[str, Any]) -> RunUsage:
    """Every result, however degraded, is something the API accepts."""
    return RunUsage.model_validate(result)


# -- totals and deduplication ------------------------------------------------------------------------


def test_each_message_is_counted_once_however_many_lines_it_was_streamed_on(
    transcript: Path,
) -> None:
    lines = [user(), *assistant("m1", out=50, blocks=[THINKING, TEXT, tool_use("Read", {"f": 1})])]
    write(transcript, lines)
    result = collect_usage(transcript, 0)
    assert result["tokens"] == {"input": 3, "output": 50, "cache_creation": 100, "cache_read": 1000}
    assert result["model_turns"] == 1, "3 lines, 1 message: summing lines would triple the totals"


def test_totals_sum_all_four_token_kinds_over_distinct_messages(transcript: Path) -> None:
    lines = [
        user(),
        *assistant("m1", out=10, inp=1, cc=20, cr=300),
        tool_result(),
        *assistant("m2", out=40, inp=2, cc=5, cr=700),
        tool_result(),
        *assistant("m3", out=7, inp=4, cc=0, cr=900),
    ]
    result = collect_usage(write(transcript, lines), 0)
    assert result["tokens"] == {"input": 7, "output": 57, "cache_creation": 25, "cache_read": 1900}
    assert result["model_turns"] == 3 and result["models"] == ["claude-test-1"]
    assert result["completeness"] == "complete" and result["notes"] == []


def test_models_are_listed_without_duplicates(transcript: Path) -> None:
    lines = [
        *assistant("m1", 1, model="a"),
        *assistant("m2", 1, model="b"),
        *assistant("m3", 1, model="a"),
    ]
    assert collect_usage(write(transcript, lines), 0)["models"] == ["a", "b"]


# -- choosing the prompt's messages ------------------------------------------------------------------


def test_offset_excludes_everything_written_before_the_prompt(transcript: Path) -> None:
    write(transcript, [user(pid="old"), *assistant("old-1", out=999)])
    offset = transcript.stat().st_size
    with open(transcript, "a") as handle:
        for line in [
            user(pid="new"),
            *assistant("new-1", out=11),
            tool_result("new"),
            *assistant("new-2", out=22),
        ]:
            handle.write(json.dumps(line) + "\n")
    result = collect_usage(transcript, offset, "new")
    assert result["tokens"]["output"] == 33 and result["model_turns"] == 2
    assert result["notes"] == []


def test_a_mid_run_user_line_does_not_cut_off_earlier_messages(transcript: Path) -> None:
    """e.g. a background task notification arriving as a user message during the run."""
    lines = [*assistant("m1", out=10), user("task finished", pid="other"), *assistant("m2", out=20)]
    assert collect_usage(write(transcript, lines), 0)["tokens"]["output"] == 30


def test_without_an_offset_the_prompt_id_selects_the_segment(transcript: Path) -> None:
    lines = [
        user(pid="a"), *assistant("a1", out=1), tool_result("a"), *assistant("a2", out=2),
        user(pid="b"), *assistant("b1", out=10), tool_result("b"), *assistant("b2", out=20),
        user(pid="c"), *assistant("c1", out=100),
    ]  # fmt: skip
    result = collect_usage(write(transcript, lines), None, "b")
    assert result["tokens"]["output"] == 30, "tool results carry the prompt id but do not end it"
    assert result["notes"] == ["offset_unavailable"] and result["completeness"] == "partial"


def test_an_offset_beyond_the_file_is_unusable(transcript: Path) -> None:
    write(transcript, [user(pid="a"), *assistant("a1", out=5)])
    result = collect_usage(transcript, 10_000_000, "a")
    assert result["tokens"]["output"] == 5 and "offset_unavailable" in result["notes"]


def test_unknown_prompt_id_falls_back_to_the_latest_prompt_and_says_so(transcript: Path) -> None:
    lines = [user(pid="a"), *assistant("a1", out=1), user(pid="b"), *assistant("b1", out=10)]
    result = collect_usage(write(transcript, lines), None, "missing")
    assert result["tokens"]["output"] == 10
    assert set(result["notes"]) == {"offset_unavailable", "prompt_boundary_guessed"}


def test_meta_and_compaction_lines_are_not_prompts(transcript: Path) -> None:
    lines = [
        user(pid="real"), *assistant("m1", out=10),
        user("<system reminder>", pid="meta", isMeta=True),
        user("summary of the conversation", pid="summary", isCompactSummary=True),
        *assistant("m2", out=20),
    ]  # fmt: skip
    result = collect_usage(write(transcript, lines), None, None)
    assert result["tokens"]["output"] == 30, "neither line starts a new prompt"


# -- the record_run report ---------------------------------------------------------------------------


def test_record_run_size_is_measured_and_labelled_as_an_estimate(transcript: Path) -> None:
    payload = {"run_id": "r", "report": {"summary": "s" * 400}}
    chars = len(json.dumps(payload, separators=(",", ":")))
    lines = [
        user(),
        *assistant(
            "m1", out=900, blocks=[THINKING, tool_use("mcp__scriberun__record_run", payload)]
        ),
    ]
    report = collect_usage(write(transcript, lines), 0)["report"]
    assert report == {
        "calls": 1,
        "input_chars": chars,
        "estimated_tokens": round(chars / 4),
        "message_output_tokens": 900,
    }


def test_the_estimate_never_exceeds_what_the_message_actually_wrote(transcript: Path) -> None:
    lines = [user(), *assistant("m1", out=20, blocks=[tool_use("record_run", {"x": "y" * 4000})])]
    report = collect_usage(write(transcript, lines), 0)["report"]
    assert report["estimated_tokens"] == 20 and report["message_output_tokens"] == 20


def test_a_call_streamed_across_lines_is_counted_once(transcript: Path) -> None:
    call = tool_use("mcp__scriberun__record_run", {"a": "b"}, block_id="toolu_dup")
    lines = [user(), *assistant("m1", out=50, blocks=[call, call, TEXT])]  # same block repeated
    assert collect_usage(write(transcript, lines), 0)["report"]["calls"] == 1


def test_two_report_calls_are_summed(transcript: Path) -> None:
    lines = [
        user(),
        *assistant("m1", 40, blocks=[tool_use("record_run", {"a": 1}, "t1")]),
        *assistant("m2", 60, blocks=[tool_use("record_run", {"a": 2}, "t2")]),
    ]
    report = collect_usage(write(transcript, lines), 0)["report"]
    assert report["calls"] == 2 and report["message_output_tokens"] == 100


def test_no_report_call_means_no_report_figures(transcript: Path) -> None:
    lines = [user(), *assistant("m1", 5, blocks=[tool_use("Edit", {"f": "x"})])]
    assert collect_usage(write(transcript, lines), 0)["report"] is None


# -- get_run_changes answers -------------------------------------------------------------------------

LOOKUP = "mcp__scriberun__get_run_changes"


def lookup_result(block_id: str, content: Any, pid: str = "p1") -> dict[str, Any]:
    block = {"type": "tool_result", "tool_use_id": block_id, "content": content}
    return {"type": "user", "promptId": pid, "message": {"role": "user", "content": [block]}}


def test_lookup_answers_are_measured_by_size(transcript: Path) -> None:
    lines = [
        user(),
        *assistant("m1", 30, blocks=[tool_use(LOOKUP, {"run_id": "r"}, "t1")]),
        lookup_result("t1", "x" * 400),
        *assistant("m2", 30, blocks=[tool_use(LOOKUP, {"run_id": "r", "path": "a"}, "t2")]),
        lookup_result("t2", [{"type": "text", "text": "y" * 800}]),
        *assistant("m3", 5, blocks=[tool_use("Read", {"f": 1}, "t3")]),
        lookup_result("t3", "z" * 10_000),  # another tool's output is not counted
    ]
    result = collect_usage(write(transcript, lines), 0)
    assert result["lookups"] == {"calls": 2, "result_chars": 1200, "estimated_tokens": 300}
    assert result["report"] is None
    check_wire(result)


def test_no_lookup_call_means_no_lookup_figures(transcript: Path) -> None:
    lines = [user(), *assistant("m1", 5, blocks=[tool_use("record_run", {"a": 1})])]
    assert collect_usage(write(transcript, lines), 0)["lookups"] is None


def test_lookup_answers_never_leak_their_content(transcript: Path) -> None:
    lines = [
        user(),
        *assistant("m1", 30, blocks=[tool_use(LOOKUP, {"run_id": "SECRET id"}, "t1")]),
        lookup_result("t1", "SECRET diff text"),
    ]
    assert "SECRET" not in json.dumps(collect_usage(write(transcript, lines), 0))


# -- incomplete measurements are labelled ------------------------------------------------------------


@pytest.mark.parametrize("tool", ["Agent", "Task"])
def test_subagent_calls_make_the_measurement_partial(transcript: Path, tool: str) -> None:
    lines = [user(), *assistant("m1", 5, blocks=[tool_use(tool, {"prompt": "x"})])]
    result = collect_usage(write(transcript, lines), 0)
    assert result["notes"] == ["subagents_used"] and result["completeness"] == "partial"


def test_malformed_lines_are_skipped_and_flagged(transcript: Path) -> None:
    lines: list[Any] = [user(), "{ not json", *assistant("m1", out=8), "[1, 2]", ""]
    result = collect_usage(write(transcript, lines), 0)
    assert result["tokens"]["output"] == 8 and result["notes"] == ["unparseable_lines"]
    assert result["completeness"] == "partial"


def test_usage_without_a_message_id_cannot_be_deduplicated_so_it_is_skipped(
    transcript: Path,
) -> None:
    anonymous = {
        "type": "assistant",
        "message": {"role": "assistant", "usage": {"output_tokens": 500}, "content": [TEXT]},
    }
    result = collect_usage(write(transcript, [user(), anonymous, *assistant("m1", out=8)]), 0)
    assert result["tokens"]["output"] == 8 and result["notes"] == ["usage_without_message_id"]


def test_a_byte_budget_truncates_and_says_so(
    transcript: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lines = [user(), *[line for i in range(30) for line in assistant(f"m{i}", out=1)]]
    monkeypatch.setattr(usage_module, "MAX_READ_BYTES", 2000)
    result = collect_usage(write(transcript, lines), 0)
    assert "read_truncated" in result["notes"] and 0 < result["model_turns"] < 30


def test_a_time_budget_truncates_and_says_so(
    transcript: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(usage_module, "TIME_BUDGET_SECONDS", -1)
    result = collect_usage(write(transcript, [user(), *assistant("m1", 1)]), 0)
    assert "read_truncated" in result["notes"]


@pytest.mark.parametrize("path", ["/nonexistent/file.jsonl", "", None, 42, "notes.txt"])
def test_unreadable_transcripts_are_unavailable_and_never_raise(
    path: object, tmp_path: Path
) -> None:
    (tmp_path / "notes.txt").write_text("x")
    result = collect_usage(path if path != "notes.txt" else tmp_path / "notes.txt", 0)
    assert result["completeness"] == "unavailable" and result["notes"] == ["transcript_unavailable"]
    assert result["tokens"] == {"input": 0, "output": 0, "cache_creation": 0, "cache_read": 0}


def test_a_directory_is_not_a_transcript(tmp_path: Path) -> None:
    (tmp_path / "dir.jsonl").mkdir()
    assert collect_usage(tmp_path / "dir.jsonl", 0)["completeness"] == "unavailable"


def test_an_empty_transcript_is_unavailable(transcript: Path) -> None:
    result = collect_usage(write(transcript, [user()]), 0)
    assert result["completeness"] == "unavailable" and result["model_turns"] == 0


def test_weird_numbers_are_treated_as_zero(transcript: Path) -> None:
    weird = {
        "type": "assistant",
        "message": {
            "id": "m",
            "model": 5,
            "usage": {"input_tokens": -4, "output_tokens": "9", "cache_read_input_tokens": True},
            "content": "text",
        },
    }
    result = collect_usage(write(transcript, [weird]), 0)
    assert result["tokens"] == {"input": 0, "output": 0, "cache_creation": 0, "cache_read": 0}
    assert result["models"] == []
    check_wire(result)


# -- privacy -----------------------------------------------------------------------------------------


def test_no_conversation_content_appears_in_the_result(transcript: Path) -> None:
    lines = [
        user("SECRET prompt text"),
        *assistant(
            "m1",
            9,
            blocks=[THINKING, TEXT, tool_use("record_run", {"summary": "SECRET report body"})],
        ),
        tool_result(),
    ]
    rendered = json.dumps(collect_usage(write(transcript, lines), 0))
    assert "SECRET" not in rendered


# -- wire format and real samples --------------------------------------------------------------------


@pytest.mark.parametrize("offset", [0, None, 10**9])
def test_every_result_is_accepted_by_the_api_schema(transcript: Path, offset: int | None) -> None:
    lines = [
        user(pid="p"),
        *assistant("m1", 9, blocks=[tool_use("Agent", {}), tool_use("record_run", {"a": 1}, "t")]),
    ]
    check_wire(collect_usage(write(transcript, lines), offset, "p"))
    check_wire(collect_usage(transcript.parent / "missing.jsonl", offset, "p"))


def test_a_real_claude_code_session_matches_claudes_own_totals() -> None:
    """Sanitised transcript of a real `claude -p` run; expected totals are Claude's own result."""
    expected = json.loads((FIXTURES / "real_session_small.expected.json").read_text())
    path = FIXTURES / "real_session_small.jsonl"
    from_start = collect_usage(path, 0)
    assert from_start["tokens"] == expected["tokens"]
    assert from_start["completeness"] == "complete" and from_start["notes"] == []
    report = from_start["report"]
    assert report["calls"] == expected["record_run"]["calls"]
    assert report["input_chars"] == expected["record_run"]["input_chars"]
    assert report["message_output_tokens"] == expected["record_run"]["message_output_tokens"]
    assert 0 < report["estimated_tokens"] <= report["message_output_tokens"]
    # The prompt-id fallback agrees with the offset method on a real transcript.
    prompt_id = json.loads(path.read_text().splitlines()[0])["promptId"]
    assert collect_usage(path, None, prompt_id)["tokens"] == expected["tokens"]


def test_naive_line_summing_would_have_inflated_the_real_totals() -> None:
    """Why deduplication matters, shown on real data: the same file summed line by line."""
    expected = json.loads((FIXTURES / "real_session_small.expected.json").read_text())
    naive = sum(
        json.loads(line)["message"]["usage"].get("output_tokens", 0)
        for line in (FIXTURES / "real_session_small.jsonl").read_text().splitlines()
        if json.loads(line)["type"] == "assistant"
    )
    assert naive > expected["tokens"]["output"]


def test_per_prompt_table_splits_a_whole_transcript(transcript: Path) -> None:
    lines = [
        user(pid="a"), *assistant("a1", out=1), tool_result("a"), *assistant("a2", out=2),
        user("/clear", pid="empty"),
        user(pid="b"), *assistant("b1", out=10, blocks=[tool_use("record_run", {"k": "v"})]),
    ]  # fmt: skip
    rows = per_prompt_table(write(transcript, lines))
    assert [(r["model_turns"], r["tokens"]["output"]) for r in rows] == [(2, 3), (1, 10)]
    assert rows[0]["report"] is None and rows[1]["report"]["calls"] == 1
