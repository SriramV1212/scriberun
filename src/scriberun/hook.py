"""Claude Code hook entry point: ``python -m scriberun.hook`` (event JSON on stdin).

Runs as a short-lived process on every configured hook event, on the developer's machine. It

* takes a baseline of the repository when a prompt is submitted (UserPromptSubmit) and injects the
  run id into Claude's context so a later ``record_run`` call lands on the same run,
* records a safe summary of each tool call and the files changed so far (PostToolUse /
  PostToolUseFailure), and
* closes the run on Stop / StopFailure / SessionEnd.

Design rules: never block or fail Claude Code (every error path exits 0 and prints nothing),
standard library only (fast start), loopback API only, and no file contents or command output are
sent: see ``monitor.summarize``. Diffs are computed here because only this process can read the
repository; the API never touches the filesystem.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from scriberun.common import detect_repository_root, resolve_api_url
from scriberun.monitor.snapshot import Baseline, build_baseline, scan
from scriberun.monitor.state import StateDir, safe_id
from scriberun.monitor.summarize import (
    READ_ONLY_TOOLS,
    bash_command,
    exit_code_from_error,
    is_test_command,
    summarize_tool,
    was_interrupted,
)

MAX_INPUT_BYTES = 32 * 1024 * 1024  # Write/Read payloads include whole files
PROMPT_MAX = 4000
START_TIMEOUT = 5.0
EVENT_TIMEOUT = 3.0

CONTEXT_TEMPLATE = (
    "ScribeRun is monitoring this task. Run id: {run_id}. If, and only if, you change files in "
    "this task, call the record_run MCP tool once when you finish, passing this run id as both "
    "the run_id argument and report.run_id. Do not call it for read-only questions."
)


def _iso(ts: float | None = None) -> str:
    return datetime.fromtimestamp(ts if ts is not None else time.time(), UTC).isoformat(
        timespec="milliseconds"
    )


def _debug(message: str) -> None:
    if os.environ.get("SCRIBERUN_HOOK_DEBUG"):
        print(f"scriberun.hook: {message}", file=sys.stderr)


class ApiClient:
    """Minimal loopback JSON client. ``post`` returns the HTTP status, or None if unreachable."""

    def __init__(self, base_url: str) -> None:
        self.base_url = base_url

    def post_json(
        self, path: str, body: dict[str, Any], timeout: float = EVENT_TIMEOUT
    ) -> tuple[int | None, dict[str, Any] | None]:
        """POST and return ``(status, response object)``; the object is None unless it parses."""
        request = urllib.request.Request(  # noqa: S310 - scheme and host validated by resolve_api_url
            f"{self.base_url}{path}",
            data=json.dumps(body).encode("utf-8"),
            headers={"content-type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310
                status = int(response.status)
                try:
                    parsed = json.loads(response.read(1_000_000))
                except ValueError:
                    parsed = None
                return status, parsed if isinstance(parsed, dict) else None
        except urllib.error.HTTPError as exc:
            return int(exc.code), None
        except (urllib.error.URLError, OSError, TimeoutError):
            return None, None

    def post(self, path: str, body: dict[str, Any], timeout: float = EVENT_TIMEOUT) -> int | None:
        return self.post_json(path, body, timeout)[0]


@dataclass
class Context:
    api: ApiClient
    state: StateDir


# -- delivery ---------------------------------------------------------------------------------


def _mark_start_delivered(ctx: Context, session_id: str) -> None:
    latest = ctx.state.load_session(session_id)
    if latest is not None:
        latest["start_delivered"] = True
        ctx.state.save_session(session_id, latest)


def _ensure_start(ctx: Context, session_id: str, pointer: dict[str, Any]) -> bool:
    status = ctx.api.post("/api/monitor/runs", pointer["start"], timeout=START_TIMEOUT)
    if status == 200:
        pointer["start_delivered"] = True
        _mark_start_delivered(ctx, session_id)
        return True
    _debug(f"run start not accepted (status={status})")
    return False


def _deliver(
    ctx: Context, session_id: str, pointer: dict[str, Any], suffix: str, body: dict[str, Any]
) -> dict[str, Any] | None:
    """POST to the run's endpoint, (re)creating the run first if the server does not know it.

    Returns the server's response object on success, else None. The server never needs hook
    state to be complete: each snapshot is a full picture of the changes so far, so a missed
    delivery only loses activity entries, not file changes.
    """
    if not pointer.get("start_delivered") and not _ensure_start(ctx, session_id, pointer):
        return None
    path = f"/api/monitor/runs/{pointer['run_id']}/{suffix}"
    status, reply = ctx.api.post_json(path, body)
    if status == 404 and _ensure_start(ctx, session_id, pointer):
        status, reply = ctx.api.post_json(path, body)
    return (reply or {}) if status == 200 else None


def _take_snapshot(ctx: Context, pointer: dict[str, Any]) -> dict[str, Any] | None:
    raw = ctx.state.load_baseline(pointer["run_id"])
    if raw is None:
        return None
    try:
        baseline = Baseline.from_json(raw)
        snapshot = scan(Path(pointer["root"]), baseline, ctx.state.blobs)
    except (ValueError, KeyError, OSError):
        return None
    return snapshot.to_dict(_iso(snapshot.taken_at))


# -- event handlers ---------------------------------------------------------------------------


def _transcript_info(payload: dict[str, Any]) -> dict[str, Any] | None:
    """Where this session's transcript is and how long it is right now (a byte offset).

    Only a ``stat``: nothing is read here. The offset lets a later token measurement look at just
    what was appended during this prompt.
    """
    path = payload.get("transcript_path")
    if not isinstance(path, str) or not path.endswith(".jsonl"):
        return None
    try:
        size: int | None = os.stat(path).st_size
    except FileNotFoundError:
        size = 0  # a brand-new session: the transcript is created after this hook, from byte 0
    except OSError:
        size = None
    return {"path": path, "offset": size}


def _on_prompt(ctx: Context, payload: dict[str, Any], session_id: str) -> None:
    prompt_id = payload.get("prompt_id") if isinstance(payload.get("prompt_id"), str) else None
    pointer = ctx.state.load_session(session_id)
    if pointer is not None and not pointer.get("finished"):
        if prompt_id and pointer.get("prompt_id") == prompt_id:
            _emit_context(pointer["run_id"])  # same prompt delivered twice: keep the same run
            return
        # The previous prompt never reached Stop (interrupted or crashed).
        _finish(
            ctx,
            session_id,
            pointer,
            "interrupted",
            "superseded by a new prompt",
            payload.get("transcript_path"),
        )

    env_dir = os.environ.get("CLAUDE_PROJECT_DIR")
    start_dir = None if env_dir else Path(str(payload.get("cwd") or Path.cwd()))
    root = detect_repository_root(start_dir)
    run_id = str(uuid.uuid4())
    started = time.time()

    baseline = build_baseline(root, ctx.state.blobs)
    ctx.state.save_baseline(run_id, baseline.to_json())
    prompt = payload.get("prompt")
    pointer = {
        "run_id": run_id,
        "root": str(root),
        "prompt_id": prompt_id,
        "finished": False,
        "start_delivered": False,
        "transcript": _transcript_info(payload),
        "start": {
            "run_id": run_id,
            "repository": {"path": str(root), "name": root.name or str(root)},
            "claude_session_id": session_id,
            "prompt_id": prompt_id,
            "prompt": prompt[:PROMPT_MAX].replace("\0", "") if isinstance(prompt, str) else "",
            "started_at": _iso(started),
            "baseline": baseline.info(),
        },
    }
    ctx.state.save_session(session_id, pointer)
    _ensure_start(ctx, session_id, pointer)
    _emit_context(run_id)
    sys.stdout.flush()
    ctx.state.prune()


def _emit_context(run_id: str) -> None:
    print(
        json.dumps(
            {
                "hookSpecificOutput": {
                    "hookEventName": "UserPromptSubmit",
                    "additionalContext": CONTEXT_TEMPLATE.format(run_id=run_id),
                }
            }
        )
    )


def _on_tool(ctx: Context, payload: dict[str, Any], session_id: str, failed: bool) -> None:
    pointer = ctx.state.load_session(session_id)
    if pointer is None or pointer.get("finished"):
        return  # no prompt was observed for this session, so there is no baseline to compare to
    root = Path(pointer["root"])
    tool = str(payload.get("tool_name") or "unknown")[:100]
    tool_input = payload.get("tool_input")

    interrupted = (
        bool(payload.get("is_interrupt"))
        if failed
        else was_interrupted(payload.get("tool_response"))
    )
    command = bash_command(tool_input) if tool == "Bash" else None
    exit_code = exit_code_from_error(payload.get("error")) if failed else (0 if command else None)
    duration = payload.get("duration_ms")
    event = {
        "occurred_at": _iso(),
        "type": "tool",
        "tool_name": tool,
        "status": "interrupted" if interrupted else "failed" if failed else "ok",
        "summary": summarize_tool(root, tool, tool_input),
        "detail": {
            "exit_code": exit_code,
            "duration_ms": duration if isinstance(duration, int) and duration >= 0 else None,
            "test_run": bool(command and is_test_command(command)),
            "subagent": "agent_id" in payload,
        },
    }
    changes = None if tool in READ_ONLY_TOOLS else _take_snapshot(ctx, pointer)
    _deliver(ctx, session_id, pointer, "events", {"event": event, "changes": changes})


def _report_usage(ctx: Context, pointer: dict[str, Any], fallback_path: object) -> None:
    """Development-only: send this prompt's token usage (numbers only) to the API.

    Called only when the API asked for it, so with development metrics off no transcript is ever
    opened. Any failure is swallowed: metrics must never interfere with run monitoring.
    """
    try:
        from scriberun.monitor.usage import collect_usage  # lazy: keeps normal hooks light

        info = pointer.get("transcript") or {}
        usage = collect_usage(
            info.get("path") or fallback_path, info.get("offset"), pointer.get("prompt_id")
        )
        status = ctx.api.post(f"/api/monitor/runs/{pointer['run_id']}/usage", usage)
        _debug(f"usage sent (status={status}, completeness={usage['completeness']})")
    except Exception as exc:  # fail open
        _debug(f"usage error ({type(exc).__name__})")


def _finish(
    ctx: Context,
    session_id: str,
    pointer: dict[str, Any],
    state: str,
    reason: str | None,
    transcript_path: object = None,
) -> None:
    body = {
        "state": state,
        "reason": reason[:100] if reason else None,
        "finished_at": _iso(),
        "changes": _take_snapshot(ctx, pointer),
    }
    reply = _deliver(ctx, session_id, pointer, "finish", body)
    latest = ctx.state.load_session(session_id) or pointer
    latest["finished"] = True
    ctx.state.save_session(session_id, latest)
    ctx.state.delete_baseline(pointer["run_id"])
    if reply and reply.get("usage_requested") is True:
        _report_usage(ctx, pointer, transcript_path)
    ctx.state.prune()


def handle(payload: dict[str, Any], ctx: Context) -> None:
    event = payload.get("hook_event_name")
    session_id = safe_id(str(payload.get("session_id", "")))
    if event == "UserPromptSubmit":
        _on_prompt(ctx, payload, session_id)
    elif event in {"PostToolUse", "PostToolUseFailure"}:
        _on_tool(ctx, payload, session_id, failed=event == "PostToolUseFailure")
    elif event in {"Stop", "StopFailure", "SessionEnd"}:
        pointer = ctx.state.load_session(session_id)
        if pointer is not None and not pointer.get("finished"):
            path = payload.get("transcript_path")
            if event == "Stop":
                _finish(ctx, session_id, pointer, "stopped", None, path)
            elif event == "StopFailure":
                error = str(payload.get("error") or "error")
                _finish(ctx, session_id, pointer, "errored", error, path)
            else:
                _finish(ctx, session_id, pointer, "interrupted", "session ended", path)
        if event == "SessionEnd":
            ctx.state.delete_session(session_id)


def main() -> int:
    """Always returns 0: a monitoring failure must never interrupt the developer's session."""
    try:
        payload = json.loads(sys.stdin.read(MAX_INPUT_BYTES))
        if isinstance(payload, dict):
            handle(payload, Context(ApiClient(resolve_api_url()), StateDir()))
    except Exception as exc:  # fail open; log the type only, never content
        _debug(f"error ({type(exc).__name__})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
