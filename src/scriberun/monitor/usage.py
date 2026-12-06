"""Development-only token metrics, read from a local Claude Code transcript.

Only numbers leave this module: token counts, message counts, model names, the *size* of the
``record_run`` call and the *size* of what ``get_run_changes`` returned. Conversation content is
parsed in memory to reach those numbers and is never returned, stored or logged.

Facts this relies on (verified against real transcripts, Claude Code 2.1.x):

* Each assistant message is written on several transcript lines (one per streamed content block)
  and every one of them repeats the same ``usage`` block, so lines must be deduplicated by
  ``message.id`` or totals are inflated roughly threefold.
* Only ``user`` lines carry a prompt id; assistant lines do not. A prompt's messages are therefore
  taken as "everything appended after the byte offset the transcript had when the prompt was
  submitted", with a prompt-id based fallback.
* Subagent and side-call usage (other models, classifiers) is not in the main transcript.

Standard library only. Run ``python -m scriberun.monitor.usage TRANSCRIPT`` for a per-prompt table.
"""

from __future__ import annotations

import json
import sys
import time
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

MAX_READ_BYTES = 64 * 1024 * 1024
TIME_BUDGET_SECONDS = 4.0
# Claude's tokenizer averages roughly four characters per token on prose; JSON is denser, so this
# is an estimate and is always reported as one.
CHARS_PER_TOKEN = 4
RECORD_RUN = "record_run"
GET_RUN_CHANGES = "get_run_changes"
SUBAGENT_TOOLS = frozenset({"Agent", "Task"})

# Notes explain why a measurement may be incomplete. The set is closed: the API validates it.
NOTES = (
    "transcript_unavailable",  # missing, unreadable or not a .jsonl file
    "offset_unavailable",  # no usable start offset: fell back to prompt boundaries
    "prompt_boundary_guessed",  # prompt id not found: used the latest prompt in the file
    "read_truncated",  # byte or time budget reached before the end of the transcript
    "unparseable_lines",  # some transcript lines were not valid JSON
    "usage_without_message_id",  # usage records that could not be deduplicated were skipped
    "subagents_used",  # subagent calls were made; their usage is not in this transcript
)


@dataclass
class _Message:
    usage: dict[str, int]
    model: str | None
    record_blocks: set[str] = field(default_factory=set)
    record_chars: int = 0
    lookup_blocks: set[str] = field(default_factory=set)
    subagent: bool = False


@dataclass
class _Event:
    kind: str  # "message" | "user"
    message_id: str | None = None
    prompt_id: str | None = None
    starts_prompt: bool = False


def _int(value: Any) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def _starts_prompt(line: dict[str, Any]) -> bool:
    """A user line the person typed (not a tool result, meta line or compaction summary)."""
    if line.get("isMeta") or line.get("isCompactSummary"):
        return False
    content = (line.get("message") or {}).get("content")
    if isinstance(content, str):
        return True
    if isinstance(content, list):
        kinds = {b.get("type") for b in content if isinstance(b, dict)}
        return "text" in kinds and "tool_result" not in kinds
    return False


@dataclass
class _Parsed:
    messages: dict[str, _Message] = field(default_factory=dict)
    events: list[_Event] = field(default_factory=list)
    notes: set[str] = field(default_factory=set)
    # Characters returned to Claude by each get_run_changes call, by tool_use id.
    lookup_ids: set[str] = field(default_factory=set)
    result_chars: dict[str, int] = field(default_factory=dict)


def _result_chars(block: dict[str, Any]) -> int:
    content = block.get("content")
    if isinstance(content, str):
        return len(content)
    if isinstance(content, list):
        return sum(
            len(b["text"])
            for b in content
            if isinstance(b, dict) and isinstance(b.get("text"), str)
        )
    return 0


