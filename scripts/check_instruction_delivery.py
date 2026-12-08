"""Check that Claude Code gave a session all of ScribeRun's reporting guidance.

Claude Code cuts an MCP server's instructions at 4,096 characters without a warning. This reads
the session transcript Claude Code saved (no model call) and compares what the session received
with what this checkout sends: the server instructions and every `record_run` field description.

    uv run python scripts/check_instruction_delivery.py [repository | transcript.jsonl]

Give the monitored repository to use its newest transcript, or a transcript file. The
transcript format is Claude Code's own and may change; if the guidance cannot be found, the
script says so and exits with 2.
"""

from __future__ import annotations

import asyncio
import json
import re
import sys
from pathlib import Path

from mcp import Client

from scriberun.adapter import INSTRUCTIONS, build_server
from scriberun.schemas import RepositoryRef

MARKER = "ScribeRun shows the developer"
DESCRIPTION = re.compile(r'"description":\s*"((?:[^"\\]|\\.)*)"')


def newest_transcript(repository: Path) -> Path:
    folder = Path.home() / ".claude" / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(repository))
    found = sorted(folder.glob("*.jsonl"), key=lambda p: p.stat().st_mtime)
    if not found:
        sys.exit(f"No Claude Code transcripts in {folder}; pass a transcript path.")
    return found[-1]


def strings(value: object):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from strings(item)


async def current_descriptions() -> set[str]:
    async with Client(
        build_server("http://127.0.0.1:8000", RepositoryRef(path="/x", name="x"))
    ) as c:
        tool = next(t for t in (await c.list_tools()).tools if t.name == "record_run")
    raw = json.dumps(tool.input_schema)
    return {json.loads(f'"{text}"') for text in DESCRIPTION.findall(raw)}


def main() -> int:
    target = Path(sys.argv[1]).expanduser().resolve() if len(sys.argv) > 1 else Path.cwd()
    path = target if target.is_file() else newest_transcript(target)
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    print(f"Transcript: {path}")

    received = [
        text[text.index(MARKER) :].split("\n\n## ")[0]
        for row in rows
        if (row.get("attachment") or {}).get("type") == "mcp_instructions_delta"
        for text in strings(row["attachment"])
        if MARKER in text
    ]
    if not received:
        print(
            "The session received no ScribeRun instructions (is the scriberun MCP server added?)."
        )
        return 2
    got = received[-1].strip()
    cut = "[truncated]" in got
    print(f"Instructions: received {len(got)} characters, this checkout sends {len(INSTRUCTIONS)}.")
    ok = got == INSTRUCTIONS.strip()
    print(
        "  complete and current"
        if ok
        else "  CUT OFF by Claude Code"
        if cut
        else "  differs from this checkout (older ScribeRun, or restart Claude Code)"
    )

    request = next(
        (
            json.dumps(row)
            for row in rows
            if row.get("type") == "api-request-shape" and "record_run" in json.dumps(row)
        ),
        None,
    )
    if request is None:
        print("Schema: no request carrying the record_run schema found in the transcript.")
        return 2
    sent = {
        json.loads(f'"{text}"')
        for text in DESCRIPTION.findall(request.replace('\\"', '"').replace("\\\\", "\\"))
    }
    expected = asyncio.run(current_descriptions())
    missing = expected - sent
    print(f"Schema: {len(expected) - len(missing)} of {len(expected)} field descriptions received.")
    for text in sorted(missing)[:5]:
        print(f"  missing: {text[:80]}")
    return 0 if ok and not missing else 1


if __name__ == "__main__":
    sys.exit(main())
