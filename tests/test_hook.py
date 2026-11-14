"""The hook process: lifecycle handling, run correlation, privacy, and fail-open behaviour."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from conftest import fill_repo_path, real_payloads, write_file
from scriberun import hook
from scriberun.monitor.state import StateDir

SESSION = "11111111-1111-4111-8111-111111111111"


class FakeApi:
    """Records what the hook would POST; statuses can be scripted per path suffix."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.down = False
        self.scripted: dict[str, list[int]] = {}
        self.replies: dict[str, dict[str, Any]] = {}  # response objects by path suffix

    def post(self, path: str, body: dict[str, Any], timeout: float = 3.0) -> int | None:
        return self.post_json(path, body, timeout)[0]

    def post_json(
        self, path: str, body: dict[str, Any], timeout: float = 3.0
    ) -> tuple[int | None, dict[str, Any] | None]:
        self.calls.append((path, body))
        if self.down:
            return None, None
        suffix = path.rsplit("/", 1)[-1]
        queue = self.scripted.get(suffix)
        status = queue.pop(0) if queue else 200
        return status, (self.replies.get(suffix) if status == 200 else None) or {}

    def paths(self) -> list[str]:
        return [p.replace(f"/{self.run_id}", "/{id}") for p, _ in self.calls]

    @property
    def run_id(self) -> str:
        return next(b["run_id"] for p, b in self.calls if p == "/api/monitor/runs")

    def bodies(self, suffix: str) -> list[dict[str, Any]]:
        return [b for p, b in self.calls if p.endswith(suffix)]


@pytest.fixture
def api() -> FakeApi:
    return FakeApi()


@pytest.fixture
def ctx(api: FakeApi, state: StateDir) -> hook.Context:
    return hook.Context(api=api, state=state)  # type: ignore[arg-type]


@pytest.fixture(autouse=True)
def _project_dir(monkeypatch: pytest.MonkeyPatch, repo: Path) -> None:
    monkeypatch.setenv("CLAUDE_PROJECT_DIR", str(repo))


def captured(event: str, tool: str | None, repo: Path, nth: int = 0) -> dict[str, Any]:
    matches = [
        p
        for p in real_payloads()
        if p["hook_event_name"] == event and (tool is None or p.get("tool_name") == tool)
    ]
    return fill_repo_path(matches[nth], repo)


def prompt(repo: Path, prompt_id: str = "p-1", text: str = "add validation") -> dict[str, Any]:
    payload = captured("UserPromptSubmit", None, repo)
    payload.update(prompt_id=prompt_id, prompt=text, session_id=SESSION)
    return payload


def tool(repo: Path, event: str, name: str, nth: int = 0, **overrides: Any) -> dict[str, Any]:
    payload = captured(event, name, repo, nth)
    payload["session_id"] = SESSION
    payload.update(overrides)
    return payload


def context_run_id(capsys: pytest.CaptureFixture[str]) -> str:
    out = json.loads(capsys.readouterr().out)
    text = out["hookSpecificOutput"]["additionalContext"]
    assert out["hookSpecificOutput"]["hookEventName"] == "UserPromptSubmit"
    return text.split("Run id: ")[1].split(".")[0]


def test_prompt_creates_a_run_with_a_baseline_and_injects_its_id(
    repo: Path, ctx: hook.Context, api: FakeApi, capsys: pytest.CaptureFixture[str]
) -> None:
    hook.handle(prompt(repo), ctx)
    run_id = context_run_id(capsys)

    (start,) = api.bodies("/api/monitor/runs")
    assert start["run_id"] == run_id
    assert start["claude_session_id"] == SESSION and start["prompt_id"] == "p-1"
    assert start["prompt"] == "add validation"
    assert start["repository"] == {"path": str(repo), "name": repo.name}
    assert start["baseline"]["status"] == "complete" and start["baseline"]["tracked_files"] == 1
    assert ctx.state.load_baseline(run_id) is not None
    pointer = ctx.state.load_session(SESSION)
    assert pointer and pointer["run_id"] == run_id and pointer["finished"] is False


def test_context_tells_claude_to_report_only_when_it_changed_files(
    repo: Path, ctx: hook.Context, capsys: pytest.CaptureFixture[str]
) -> None:
    hook.handle(prompt(repo), ctx)
    text = json.loads(capsys.readouterr().out)["hookSpecificOutput"]["additionalContext"]
    assert "record_run" in text and "read-only" in text


def test_long_prompts_are_bounded(repo: Path, ctx: hook.Context, api: FakeApi) -> None:
    hook.handle(prompt(repo, text="x" * 9000 + "\x00"), ctx)
    body = api.bodies("/api/monitor/runs")[0]
    assert len(body["prompt"]) == hook.PROMPT_MAX and "\x00" not in body["prompt"]


