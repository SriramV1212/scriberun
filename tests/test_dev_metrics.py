"""Development-only token metrics: gating in the API and the hook's never-interfere guarantees."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient

from conftest import fill_repo_path, real_payloads, write_file
from scriberun import hook
from scriberun.api.app import create_app
from scriberun.api.config import Settings
from scriberun.monitor import usage as usage_module
from scriberun.monitor.state import StateDir
from test_hook import FakeApi, captured, prompt
from test_monitor_api import begin, file_change, finish, post_events, snapshot
from test_usage import TEXT, assistant, tool_use, user, write

SESSION = "11111111-1111-4111-8111-111111111111"
HOSTS = ("localhost", "127.0.0.1", "testserver")


def usage_body(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "measured_at": "2026-11-14T10:00:00Z",
        "completeness": "complete",
        "notes": [],
        "tokens": {"input": 12, "output": 3_400, "cache_creation": 2_000, "cache_read": 150_000},
        "model_turns": 7,
        "models": ["claude-sonnet-5-5"],
        "report": {
            "calls": 1,
            "input_chars": 9_000,
            "estimated_tokens": 2_250,
            "message_output_tokens": 3_000,
        },
    }
    body.update(overrides)
    return body


@pytest.fixture
def client(clean_db: str) -> Iterator[TestClient]:
    """Default configuration: development metrics OFF."""
    with TestClient(create_app(Settings(database_url=clean_db, allowed_hosts=HOSTS))) as c:
        yield c


@pytest.fixture
def dev_client(clean_db: str) -> Iterator[TestClient]:
    with TestClient(
        create_app(Settings(database_url=clean_db, allowed_hosts=HOSTS, dev_metrics=True))
    ) as c:
        yield c


def coding_run(client: TestClient) -> str:
    run_id = begin(client)
    post_events(client, run_id, changes=snapshot([file_change()]))
    return run_id


# -- API: disabled by default --------------------------------------------------------------------------


def test_the_setting_is_off_unless_explicitly_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SCRIBERUN_DEV_METRICS", raising=False)
    assert Settings.from_env().dev_metrics is False
    for value, expected in (
        ("1", True),
        ("true", True),
        ("YES", True),
        ("0", False),
        ("", False),
        ("nope", False),
    ):
        monkeypatch.setenv("SCRIBERUN_DEV_METRICS", value)
        assert Settings.from_env().dev_metrics is expected, value


@pytest.mark.parametrize(
    "body", [usage_body(), {}, {"anything": "at all"}, usage_body(completeness="bogus")]
)
def test_with_metrics_off_the_usage_endpoint_does_not_exist(
    client: TestClient, body: dict[str, Any]
) -> None:
    """Not even a validation error: the route is not registered, so every body gets the same 404."""
    run_id = coding_run(client)
    response = client.post(f"/api/monitor/runs/{run_id}/usage", json=body)
    assert response.status_code == 404 and response.json() == {"detail": "Not Found"}


def test_with_metrics_off_and_the_dashboard_served_the_endpoint_is_still_absent(
    clean_db: str, tmp_path: Path
) -> None:
    (tmp_path / "index.html").write_text("<html></html>")
    settings = Settings(database_url=clean_db, allowed_hosts=HOSTS, static_dir=tmp_path)
    with TestClient(create_app(settings)) as spa_client:
        run_id = coding_run(spa_client)
        response = spa_client.post(f"/api/monitor/runs/{run_id}/usage", json=usage_body())
        assert response.status_code in {404, 405}, (
            "no usage handler exists, only the static catch-all"
        )
        assert spa_client.get(f"/api/runs/{run_id}").json()["usage"] is None


def test_with_metrics_off_the_hook_is_never_asked_for_usage(client: TestClient) -> None:
    run_id = coding_run(client)
    assert finish(client, run_id).json()["usage_requested"] is False


def test_with_metrics_off_nothing_about_usage_is_exposed(client: TestClient, clean_db: str) -> None:
    run_id = coding_run(client)
    # Even if a row somehow holds usage (e.g. metrics were enabled earlier), it stays hidden.
    with psycopg.connect(clean_db, autocommit=True) as conn:
        conn.execute("UPDATE runs SET usage = %s WHERE id = %s", (json.dumps(usage_body()), run_id))
    detail = client.get(f"/api/runs/{run_id}").json()
    assert detail["dev_metrics"] is False and detail["usage"] is None
    assert "usage" not in client.get("/api/runs").json()[0]


def test_normal_responses_only_gain_inert_fields(client: TestClient) -> None:
    """Existing consumers see the same data; the new fields are false/null."""
    run_id = coding_run(client)
    detail = client.get(f"/api/runs/{run_id}").json()
    assert detail["state"] == "running" and detail["files_changed"] == 1
    assert (detail["dev_metrics"], detail["usage"]) == (False, None)


# -- API: enabled --------------------------------------------------------------------------------------


def test_a_kept_run_asks_for_usage_and_a_discarded_one_does_not(dev_client: TestClient) -> None:
    kept = coding_run(dev_client)
    assert finish(dev_client, kept).json() == {
        "run_id": kept,
        "status": "finished",
        "usage_requested": True,
    }
    read_only = begin(dev_client, claude_session_id="other-session")
    discarded = finish(dev_client, read_only).json()
    assert discarded["status"] == "discarded" and discarded["usage_requested"] is False


def test_usage_is_stored_and_shown_on_the_run(dev_client: TestClient) -> None:
    run_id = coding_run(dev_client)
    finish(dev_client, run_id)
    assert (
        dev_client.post(f"/api/monitor/runs/{run_id}/usage", json=usage_body()).status_code == 200
    )
    detail = dev_client.get(f"/api/runs/{run_id}").json()
    assert detail["dev_metrics"] is True
    assert detail["usage"]["tokens"] == {
        "input": 12,
        "output": 3_400,
        "cache_creation": 2_000,
        "cache_read": 150_000,
    }
    assert detail["usage"]["report"]["estimated_tokens"] == 2_250
    assert detail["usage"]["completeness"] == "complete" and detail["usage"]["model_turns"] == 7


def test_usage_is_replaced_not_accumulated(dev_client: TestClient) -> None:
    run_id = coding_run(dev_client)
    dev_client.post(f"/api/monitor/runs/{run_id}/usage", json=usage_body())
    newer = usage_body(
        tokens={"input": 1, "output": 2, "cache_creation": 3, "cache_read": 4},
        notes=["subagents_used"],
        completeness="partial",
    )
    dev_client.post(f"/api/monitor/runs/{run_id}/usage", json=newer)
    usage = dev_client.get(f"/api/runs/{run_id}").json()["usage"]
    assert usage["tokens"]["output"] == 2 and usage["notes"] == ["subagents_used"]


def test_a_run_without_usage_reports_metrics_enabled_but_no_figures(dev_client: TestClient) -> None:
    run_id = coding_run(dev_client)
    detail = dev_client.get(f"/api/runs/{run_id}").json()
    assert detail["dev_metrics"] is True and detail["usage"] is None


def test_usage_for_an_unknown_run_is_404(dev_client: TestClient) -> None:
    missing = "00000000-0000-4000-8000-000000000000"
    assert (
        dev_client.post(f"/api/monitor/runs/{missing}/usage", json=usage_body()).status_code == 404
    )


@pytest.mark.parametrize(
    "mutation",
    [
        {"tokens": {"input": -1, "output": 0, "cache_creation": 0, "cache_read": 0}},
        {"tokens": {"input": 1, "output": 0, "cache_creation": 0}},
        {"tokens": {"input": 1, "output": 0, "cache_creation": 0, "cache_read": 0, "cost_usd": 1}},
        {"completeness": "fine"},
        {"notes": ["made_up_note"]},
        {"models": ["a", "b", "c", "d", "e", "f"]},
        {"models": ["bad\u0000name"]},
        {"measured_at": "2026-11-14T10:00:00"},
        {
            "report": {
                "calls": 0,
                "input_chars": 1,
                "estimated_tokens": 1,
                "message_output_tokens": 1,
            }
        },
        {"content": "conversation text"},
    ],
)
def test_invalid_usage_is_rejected(dev_client: TestClient, mutation: dict[str, Any]) -> None:
    run_id = coding_run(dev_client)
    response = dev_client.post(f"/api/monitor/runs/{run_id}/usage", json=usage_body(**mutation))
    assert response.status_code == 422
    assert "conversation text" not in response.text, "errors must not echo submitted input"


def test_the_usage_endpoint_keeps_the_loopback_protections(dev_client: TestClient) -> None:
    run_id = coding_run(dev_client)
    url = f"/api/monitor/runs/{run_id}/usage"
    assert (
        dev_client.post(url, json=usage_body(), headers={"host": "evil.example"}).status_code == 400
    )
    plain = dev_client.post(
        url, content=json.dumps(usage_body()), headers={"content-type": "text/plain"}
    )
    assert plain.status_code == 422


# -- the hook ------------------------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _project_dir(monkeypatch: pytest.MonkeyPatch, repo: Path) -> None:
    monkeypatch.setenv("CLAUDE_PROJECT_DIR", str(repo))


@pytest.fixture
def api() -> FakeApi:
    return FakeApi()


@pytest.fixture
def ctx(api: FakeApi, state: StateDir) -> hook.Context:
    return hook.Context(api=api, state=state)  # type: ignore[arg-type]


def with_transcript(payload: dict[str, Any], path: Path) -> dict[str, Any]:
    return {**payload, "transcript_path": str(path), "session_id": SESSION}


def stop(repo: Path, path: Path) -> dict[str, Any]:
    return with_transcript(captured("Stop", None, repo), path)


def test_the_hook_sends_only_this_prompts_numbers_when_asked(
    repo: Path, ctx: hook.Context, api: FakeApi, tmp_path: Path
) -> None:
    transcript = write(
        tmp_path / "s.jsonl",
        [user(pid="old", text="SECRET earlier prompt"), *assistant("old-1", out=999)],
    )
    hook.handle(with_transcript(prompt(repo, "p-1", "SECRET new prompt"), transcript), ctx)
    with open(transcript, "a") as handle:  # Claude works: lines are appended during the prompt
        for line in [
            *assistant("m1", out=40, inp=2, cc=10, cr=500),
            *assistant(
                "m2",
                out=60,
                blocks=[tool_use("mcp__scriberun__record_run", {"summary": "SECRET report"}), TEXT],
            ),
        ]:
            handle.write(json.dumps(line) + "\n")
    write_file(repo, "greeter.py", "changed\n")
    api.replies["finish"] = {"usage_requested": True}
    hook.handle(stop(repo, transcript), ctx)

    (sent,) = api.bodies("/usage")
    # m1 = (2, 40, 10, 500); m2 uses the builder defaults (3, 60, 100, 1000)
    assert sent["tokens"] == {"input": 5, "output": 100, "cache_creation": 110, "cache_read": 1500}
    assert sent["model_turns"] == 2 and sent["completeness"] == "complete" and sent["notes"] == []
    assert sent["report"]["calls"] == 1 and sent["report"]["message_output_tokens"] == 60
    # The run-start body carries the prompt by design (Phase 2); nothing else may carry content,
    # and the usage call in particular is numbers only.
    later = [body for path, body in api.calls if path != "/api/monitor/runs"]
    assert "SECRET" not in json.dumps(later), "usage and event calls must not carry content"
    assert "SECRET" not in json.dumps(sent)
    assert api.paths()[-2:] == ["/api/monitor/runs/{id}/finish", "/api/monitor/runs/{id}/usage"]


def test_without_a_request_no_transcript_is_ever_opened(
    repo: Path, ctx: hook.Context, api: FakeApi, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    analysed: list[object] = []

    def spy(path: object, *_: Any, **__: Any) -> dict[str, Any]:
        analysed.append(path)  # recorded, not raised: the hook (rightly) swallows exceptions
        return usage_module._unavailable("transcript_unavailable")

    monkeypatch.setattr(usage_module, "collect_usage", spy)
    transcript = write(tmp_path / "s.jsonl", [user(), *assistant("m1", 5)])
    hook.handle(with_transcript(prompt(repo), transcript), ctx)
    write_file(repo, "greeter.py", "changed\n")
    hook.handle(stop(repo, transcript), ctx)  # no "usage_requested" in the reply
    api.replies["finish"] = {"usage_requested": False}
    hook.handle(with_transcript(prompt(repo, "p-2"), transcript), ctx)
    hook.handle(stop(repo, transcript), ctx)
    assert analysed == [] and api.bodies("/usage") == []

    # Control: the same spy does see a call once usage is requested.
    api.replies["finish"] = {"usage_requested": True}
    hook.handle(with_transcript(prompt(repo, "p-3"), transcript), ctx)
    write_file(repo, "greeter.py", "changed again\n")
    hook.handle(stop(repo, transcript), ctx)
    assert len(analysed) == 1


def test_a_new_session_whose_transcript_does_not_exist_yet_is_measured_from_byte_zero(
    repo: Path, ctx: hook.Context, api: FakeApi, tmp_path: Path
) -> None:
    transcript = tmp_path / "brand-new.jsonl"  # created by Claude Code only after the prompt hook
    hook.handle(with_transcript(prompt(repo), transcript), ctx)
    assert ctx.state.load_session(SESSION)["transcript"]["offset"] == 0  # type: ignore[index]
    write(transcript, [user(), *assistant("m1", out=21)])
    write_file(repo, "greeter.py", "changed\n")
    api.replies["finish"] = {"usage_requested": True}
    hook.handle(stop(repo, transcript), ctx)
    sent = api.bodies("/usage")[0]
    assert sent["tokens"]["output"] == 21 and sent["completeness"] == "complete"


def test_an_unavailable_transcript_is_reported_as_such(
    repo: Path, ctx: hook.Context, api: FakeApi, tmp_path: Path
) -> None:
    hook.handle(prompt(repo), ctx)  # payload without a transcript path
    write_file(repo, "greeter.py", "changed\n")
    api.replies["finish"] = {"usage_requested": True}
    hook.handle(captured("Stop", None, repo) | {"session_id": SESSION}, ctx)
    sent = api.bodies("/usage")[0]
    assert sent["completeness"] == "unavailable" and sent["notes"] == ["transcript_unavailable"]


def test_a_run_closed_by_a_new_prompt_still_gets_its_usage(
    repo: Path, ctx: hook.Context, api: FakeApi, tmp_path: Path
) -> None:
    transcript = write(tmp_path / "s.jsonl", [user(pid="p-1")])
    hook.handle(with_transcript(prompt(repo, "p-1"), transcript), ctx)
    with open(transcript, "a") as handle:
        handle.write(json.dumps(assistant("m1", out=17)[0]) + "\n")
    write_file(repo, "greeter.py", "half done\n")
    api.replies["finish"] = {"usage_requested": True}
    hook.handle(with_transcript(prompt(repo, "p-2"), transcript), ctx)  # Esc, then a new prompt
    assert api.bodies("/usage")[0]["tokens"]["output"] == 17


@pytest.mark.parametrize("failure", ["collector_raises", "api_rejects", "api_down", "bad_path"])
def test_metrics_failures_never_interfere_with_run_monitoring(
    failure: str,
    repo: Path,
    ctx: hook.Context,
    api: FakeApi,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    transcript = write(tmp_path / "s.jsonl", [user(), *assistant("m1", 5)])
    hook.handle(with_transcript(prompt(repo), transcript), ctx)
    write_file(repo, "greeter.py", "changed\n")
    api.replies["finish"] = {"usage_requested": True}
    if failure == "collector_raises":
        monkeypatch.setattr(usage_module, "collect_usage", lambda *a, **k: 1 / 0)
    elif failure == "api_rejects":
        api.scripted["usage"] = [500]
    elif failure == "api_down":
        monkeypatch.setattr(api, "post", lambda *a, **k: None)
    else:
        ctx.state.save_session(
            SESSION, {**ctx.state.load_session(SESSION), "transcript": {"path": 5, "offset": "x"}}
        )  # type: ignore[dict-item]
    hook.handle(stop(repo, transcript), ctx)  # must not raise

    pointer = ctx.state.load_session(SESSION)
    assert pointer is not None and pointer["finished"] is True
    assert ctx.state.load_baseline(pointer["run_id"]) is None, (
        "run closed normally despite the failure"
    )
    assert api.bodies("/finish")[0]["state"] == "stopped"


def test_the_real_hook_process_posts_usage_only_to_a_metrics_enabled_api(
    live_api_dev: str, live_api: str, repo: Path, tmp_path: Path
) -> None:
    """Real hook processes, real API (once with metrics on, once off), real transcript file."""
    transcript = tmp_path / "session.jsonl"
    results: dict[str, Any] = {}
    seen: list[dict[str, Any]] = []  # both APIs share one database, so track runs already seen
    for label, api_url in (("on", live_api_dev), ("off", live_api)):
        env = {
            **os.environ,
            "SCRIBERUN_API_URL": api_url,
            "SCRIBERUN_HOME": str(tmp_path / f"home-{label}"),
            "CLAUDE_PROJECT_DIR": str(repo),
        }

        def fire(payload: dict[str, Any], env: dict[str, str] = env, label: str = label) -> str:
            raw = json.dumps(
                fill_repo_path(payload, repo)
                | {"session_id": f"s-{label}", "transcript_path": str(transcript)}
            )
            done = subprocess.run(
                [sys.executable, "-m", "scriberun.hook"],
                input=raw,
                capture_output=True,
                text=True,
                env=env,
                timeout=60,
                check=False,
            )
            assert done.returncode == 0 and done.stderr == ""
            return done.stdout

        write(transcript, [user(pid="earlier"), *assistant(f"before-{label}", out=777)])
        start = next(p for p in real_payloads() if p["hook_event_name"] == "UserPromptSubmit")
        fire(start | {"prompt_id": f"pid-{label}"})
        with open(transcript, "a") as handle:
            for line in [
                user(pid=f"pid-{label}"),
                *assistant(f"m-{label}", out=42, blocks=[tool_use("record_run", {"a": "b"}), TEXT]),
            ]:
                handle.write(json.dumps(line) + "\n")
        write_file(repo, f"{label}.txt", "work\n")
        fire(next(p for p in real_payloads() if p["hook_event_name"] == "Stop"))
        known = {r["run_id"] for r in seen}
        (run,) = [r for r in httpx.get(f"{api_url}/api/runs").json() if r["run_id"] not in known]
        seen.append(run)
        results[label] = httpx.get(f"{api_url}/api/runs/{run['run_id']}").json()

    assert results["on"]["dev_metrics"] is True
    assert results["on"]["usage"]["tokens"]["output"] == 42, "only this prompt's message is counted"
    assert results["on"]["usage"]["report"]["calls"] == 1
    assert results["off"]["dev_metrics"] is False and results["off"]["usage"] is None
