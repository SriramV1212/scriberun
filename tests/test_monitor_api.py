"""Hook-observed runs through the API and PostgreSQL: ingestion, visibility, correlation."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient

from conftest import make_submission
from scriberun.api import db
from scriberun.api.app import create_app
from scriberun.api.config import Settings

REPO = {"path": "/work/sample-repo", "name": "sample-repo"}


@pytest.fixture
def client(clean_db: str) -> Iterator[TestClient]:
    settings = Settings(
        database_url=clean_db,
        allowed_hosts=("localhost", "127.0.0.1", "testserver"),
        max_body_bytes=64 * 1024,
        max_monitor_body_bytes=512 * 1024,
    )
    with TestClient(create_app(settings)) as c:
        yield c


def now(offset: float = 0) -> str:
    return (datetime.now(UTC) + timedelta(seconds=offset)).isoformat()


def start_body(run_id: str | uuid.UUID | None = None, **overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "run_id": str(run_id or uuid.uuid4()),
        "repository": REPO,
        "claude_session_id": "sess-1",
        "prompt_id": "prompt-1",
        "prompt": "Add validation to greet()",
        "started_at": now(),
        "baseline": {"status": "complete", "tracked_files": 3, "skipped": {"binary": 1}},
    }
    body.update(overrides)
    return body


def file_change(path: str = "greeter.py", **overrides: Any) -> dict[str, Any]:
    change: dict[str, Any] = {
        "path": path,
        "change_type": "modified",
        "content": "text",
        "diff": f"--- a/{path}\n+++ b/{path}\n@@ -1 +1,2 @@\n x\n+y\n",
        "additions": 1,
        "deletions": 0,
        "diff_truncated": False,
    }
    change.update(overrides)
    return change


def snapshot(files: list[dict[str, Any]], taken_at: str | None = None, **kw: Any) -> dict[str, Any]:
    return {
        "taken_at": taken_at or now(),
        "files": files,
        "total_changed": kw.pop("total_changed", len(files)),
        "truncated": kw.pop("truncated", False),
    }


def event(tool: str = "Edit", summary: str = "Edit greeter.py", **overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "occurred_at": now(),
        "type": "tool",
        "tool_name": tool,
        "status": "ok",
        "summary": summary,
        "detail": {"exit_code": None, "duration_ms": 12, "test_run": False, "subagent": False},
    }
    body.update(overrides)
    return body


def begin(client: TestClient, **overrides: Any) -> str:
    body = start_body(**overrides)
    assert client.post("/api/monitor/runs", json=body).status_code == 200
    return str(body["run_id"])


def post_events(client: TestClient, run_id: str, **body: Any) -> Any:
    return client.post(f"/api/monitor/runs/{run_id}/events", json=body)


def finish(client: TestClient, run_id: str, state: str = "stopped", **body: Any) -> Any:
    payload = {"state": state, "finished_at": now(), **body}
    return client.post(f"/api/monitor/runs/{run_id}/finish", json=payload)


def listed_ids(client: TestClient) -> list[str]:
    return [r["run_id"] for r in client.get("/api/runs").json()]


# -- start ----------------------------------------------------------------------------------------


def test_start_creates_a_running_run_with_session_prompt_and_baseline(client: TestClient) -> None:
    run_id = begin(client)
    detail = client.get(f"/api/runs/{run_id}").json()
    assert detail["state"] == "running" and detail["report"] is None
    assert detail["prompt"] == "Add validation to greet()" and detail["prompt_id"] == "prompt-1"
    assert detail["claude_session_id"] == "sess-1" and detail["session_id"]
    assert detail["baseline"]["status"] == "complete" and detail["baseline"]["tracked_files"] == 3
    assert detail["baseline"]["skipped"]["binary"] == 1
    assert detail["code_changed"] is False and detail["files_changed"] == 0


def test_list_carries_a_bounded_prompt_excerpt(client: TestClient) -> None:
    run_id = begin(client, prompt="p" * 1000)
    post_events(client, run_id, changes=snapshot([file_change()]))
    (summary,) = client.get("/api/runs").json()
    assert summary["prompt_excerpt"] == "p" * 300
    assert "prompt" not in summary, "the list never carries the full prompt"
    assert client.get(f"/api/runs/{run_id}").json()["prompt"] == "p" * 1000


def test_start_is_idempotent(client: TestClient) -> None:
    body = start_body()
    assert client.post("/api/monitor/runs", json=body).json()["status"] == "created"
    assert client.post("/api/monitor/runs", json=body).json()["status"] == "exists"


def test_prompts_in_one_session_share_the_session(client: TestClient) -> None:
    a, b = begin(client, prompt_id="p1"), begin(client, prompt_id="p2")
    assert (
        client.get(f"/api/runs/{a}").json()["session_id"]
        == client.get(f"/api/runs/{b}").json()["session_id"]
    )
    other = begin(client, claude_session_id="sess-2")
    assert (
        client.get(f"/api/runs/{other}").json()["session_id"]
        != client.get(f"/api/runs/{a}").json()["session_id"]
    )


def test_start_for_a_run_in_another_repository_conflicts(client: TestClient) -> None:
    run_id = begin(client)
    other = start_body(run_id, repository={"path": "/elsewhere", "name": "elsewhere"})
    assert client.post("/api/monitor/runs", json=other).status_code == 409


@pytest.mark.parametrize(
    "mutation",
    [
        {"claude_session_id": "../etc"},
        {"claude_session_id": ""},
        {"prompt": "x" * 4001},
        {"prompt": "bad\u0000nul"},
        {"baseline": {"status": "great", "tracked_files": 1}},
        {"baseline": {"status": "complete", "tracked_files": -1}},
        {"started_at": "2026-01-01T00:00:00"},  # no timezone
        {"extra_field": 1},
    ],
)
def test_invalid_starts_are_rejected(client: TestClient, mutation: dict[str, Any]) -> None:
    response = client.post("/api/monitor/runs", json=start_body(**mutation))
    assert response.status_code == 422
    assert "bad" not in response.text, "validation errors must not echo submitted input"


# -- events and snapshots -------------------------------------------------------------------------


def test_events_are_stored_in_time_order_and_never_raw_output(client: TestClient) -> None:
    run_id = begin(client)
    post_events(
        client,
        run_id,
        event=event(
            "Bash", "$ pytest -q", occurred_at=now(2), detail={"exit_code": 1, "test_run": True}
        ),
    )
    post_events(client, run_id, event=event("Read", "Read greeter.py", occurred_at=now(1)))
    listing = client.get(f"/api/runs/{run_id}/events").json()
    assert [e["summary"] for e in listing["events"]] == ["Read greeter.py", "$ pytest -q"]
    assert listing["total"] == 2
    assert listing["events"][1]["detail"]["test_run"] is True
    assert listing["events"][1]["detail"]["exit_code"] == 1


def test_event_listing_returns_the_latest_when_limited(client: TestClient) -> None:
    run_id = begin(client)
    for i in range(5):
        post_events(client, run_id, event=event(summary=f"e{i}", occurred_at=now(i)))
    listing = client.get(f"/api/runs/{run_id}/events", params={"limit": 2}).json()
    assert [e["summary"] for e in listing["events"]] == ["e3", "e4"] and listing["total"] == 5


def test_events_for_an_unknown_run_are_404(client: TestClient) -> None:
    assert post_events(client, str(uuid.uuid4()), event=event()).status_code == 404
    assert finish(client, str(uuid.uuid4())).status_code == 404
    assert client.get(f"/api/runs/{uuid.uuid4()}/events").status_code == 404
    assert client.get(f"/api/runs/{uuid.uuid4()}/files").status_code == 404


def test_a_snapshot_marks_the_run_as_a_coding_run(client: TestClient) -> None:
    run_id = begin(client)
    assert listed_ids(client) == [], "no file change observed yet: not a coding run"
    post_events(client, run_id, event=event(), changes=snapshot([file_change()]))
    assert listed_ids(client) == [run_id]
    summary = client.get("/api/runs").json()[0]
    assert summary["state"] == "running" and summary["code_changed"] is True
    assert summary["files_changed"] == 1 and summary["report_status"] == "missing"


def test_snapshots_replace_the_stored_change_set(client: TestClient) -> None:
    run_id = begin(client)
    post_events(
        client, run_id, changes=snapshot([file_change("a.py"), file_change("b.py")], now(1))
    )
    post_events(
        client, run_id, changes=snapshot([file_change("b.py", change_type="deleted")], now(2))
    )
    files = client.get(f"/api/runs/{run_id}/files").json()
    assert [(f["path"], f["change_type"]) for f in files["files"]] == [("b.py", "deleted")]
    assert files["total_changed"] == 1 and files["truncated"] is False


def test_stale_snapshots_are_ignored(client: TestClient) -> None:
    """Hooks can be delivered out of order; the newest snapshot wins."""
    run_id = begin(client)
    post_events(client, run_id, changes=snapshot([file_change("new.py")], now(10)))
    post_events(client, run_id, changes=snapshot([file_change("old.py")], now(5)))
    paths = [f["path"] for f in client.get(f"/api/runs/{run_id}/files").json()["files"]]
    assert paths == ["new.py"]


def test_an_empty_snapshot_clears_files_but_the_run_stays_a_coding_run(client: TestClient) -> None:
    run_id = begin(client)
    post_events(client, run_id, changes=snapshot([file_change()], now(1)))
    post_events(client, run_id, changes=snapshot([], now(2)))
    assert client.get(f"/api/runs/{run_id}/files").json()["files"] == []
    summary = client.get(f"/api/runs/{run_id}").json()
    assert summary["code_changed"] is True and summary["files_changed"] == 0


def test_file_listing_omits_diffs_and_the_diff_endpoint_returns_one(client: TestClient) -> None:
    run_id = begin(client)
    post_events(
        client,
        run_id,
        changes=snapshot(
            [
                file_change("a.py"),
                file_change(".env", content="sensitive", diff=None, additions=0, deletions=0),
            ]
        ),
    )
    listing = client.get(f"/api/runs/{run_id}/files").json()
    assert "diff" not in listing["files"][0]
    by_path = {f["path"]: f for f in listing["files"]}
    assert by_path["a.py"]["has_diff"] is True and by_path[".env"]["has_diff"] is False
    assert by_path[".env"]["content"] == "sensitive"

    diff = client.get(f"/api/runs/{run_id}/files/diff", params={"path": "a.py"}).json()
    assert diff["diff"].startswith("--- a/a.py") and diff["additions"] == 1
    assert (
        client.get(f"/api/runs/{run_id}/files/diff", params={"path": "missing.py"}).status_code
        == 404
    )
    assert client.get(f"/api/runs/{run_id}/files/diff").status_code == 422


def test_the_bundle_holds_what_the_granular_endpoints_return(client: TestClient) -> None:
    run_id = begin(client)
    post_events(
        client,
        run_id,
        event=event(
            "Bash",
            "$ pytest -q",
            detail={"exit_code": 0, "duration_ms": 90, "test_run": True, "subagent": False},
        ),
        changes=snapshot(
            [
                file_change("a.py"),
                file_change(".env", content="sensitive", diff=None, additions=0, deletions=0),
            ]
        ),
    )
    finish(client, run_id)

    response = client.get(f"/api/runs/{run_id}/bundle")
    assert response.status_code == 200
    bundle = response.json()
    assert bundle["bundle_version"] == 1
    assert bundle["run"] == client.get(f"/api/runs/{run_id}").json()
    assert bundle["events"] == client.get(f"/api/runs/{run_id}/events").json()
    assert bundle["files"] == client.get(f"/api/runs/{run_id}/files").json()
    # Only files with a captured diff appear in `diffs`; the sensitive file is listed by path only.
    assert list(bundle["diffs"]) == ["a.py"]
    one = client.get(f"/api/runs/{run_id}/files/diff", params={"path": "a.py"}).json()
    assert bundle["diffs"]["a.py"] == one


def test_the_bundle_of_an_unknown_run_is_not_found(client: TestClient) -> None:
    assert client.get(f"/api/runs/{uuid.uuid4()}/bundle").status_code == 404
    assert client.get("/api/runs/not-a-run/bundle").status_code == 422


def test_the_bundle_never_carries_development_token_metrics(clean_db: str) -> None:
    settings = Settings(database_url=clean_db, allowed_hosts=("testserver",), dev_metrics=True)
    with TestClient(create_app(settings)) as c:
        run_id = begin(c)
        post_events(c, run_id, changes=snapshot([file_change()]))
        run = c.get(f"/api/runs/{run_id}/bundle").json()["run"]
        assert run["dev_metrics"] is False and run["usage"] is None


def test_the_bundle_is_one_snapshot_even_while_the_run_changes(
    client: TestClient, clean_db: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from scriberun.api import monitor_db

    run_id = begin(client)
    post_events(client, run_id, changes=snapshot([file_change("a.py")]))
    original = client.get(f"/api/runs/{run_id}/files/diff", params={"path": "a.py"}).json()["diff"]

    real_list_files = monitor_db.list_files

    def list_files_then_a_concurrent_write(conn: Any, rid: Any) -> Any:
        result = real_list_files(conn, rid)
        # Another request commits a new diff for the file after the bundle has started reading.
        with psycopg.connect(clean_db, autocommit=True) as other:
            other.execute(
                "UPDATE file_changes SET diff = 'changed meanwhile' WHERE run_id = %s", (run_id,)
            )
        return result

    monkeypatch.setattr(monitor_db, "list_files", list_files_then_a_concurrent_write)
    bundle = client.get(f"/api/runs/{run_id}/bundle").json()
    assert bundle["diffs"]["a.py"]["diff"] == original

    # The write was real: a later read sees it.
    after = client.get(f"/api/runs/{run_id}/bundle").json()
    assert after["diffs"]["a.py"]["diff"] == "changed meanwhile"


def test_file_updated_at_only_moves_when_the_change_does(client: TestClient) -> None:
    run_id = begin(client)
    post_events(client, run_id, changes=snapshot([file_change()], now(1)))
    first = client.get(f"/api/runs/{run_id}/files").json()["files"][0]["updated_at"]
    post_events(client, run_id, changes=snapshot([file_change()], now(2)))
    assert client.get(f"/api/runs/{run_id}/files").json()["files"][0]["updated_at"] == first
    post_events(client, run_id, changes=snapshot([file_change(diff="@@ different @@\n")], now(3)))
    assert client.get(f"/api/runs/{run_id}/files").json()["files"][0]["updated_at"] != first


def test_truncated_snapshots_report_the_true_total(client: TestClient) -> None:
    run_id = begin(client)
    post_events(
        client, run_id, changes=snapshot([file_change("a.py")], total_changed=900, truncated=True)
    )
    files = client.get(f"/api/runs/{run_id}/files").json()
    assert files["total_changed"] == 900 and files["truncated"] is True
    assert client.get(f"/api/runs/{run_id}").json()["changes_truncated"] is True


def test_event_cap_protects_storage(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    from scriberun.api import monitor_db

    monkeypatch.setattr(monitor_db, "MAX_EVENTS_PER_RUN", 3)
    run_id = begin(client)
    for i in range(6):
        assert post_events(client, run_id, event=event(summary=f"e{i}")).status_code == 200
    assert client.get(f"/api/runs/{run_id}/events").json()["total"] == 3


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"event": None, "changes": None},
        {"event": {**event(), "status": "weird"}},
        {"event": {**event(), "summary": ""}},
        {"event": {**event(), "summary": "a\u0000b"}},
        {"event": {**event(), "tool_name": "x" * 101}},
        {"changes": snapshot([file_change("../escape.py")])},
        {"changes": snapshot([file_change("/etc/passwd")])},
        {"changes": snapshot([file_change("a.py"), file_change("a.py")])},
        {"changes": snapshot([file_change(diff="x\u0000y")])},
        {"changes": snapshot([file_change(content="other")])},
        {"changes": {**snapshot([file_change()]), "total_changed": 0}},
        {"changes": snapshot([file_change()] * 1, taken_at="not-a-date")},
        {"unexpected": 1, "event": event()},
    ],
)
def test_invalid_event_submissions_are_rejected(client: TestClient, body: dict[str, Any]) -> None:
    run_id = begin(client)
    assert post_events(client, run_id, **body).status_code == 422


def test_oversized_monitor_bodies_are_rejected_but_larger_than_report_limit_are_allowed(
    client: TestClient,
) -> None:
    run_id = begin(client)
    big = file_change(diff="+" + "x" * 100_000)  # > the 64 KiB report limit, < the monitor limit
    assert post_events(client, run_id, changes=snapshot([big])).status_code == 200
    huge = snapshot([file_change(f"f{i}.py", diff="+" + "y" * 90_000) for i in range(8)])
    assert post_events(client, run_id, changes=huge).status_code == 413
    # Report ingestion keeps its tighter limit.
    report_body = make_submission(uuid.uuid4())
    report_body["report"]["summary"] = "z" * 70_000
    assert client.post("/api/reports", json=report_body).status_code in {413, 422}


def test_monitor_endpoints_require_json_and_loopback_hosts(client: TestClient) -> None:
    run_id = begin(client)
    plain = client.post(
        f"/api/monitor/runs/{run_id}/events",
        content=json.dumps({"event": event()}),
        headers={"content-type": "text/plain"},
    )
    assert plain.status_code == 422
    foreign = client.post("/api/monitor/runs", json=start_body(), headers={"host": "evil.example"})
    assert foreign.status_code == 400


# -- finish: read-only suppression and states -----------------------------------------------------


def test_stopping_a_read_only_run_discards_it_entirely(client: TestClient, clean_db: str) -> None:
    run_id = begin(client)
    post_events(client, run_id, event=event("Read", "Read greeter.py"))
    response = finish(client, run_id)
    assert response.json()["status"] == "discarded"
    assert listed_ids(client) == []
    assert client.get(f"/api/runs/{run_id}").status_code == 404
    with psycopg.connect(clean_db) as conn:
        for table in ("runs", "events", "file_changes"):
            assert conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0  # noqa: S608


def test_stopping_a_coding_run_keeps_it_with_its_evidence(client: TestClient) -> None:
    run_id = begin(client)
    post_events(client, run_id, event=event(), changes=snapshot([file_change()]))
    response = finish(
        client, run_id, changes=snapshot([file_change(), file_change("b.py")], now(5))
    )
    assert response.json() == {"run_id": run_id, "status": "finished", "usage_requested": False}
    detail = client.get(f"/api/runs/{run_id}").json()
    assert detail["state"] == "stopped" and detail["stopped_at"] and detail["files_changed"] == 2
    assert detail["report"] is None and detail["report_status"] == "missing"


@pytest.mark.parametrize("state", ["interrupted", "errored"])
def test_interrupted_and_errored_runs_keep_observed_work(client: TestClient, state: str) -> None:
    run_id = begin(client)
    post_events(client, run_id, changes=snapshot([file_change()]))
    finish(client, run_id, state, reason="superseded by a new prompt")
    detail = client.get(f"/api/runs/{run_id}").json()
    assert detail["state"] == state and detail["stop_reason"] == "superseded by a new prompt"
    assert run_id in listed_ids(client)


def test_a_second_finish_does_not_rewrite_the_outcome(client: TestClient) -> None:
    run_id = begin(client)
    post_events(client, run_id, changes=snapshot([file_change()]))
    finish(client, run_id, "stopped")
    finish(client, run_id, "interrupted", reason="late")
    assert client.get(f"/api/runs/{run_id}").json()["state"] == "stopped"


def test_a_silent_running_run_is_reported_as_stale(client: TestClient, clean_db: str) -> None:
    run_id = begin(client)
    post_events(client, run_id, changes=snapshot([file_change()]))
    with psycopg.connect(clean_db, autocommit=True) as conn:
        conn.execute(
            "UPDATE runs SET updated_at = now() - interval '45 minutes' WHERE id = %s", (run_id,)
        )
    assert client.get(f"/api/runs/{run_id}").json()["state"] == "stale"
    assert client.get("/api/runs").json()[0]["state"] == "stale"
    post_events(client, run_id, event=event())  # activity resumes
    assert client.get(f"/api/runs/{run_id}").json()["state"] == "running"


# -- correlation with MCP reports (Phase 1 compatibility) ----------------------------------------


def test_a_report_attaches_to_the_observed_run_without_changing_observed_state(
    client: TestClient,
) -> None:
    run_id = begin(client)
    post_events(client, run_id, changes=snapshot([file_change()]))
    submission = make_submission(run_id, repo_path=REPO["path"], repo_name=REPO["name"])
    assert client.post("/api/reports", json=submission).json()["status"] == "created"

    assert listed_ids(client) == [run_id], "one run, not a duplicate"
    detail = client.get(f"/api/runs/{run_id}").json()
    assert detail["state"] == "running", "a report is a claim; it does not change what was observed"
    assert detail["report"]["summary"].startswith("Added input validation")
    assert detail["prompt"] == "Add validation to greet()" and detail["files_changed"] == 1
    assert detail["task_status"] == "completed" and detail["report_status"] == "received"

    finish(client, run_id)
    assert client.get(f"/api/runs/{run_id}").json()["state"] == "stopped"


def test_a_report_keeps_a_read_only_run_from_being_discarded(client: TestClient) -> None:
    run_id = begin(client)
    submission = make_submission(run_id, repo_path=REPO["path"], repo_name=REPO["name"])
    client.post("/api/reports", json=submission)
    assert finish(client, run_id).json()["status"] == "finished"
    assert listed_ids(client) == [run_id]


def test_a_report_for_the_observed_run_from_another_repository_conflicts(
    client: TestClient,
) -> None:
    run_id = begin(client)
    submission = make_submission(run_id, repo_path="/not/the/same", repo_name="other")
    assert client.post("/api/reports", json=submission).status_code == 409


def test_a_report_that_arrived_first_is_upgraded_by_the_late_run_start(client: TestClient) -> None:
    """The hook's start may be delivered after the report (e.g. the API was down at prompt time)."""
    run_id = str(uuid.uuid4())
    client.post("/api/reports", json=make_submission(run_id, REPO["path"], REPO["name"]))
    assert client.get(f"/api/runs/{run_id}").json()["state"] == "unobserved"
    assert client.post("/api/monitor/runs", json=start_body(run_id)).json()["status"] == "exists"
    detail = client.get(f"/api/runs/{run_id}").json()
    assert detail["state"] == "running" and detail["prompt"] and detail["report"] is not None