def _ingest(parsed: _Parsed, line: dict[str, Any]) -> None:
    kind = line.get("type")
    if kind == "user":
        pid = line.get("promptId")
        parsed.events.append(
            _Event(
                "user",
                prompt_id=pid if isinstance(pid, str) else None,
                starts_prompt=_starts_prompt(line),
            )
        )
        content = (line.get("message") or {}).get("content")
        for block in content if isinstance(content, list) else []:
            if not isinstance(block, dict) or block.get("type") != "tool_result":
                continue
            block_id = block.get("tool_use_id")
            if isinstance(block_id, str) and block_id in parsed.lookup_ids:
                parsed.result_chars[block_id] = _result_chars(block)
        return
    message = line.get("message")
    if kind != "assistant" or not isinstance(message, dict):
        return
    usage = message.get("usage")
    message_id = message.get("id")
    if not isinstance(usage, dict):
        return
    if not isinstance(message_id, str) or not message_id:
        parsed.notes.add("usage_without_message_id")
        return
    entry = parsed.messages.get(message_id)
    if entry is None:
        model = message.get("model")
        entry = _Message(
            usage={
                "input": _int(usage.get("input_tokens")),
                "output": _int(usage.get("output_tokens")),
                "cache_creation": _int(usage.get("cache_creation_input_tokens")),
                "cache_read": _int(usage.get("cache_read_input_tokens")),
            },
            model=model if isinstance(model, str) else None,
        )
        parsed.messages[message_id] = entry
        parsed.events.append(_Event("message", message_id=message_id))
    # Streamed blocks of one message sit on different lines: collect tool calls from all of them.
    for block in message.get("content") or []:
        if not isinstance(block, dict) or block.get("type") != "tool_use":
            continue
        name = str(block.get("name") or "")
        if name in SUBAGENT_TOOLS:
            entry.subagent = True
        block_id = str(block.get("id") or id(block))
        if RECORD_RUN in name and block_id not in entry.record_blocks:
            entry.record_blocks.add(block_id)
            entry.record_chars += len(json.dumps(block.get("input"), separators=(",", ":")))
        if GET_RUN_CHANGES in name:
            entry.lookup_blocks.add(block_id)
            parsed.lookup_ids.add(block_id)


def _parse(lines: Iterable[bytes | str], deadline: float, byte_budget: int) -> _Parsed:
    parsed = _Parsed()
    read = 0
    for raw in lines:
        read += len(raw)
        if read > byte_budget or time.monotonic() > deadline:
            parsed.notes.add("read_truncated")
            break
        if not raw.strip():
            continue
        try:
            line = json.loads(raw)
        except ValueError:
            parsed.notes.add("unparseable_lines")
            continue
        if isinstance(line, dict):
            _ingest(parsed, line)
    return parsed


def _select(parsed: _Parsed, *, whole: bool, prompt_id: str | None) -> list[str]:
    """Message ids that belong to the prompt being measured, in transcript order."""
    ids = [e.message_id for e in parsed.events if e.kind == "message" and e.message_id]
    if whole:
        return ids
    start: int | None = None
    if prompt_id:
        start = next(
            (
                i
                for i, e in enumerate(parsed.events)
                if e.kind == "user" and e.prompt_id == prompt_id
            ),
            None,
        )
    if start is None:
        starts = [i for i, e in enumerate(parsed.events) if e.kind == "user" and e.starts_prompt]
        start = starts[-1] if starts else 0
        parsed.notes.add("prompt_boundary_guessed")
    end = len(parsed.events)
    for i in range(start + 1, len(parsed.events)):
        e = parsed.events[i]
        if e.kind == "user" and e.starts_prompt and e.prompt_id != prompt_id:
            end = i
            break
    return [e.message_id for e in parsed.events[start:end] if e.kind == "message" and e.message_id]


def _aggregate(parsed: _Parsed, ids: list[str]) -> dict[str, Any]:
    tokens = {"input": 0, "output": 0, "cache_creation": 0, "cache_read": 0}
    models: list[str] = []
    calls = chars = message_output = 0
    lookup_calls = lookup_chars = 0
    for message_id in ids:
        message = parsed.messages[message_id]
        for key in tokens:
            tokens[key] += message.usage[key]
        if message.model and message.model not in models:
            models.append(message.model)
        if message.subagent:
            parsed.notes.add("subagents_used")
        if message.record_blocks:
            calls += len(message.record_blocks)
            chars += message.record_chars
            message_output += message.usage["output"]
        lookup_calls += len(message.lookup_blocks)
        lookup_chars += sum(parsed.result_chars.get(b, 0) for b in message.lookup_blocks)
    report = None
    if calls:
        report = {
            "calls": calls,
            "input_chars": chars,
            # Estimate from the size of the call's arguments, never above what its message wrote.
            "estimated_tokens": min(round(chars / CHARS_PER_TOKEN), message_output),
            # Exact, but an upper bound: the message may also contain thinking or text.
            "message_output_tokens": message_output,
        }
    lookups = None
    if lookup_calls:
        lookups = {
            "calls": lookup_calls,
            "result_chars": lookup_chars,
            # What the answers added to the context, estimated from their size. They are read
            # once and then re-read from the prompt cache on every later turn.
            "estimated_tokens": round(lookup_chars / CHARS_PER_TOKEN),
        }
    notes = sorted(parsed.notes)
    return {
        "measured_at": datetime.now(UTC).isoformat(timespec="milliseconds"),
        "completeness": "unavailable" if not ids else "partial" if notes else "complete",
        "notes": notes,
        "tokens": tokens,
        "model_turns": len(ids),
        "models": models[:5],
        "report": report,
        "lookups": lookups,
    }