def test_read_only_tool_posts_an_event_without_rescanning(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    hook.handle(prompt(repo), ctx)
    hook.handle(tool(repo, "PostToolUse", "Read"), ctx)
    (submission,) = api.bodies("/events")
    assert submission["changes"] is None
    assert submission["event"]["tool_name"] == "Read"
    assert submission["event"]["summary"] == "Read notes.txt"
    assert submission["event"]["status"] == "ok"


def test_edit_events_carry_the_files_changed_so_far(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    hook.handle(prompt(repo), ctx)
    write_file(repo, "greeter.py", "def greet(n):\n    return n\n")
    write_file(repo, "util.py", "x = 1\n")
    hook.handle(tool(repo, "PostToolUse", "Write", 0), ctx)

    (submission,) = api.bodies("/events")
    changes = {f["path"]: f for f in submission["changes"]["files"]}
    assert changes["greeter.py"]["change_type"] == "modified"
    assert changes["util.py"]["change_type"] == "added"
    assert submission["changes"]["total_changed"] == 2
    assert submission["event"]["summary"] == "Write greeter.py"


def test_failed_commands_record_the_exit_code(repo: Path, ctx: hook.Context, api: FakeApi) -> None:
    hook.handle(prompt(repo), ctx)
    hook.handle(tool(repo, "PostToolUseFailure", "Bash", 1), ctx)  # the real "Exit code 3" capture
    (submission,) = api.bodies("/events")
    event = submission["event"]
    assert event["status"] == "failed" and event["detail"]["exit_code"] == 3
    assert event["tool_name"] == "Bash" and event["summary"].startswith("$ python3 -c")


def test_successful_commands_record_exit_zero_and_test_runs_are_labelled(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    hook.handle(prompt(repo), ctx)
    payload = tool(repo, "PostToolUse", "Bash", 0)
    payload["tool_input"] = {"command": "uv run pytest -q", "description": "tests"}
    hook.handle(payload, ctx)
    detail = api.bodies("/events")[0]["event"]["detail"]
    assert detail["exit_code"] == 0 and detail["test_run"] is True and detail["subagent"] is False


def test_interrupted_tool_calls_are_marked(repo: Path, ctx: hook.Context, api: FakeApi) -> None:
    hook.handle(prompt(repo), ctx)
    hook.handle(tool(repo, "PostToolUseFailure", "Bash", 0, is_interrupt=True), ctx)
    assert api.bodies("/events")[0]["event"]["status"] == "interrupted"


def test_subagent_tool_calls_are_flagged(repo: Path, ctx: hook.Context, api: FakeApi) -> None:
    hook.handle(prompt(repo), ctx)
    hook.handle(tool(repo, "PostToolUse", "Read", 0, agent_id="agent-1", agent_type="Explore"), ctx)
    assert api.bodies("/events")[0]["event"]["detail"]["subagent"] is True


def test_posted_events_never_contain_file_contents_or_command_output(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    hook.handle(prompt(repo), ctx)
    read = tool(repo, "PostToolUse", "Read")
    read["tool_response"]["file"]["content"] = "LEAK_FILE_CONTENT"
    bash = tool(repo, "PostToolUse", "Bash", 0)
    bash["tool_response"] = {"stdout": "LEAK_STDOUT", "stderr": "LEAK_STDERR", "interrupted": False}
    write = tool(repo, "PostToolUse", "Write", 0)
    write["tool_input"]["content"] = "LEAK_WRITE_CONTENT"
    for payload in (read, bash, write):
        hook.handle(payload, ctx)
    events = json.dumps([b["event"] for b in api.bodies("/events")])
    for leaked in ("LEAK_FILE_CONTENT", "LEAK_STDOUT", "LEAK_STDERR", "LEAK_WRITE_CONTENT"):
        assert leaked not in events


def test_secrets_in_commands_are_redacted_before_leaving_the_process(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    hook.handle(prompt(repo), ctx)
    payload = tool(repo, "PostToolUse", "Bash", 0)
    payload["tool_input"] = {"command": "API_TOKEN=abc123secret ./deploy.sh"}
    hook.handle(payload, ctx)
    assert "abc123secret" not in json.dumps(api.calls[-1][1])


def test_sensitive_file_changes_are_reported_without_a_diff(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    write_file(repo, ".env", "TOKEN=old\n")
    hook.handle(prompt(repo), ctx)
    write_file(repo, ".env", "TOKEN=new-secret-value\n")
    hook.handle(tool(repo, "PostToolUse", "Write", 0), ctx)
    (file,) = api.bodies("/events")[0]["changes"]["files"]
    assert file["path"] == ".env" and file["content"] == "sensitive" and file["diff"] is None
    assert "new-secret-value" not in json.dumps(api.calls)


def test_stop_finishes_the_run_with_a_final_snapshot_and_removes_the_baseline(
    repo: Path, ctx: hook.Context, api: FakeApi, capsys: pytest.CaptureFixture[str]
) -> None:
    hook.handle(prompt(repo), ctx)
    run_id = context_run_id(capsys)
    write_file(repo, "greeter.py", "changed\n")
    hook.handle(captured("Stop", None, repo) | {"session_id": SESSION}, ctx)

    (finish,) = api.bodies("/finish")
    assert finish["state"] == "stopped" and finish["reason"] is None
    assert [f["path"] for f in finish["changes"]["files"]] == ["greeter.py"]
    assert ctx.state.load_baseline(run_id) is None, "baseline copies must not outlive the run"
    pointer = ctx.state.load_session(SESSION)
    assert pointer and pointer["finished"] is True

    api.calls.clear()
    hook.handle(tool(repo, "PostToolUse", "Read"), ctx)
    assert api.calls == [], "events after Stop belong to no run"


def test_a_new_prompt_closes_an_unfinished_run_as_interrupted(
    repo: Path, ctx: hook.Context, api: FakeApi, capsys: pytest.CaptureFixture[str]
) -> None:
    hook.handle(prompt(repo, "p-1"), ctx)
    first = context_run_id(capsys)
    write_file(repo, "greeter.py", "half done\n")
    hook.handle(prompt(repo, "p-2"), ctx)  # the user pressed Esc: Stop never fired
    second = context_run_id(capsys)

    assert first != second
    (finish,) = api.bodies("/finish")
    assert finish["state"] == "interrupted" and "superseded" in finish["reason"]
    assert [f["path"] for f in finish["changes"]["files"]] == ["greeter.py"]
    assert [b["run_id"] for b in api.bodies("/api/monitor/runs")] == [first, second]


def test_the_second_run_does_not_inherit_the_first_runs_changes(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    hook.handle(prompt(repo, "p-1"), ctx)
    write_file(repo, "greeter.py", "first run edit\n")
    hook.handle(captured("Stop", None, repo) | {"session_id": SESSION}, ctx)
    hook.handle(prompt(repo, "p-2"), ctx)
    hook.handle(tool(repo, "PostToolUse", "Write", 0), ctx)
    second_event = api.bodies("/events")[-1]
    assert second_event["changes"]["files"] == [], "first run's edit is part of run 2's baseline"


def test_the_same_prompt_delivered_twice_keeps_one_run(
    repo: Path, ctx: hook.Context, api: FakeApi, capsys: pytest.CaptureFixture[str]
) -> None:
    hook.handle(prompt(repo, "p-1"), ctx)
    first = context_run_id(capsys)
    hook.handle(prompt(repo, "p-1"), ctx)
    assert context_run_id(capsys) == first
    assert len(api.bodies("/api/monitor/runs")) == 1


def test_tool_events_without_an_observed_prompt_are_ignored(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    hook.handle(tool(repo, "PostToolUse", "Write", 0), ctx)
    hook.handle(captured("Stop", None, repo) | {"session_id": SESSION}, ctx)
    assert api.calls == []


def test_session_end_closes_an_active_run_and_forgets_the_session(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    hook.handle(prompt(repo), ctx)
    hook.handle(captured("SessionEnd", None, repo) | {"session_id": SESSION}, ctx)
    assert api.bodies("/finish")[0]["state"] == "interrupted"
    assert ctx.state.load_session(SESSION) is None


def test_session_end_after_stop_sends_nothing_more(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    hook.handle(prompt(repo), ctx)
    hook.handle(captured("Stop", None, repo) | {"session_id": SESSION}, ctx)
    api.calls.clear()
    hook.handle(captured("SessionEnd", None, repo) | {"session_id": SESSION}, ctx)
    assert api.calls == [] and ctx.state.load_session(SESSION) is None


def test_stop_failure_marks_the_run_errored(repo: Path, ctx: hook.Context, api: FakeApi) -> None:
    hook.handle(prompt(repo), ctx)
    failure = {"hook_event_name": "StopFailure", "session_id": SESSION, "error": "rate_limit"}
    hook.handle(failure, ctx)
    finish = api.bodies("/finish")[0]
    assert (finish["state"], finish["reason"]) == ("errored", "rate_limit")


def test_run_start_is_retried_after_an_api_outage(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    api.down = True
    hook.handle(prompt(repo), ctx)  # API down: the run was never created server-side
    assert ctx.state.load_session(SESSION)["start_delivered"] is False  # type: ignore[index]

    api.down = False
    api.calls.clear()
    write_file(repo, "greeter.py", "edited during the outage\n")
    hook.handle(tool(repo, "PostToolUse", "Write", 0), ctx)
    assert api.paths() == ["/api/monitor/runs", "/api/monitor/runs/{id}/events"]
    # The snapshot is complete, so the file change survived the outage.
    assert api.bodies("/events")[0]["changes"]["files"][0]["path"] == "greeter.py"
    assert ctx.state.load_session(SESSION)["start_delivered"] is True  # type: ignore[index]


def test_an_unknown_run_on_the_server_is_recreated(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    hook.handle(prompt(repo), ctx)
    api.calls.clear()
    api.scripted["events"] = [404, 200]  # e.g. the database was reset
    hook.handle(tool(repo, "PostToolUse", "Read"), ctx)
    assert api.paths() == [
        "/api/monitor/runs/{id}/events",
        "/api/monitor/runs",
        "/api/monitor/runs/{id}/events",
    ]


def test_captured_real_session_replays_without_errors(
    repo: Path, ctx: hook.Context, api: FakeApi
) -> None:
    """Every payload shape captured from real Claude Code sessions is handled."""
    payloads = [fill_repo_path(p, repo) for p in real_payloads()]
    order = {"UserPromptSubmit": 0, "PostToolUse": 1, "PostToolUseFailure": 1, "Stop": 2}
    for payload in sorted(payloads, key=lambda p: order.get(p["hook_event_name"], 3)):
        hook.handle(payload, ctx)
    assert len(api.bodies("/api/monitor/runs")) == 1
    kinds = [b["event"]["tool_name"] for b in api.bodies("/events")]
    assert sorted(kinds) == ["Bash", "Bash", "Bash", "Read", "Write"]
    assert len(api.bodies("/finish")) == 1


def test_unsafe_session_ids_are_rejected(repo: Path, ctx: hook.Context, api: FakeApi) -> None:
    with pytest.raises(ValueError):
        hook.handle(prompt(repo) | {"session_id": "../../etc/passwd"}, ctx)
    assert api.calls == []


# -- the real process: fail-open guarantees -------------------------------------------------------


def run_hook(
    stdin: str, home: Path, env: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    full_env = {
        **os.environ,
        "SCRIBERUN_HOME": str(home),
        "SCRIBERUN_API_URL": "http://127.0.0.1:1",  # nothing listens here
        **(env or {}),
    }
    return subprocess.run(  # noqa: S603
        [sys.executable, "-m", "scriberun.hook"],
        input=stdin,
        capture_output=True,
        text=True,
        env=full_env,
        timeout=30,
        check=False,
    )


@pytest.mark.parametrize(
    "stdin", ["", "not json", "[]", "null", '{"hook_event_name": "Mystery"}', '{"session_id": 5}']
)
def test_malformed_input_exits_zero_silently(stdin: str, tmp_path: Path) -> None:
    result = run_hook(stdin, tmp_path / "home")
    assert result.returncode == 0 and result.stdout == ""


def test_unreachable_api_never_blocks_the_prompt_and_still_injects_the_run_id(
    repo: Path, tmp_path: Path
) -> None:
    payload = json.dumps(prompt(repo))
    result = run_hook(payload, tmp_path / "home", {"CLAUDE_PROJECT_DIR": str(repo)})
    assert result.returncode == 0
    context = json.loads(result.stdout)["hookSpecificOutput"]["additionalContext"]
    assert "Run id:" in context
    assert result.stderr == ""  # quiet unless SCRIBERUN_HOOK_DEBUG is set


def test_non_loopback_api_url_is_refused_and_nothing_is_sent(repo: Path, tmp_path: Path) -> None:
    result = run_hook(
        json.dumps(prompt(repo)),
        tmp_path / "home",
        {"SCRIBERUN_API_URL": "http://example.com", "CLAUDE_PROJECT_DIR": str(repo)},
    )
    assert result.returncode == 0 and result.stdout == ""
    assert not (tmp_path / "home").exists(), "no state is created when the URL is refused"


def test_path_traversal_in_session_id_creates_nothing_outside_the_state_dir(
    repo: Path, tmp_path: Path
) -> None:
    home = tmp_path / "home"
    result = run_hook(json.dumps(prompt(repo) | {"session_id": "../../escape"}), home)
    assert result.returncode == 0
    assert not (tmp_path / "escape.json").exists()
    assert not any(p.name.startswith("escape") for p in tmp_path.parent.glob("escape*"))


def test_debug_mode_logs_the_error_type_only(repo: Path, tmp_path: Path) -> None:
    result = run_hook("not json", tmp_path / "home", {"SCRIBERUN_HOOK_DEBUG": "1"})
    assert result.returncode == 0
    assert "JSONDecodeError" in result.stderr and "not json" not in result.stderr