def test_the_run_list_carries_the_report_title_when_there_is_one(client: TestClient) -> None:
    titled, untitled = str(uuid.uuid4()), str(uuid.uuid4())
    submission = make_submission(titled)
    submission["report"]["title"] = "Validate greet() input"
    client.post("/api/reports", json=submission)
    client.post("/api/reports", json=make_submission(untitled))
    titles = {run["run_id"]: run["title"] for run in client.get("/api/runs").json()}
    assert titles == {titled: "Validate greet() input", untitled: None}
    assert client.get(f"/api/runs/{titled}").json()["title"] == "Validate greet() input"


def test_report_only_runs_remain_unobserved_and_listed(client: TestClient) -> None:
    run_id = str(uuid.uuid4())
    client.post("/api/reports", json=make_submission(run_id))
    summary = client.get("/api/runs").json()[0]
    assert summary["state"] == "unobserved" and summary["files_changed"] == 0
    assert summary["code_changed"] is False and summary["session_id"] is None
    detail = client.get(f"/api/runs/{run_id}").json()
    assert detail["prompt"] is None and detail["baseline"] is None


# -- upgrading an existing database ---------------------------------------------------------------


def test_later_migrations_preserve_phase_one_data(test_database_url: str) -> None:
    """Existing PostgreSQL data (runs and reports) survives the Phase 2 migration."""
    from scriberun.schemas import RunReport

    run_id = uuid.uuid4()
    with psycopg.connect(test_database_url, autocommit=True) as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")
        version_one = dict(db.MIGRATIONS)[1]
        conn.execute(version_one)  # type: ignore[arg-type]
        conn.execute(
            "CREATE TABLE schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
        )
        conn.execute("INSERT INTO schema_migrations (version) VALUES (1)")
        repo_id = conn.execute(
            "INSERT INTO repositories (path, display_name) VALUES ('/old/repo', 'old') RETURNING id"
        ).fetchone()[0]
        conn.execute(
            "INSERT INTO runs (id, repository_id, state) VALUES (%s, %s, 'unobserved')",
            (run_id, repo_id),
        )
        payload = RunReport.model_validate(make_submission(run_id)["report"]).model_dump(
            mode="json"
        )
        conn.execute(
            "INSERT INTO reports (run_id, schema_version, payload) VALUES (%s, 1, %s)",
            (run_id, json.dumps(payload)),
        )

    settings = Settings(database_url=test_database_url, allowed_hosts=("testserver",))
    with TestClient(create_app(settings)) as c:  # startup applies the later migrations
        detail = c.get(f"/api/runs/{run_id}").json()
        assert detail["state"] == "unobserved" and detail["report"]["run_id"] == str(run_id)
        assert detail["repository"]["path"] == "/old/repo" and detail["files_changed"] == 0
        assert [r["run_id"] for r in c.get("/api/runs").json()] == [str(run_id)]
        new = begin(c)  # and the new features work on the upgraded database
        post_events(c, new, changes=snapshot([file_change()]))
        assert len(c.get("/api/runs").json()) == 2
    with psycopg.connect(test_database_url) as conn:
        versions = [r[0] for r in conn.execute("SELECT version FROM schema_migrations ORDER BY 1")]
        assert versions == [1, 2, 3]