def _unavailable(note: str) -> dict[str, Any]:
    return {
        "measured_at": datetime.now(UTC).isoformat(timespec="milliseconds"),
        "completeness": "unavailable",
        "notes": [note],
        "tokens": {"input": 0, "output": 0, "cache_creation": 0, "cache_read": 0},
        "model_turns": 0,
        "models": [],
        "report": None,
        "lookups": None,
    }


def collect_usage(
    transcript_path: object, start_offset: int | None, prompt_id: str | None = None
) -> dict[str, Any]:
    """Token usage of one prompt, as the wire object the API stores. Never raises."""
    try:
        path = Path(str(transcript_path))
        if path.suffix != ".jsonl" or not path.is_file():
            return _unavailable("transcript_unavailable")
        size = path.stat().st_size
        valid_offset = isinstance(start_offset, int) and 0 <= start_offset <= size
        deadline = time.monotonic() + TIME_BUDGET_SECONDS
        with open(path, "rb") as handle:
            if valid_offset:
                handle.seek(start_offset)  # type: ignore[arg-type]
            parsed = _parse(handle, deadline, MAX_READ_BYTES)
        if not valid_offset:
            parsed.notes.add("offset_unavailable")
        ids = _select(parsed, whole=bool(valid_offset), prompt_id=prompt_id)
        return _aggregate(parsed, ids)
    except Exception:  # metrics must never break monitoring
        return _unavailable("transcript_unavailable")


# -- contributor tooling -------------------------------------------------------------------------


def per_prompt_table(path: Path) -> list[dict[str, Any]]:
    """Usage for every prompt in a whole transcript (used by the command-line report)."""
    parsed = _parse(open(path, "rb"), time.monotonic() + 60, 1 << 40)  # noqa: SIM115
    rows: list[dict[str, Any]] = []
    current: list[str] = []
    for event in parsed.events:
        if event.kind == "user" and event.starts_prompt:
            rows.append({"ids": current})
            current = []
        elif event.kind == "message" and event.message_id:
            current.append(event.message_id)
    rows.append({"ids": current})
    return [{"index": i, **_aggregate(parsed, r["ids"])} for i, r in enumerate(rows) if r["ids"]]


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("usage: python -m scriberun.monitor.usage TRANSCRIPT.jsonl", file=sys.stderr)
        return 2
    rows = per_prompt_table(Path(argv[0]))
    columns = ("#", "turns", "fresh_in", "cache_new", "cache_read", "output")
    print(
        " ".join(f"{c:>{w}}" for c, w in zip(columns, (3, 6, 9, 10, 11, 8), strict=True)),
        " report(est/upper)  lookups(calls/est)",
    )
    for row in rows:
        t = row["tokens"]
        rep = row["report"]
        extra = f"{rep['estimated_tokens']:,}/{rep['message_output_tokens']:,}" if rep else "-"
        look = row["lookups"]
        extra += f"  {look['calls']}/{look['estimated_tokens']:,}" if look else "  -"
        cells = (row["index"], row["model_turns"], t["input"], t["cache_creation"])
        cells += (t["cache_read"], t["output"])
        widths = (3, 6, 9, 10, 11, 8)
        print(" ".join(f"{c:>{w},}" for c, w in zip(cells, widths, strict=True)), "", extra)
    print("Excludes subagent and side-call usage, which is not in the main transcript.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
