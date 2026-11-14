"""Reduce a real Claude Code transcript to a content-free fixture for the usage tests.

Keeps exactly what ``scriberun.monitor.usage`` reads: line type, prompt ids, message ids, models,
the four token counts, tool names and the *size* of each tool call's arguments. Everything else
(prompts, replies, tool output, paths, thinking) is replaced by a placeholder.

    python tests/sanitize_transcript.py REAL.jsonl OUT.jsonl
"""

from __future__ import annotations

import json
import sys
from typing import Any

USAGE_KEYS = (
    "input_tokens",
    "output_tokens",
    "cache_creation_input_tokens",
    "cache_read_input_tokens",
)


def _sized_input(original: Any) -> dict[str, str]:
    """An input object whose compact JSON length equals the original's."""
    target = len(json.dumps(original, separators=(",", ":")))
    return {"x": "a" * max(target - len('{"x":""}'), 0)}


def _block(block: Any) -> dict[str, Any]:
    kind = block.get("type") if isinstance(block, dict) else None
    if kind == "tool_use":
        return {
            "type": "tool_use",
            "id": block.get("id"),
            "name": block.get("name"),
            "input": _sized_input(block.get("input")),
        }
    if kind == "tool_result":
        return {"type": "tool_result", "content": "x"}
    if kind == "text":
        return {"type": "text", "text": "x"}
    if kind == "thinking":
        return {"type": "thinking", "thinking": "x"}
    return {"type": str(kind)}


def sanitize_line(line: dict[str, Any]) -> dict[str, Any] | None:
    kind = line.get("type")
    message = line.get("message") if isinstance(line.get("message"), dict) else {}
    if kind == "user":
        content = message.get("content")
        out: dict[str, Any] = {
            "type": "user",
            "promptId": line.get("promptId"),
            "message": {
                "role": "user",
                "content": "x" if isinstance(content, str) else [_block(b) for b in content or []],
            },
        }
        for flag in ("isMeta", "isCompactSummary"):
            if line.get(flag):
                out[flag] = True
        return out
    if kind == "assistant":
        usage = message.get("usage") if isinstance(message.get("usage"), dict) else {}
        return {
            "type": "assistant",
            "message": {
                "id": message.get("id"),
                "role": "assistant",
                "model": message.get("model"),
                "usage": {k: usage[k] for k in USAGE_KEYS if k in usage},
                "content": [_block(b) for b in message.get("content") or []],
            },
        }
    return None  # every other line type carries nothing the usage code reads


def main(source: str, target: str) -> None:
    kept = 0
    with open(source) as src, open(target, "w") as dst:
        for raw in src:
            try:
                line = json.loads(raw)
            except ValueError:
                continue
            clean = sanitize_line(line) if isinstance(line, dict) else None
            if clean is not None:
                dst.write(json.dumps(clean) + "\n")
                kept += 1
    print(f"kept {kept} lines")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
