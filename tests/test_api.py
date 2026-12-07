from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import FIXTURES, make_submission, strip_defaults, v2_fields, v3_fields
from scriberun.api.app import create_app
from scriberun.api.config import Settings
from test_schemas import explained


@pytest.fixture
def client(clean_db: str) -> Iterator[TestClient]:
    settings = Settings(
        database_url=clean_db,
        allowed_hosts=("localhost", "127.0.0.1", "testserver"),
        max_body_bytes=64 * 1024,
    )
    with TestClient(create_app(settings)) as c:
        yield c


def test_health_reports_database(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert response.json()["database"] == "ok"


def test_ingest_creates_run_and_report(client: TestClient) -> None:
    run_id = uuid.uuid4()
    response = client.post("/api/reports", json=make_submission(run_id))
    assert response.status_code == 200
    assert response.json() == {"run_id": str(run_id), "status": "created"}

    runs = client.get("/api/runs").json()
    assert len(runs) == 1
    run = runs[0]
    assert run["run_id"] == str(run_id)
    assert run["repository"]["name"] == "sample-repo"
    assert run["report_status"] == "received"
    assert run["task_status"] == "completed"
    assert run["state"] == "unobserved"  # no hooks yet: nothing was observed by ScribeRun


def test_run_detail_returns_stored_report(client: TestClient) -> None:
    run_id = uuid.uuid4()
    submission = make_submission(run_id)
    client.post("/api/reports", json=submission)

    detail = client.get(f"/api/runs/{run_id}").json()
    sent = submission["report"]
    # Everything that was sent comes back; version 2 fields that were not sent are empty.
    assert strip_defaults(detail["report"]) == strip_defaults(sent)
    assert detail["report"]["review_guide"] == {"items": [], "start_here": [], "next_actions": []}
    assert detail["report"]["file_notes"] == []
    assert detail["report"]["invariants"] == []
    assert detail["repository"]["path"] == "/work/sample-repo"


def test_version_2_report_round_trips_through_the_api(client: TestClient) -> None:
    run_id = uuid.uuid4()
    submission = make_submission(run_id, **v2_fields())
    submission["report"]["behavior_changes"][0]["node_ids"] = ["node-2"]
    submission["report"]["verification"][0]["evidence"] = "3 passed"
    assert client.post("/api/reports", json=submission).status_code == 200

    report = client.get(f"/api/runs/{run_id}").json()["report"]
    assert report["schema_version"] == 2
    assert report["review_guide"]["start_here"][0] == {
        "path": "greeter.py",
        "symbol": "greet",
        "why": "The new validation branch is the whole change.",
        "priority": "high",
    }
    assert [n["group"] for n in report["file_notes"]] == ["Core", "Tests"]
    assert report["invariants"] == ["greet() never returns a greeting without a name."]
    assert report["behavior_changes"][0]["node_ids"] == ["node-2"]
    assert report["verification"][0]["evidence"] == "3 passed"


def test_report_stored_before_version_2_is_still_served(client: TestClient, clean_db: str) -> None:
    """A payload written by an older ScribeRun (no version 2 keys) must stay readable."""
    import psycopg
    from psycopg.types.json import Jsonb

    stored = json.loads((FIXTURES / "report_v1_stored.json").read_text())
    with psycopg.connect(clean_db, autocommit=True) as conn:
        repo_id = conn.execute(
            "INSERT INTO repositories (path, display_name) VALUES ('/work/old', 'old') RETURNING id"
        ).fetchone()[0]
        conn.execute(
            "INSERT INTO runs (id, repository_id, state) VALUES (%s, %s, 'unobserved')",
            (stored["run_id"], repo_id),
        )
        conn.execute(
            "INSERT INTO reports (run_id, schema_version, payload) VALUES (%s, 1, %s)",
            (stored["run_id"], Jsonb(stored)),
        )

    response = client.get(f"/api/runs/{stored['run_id']}")
    assert response.status_code == 200
    report = response.json()["report"]
    assert report["schema_version"] == 1
    assert strip_defaults(report) == strip_defaults(stored)
    assert report["nodes"][0]["relations"] == []
    assert report["behavior_changes"][0]["interactions"] == []
    assert report["file_notes"] == []
    assert report["review_guide"] == {"items": [], "start_here": [], "next_actions": []}
    assert report["directory_notes"] == [] and report["context_files"] == []
    assert client.get("/api/runs").json()[0]["summary"] == stored["summary"]


def test_version_2_cross_reference_errors_are_422(client: TestClient) -> None:
    submission = make_submission()
    submission["report"]["behavior_changes"][0]["node_ids"] = ["ghost"]
    assert client.post("/api/reports", json=submission).status_code == 422
    assert client.get("/api/runs").json() == []


def test_relations_and_interactions_round_trip_and_are_checked(client: TestClient) -> None:
    run_id = uuid.uuid4()
    submission = make_submission(run_id)
    report = submission["report"]
    report["nodes"][0]["group"] = "Greeting"
    report["nodes"][0]["relations"] = [{"target": "node-2", "label": "exports"}]
    report["nodes"][1]["source_refs"][0]["role"] = "Holds the validation branch."
    report["behavior_changes"][0]["interactions"] = [
        {"source": "node-1", "target": "node-2", "action": "calls greet(name)", "phase": "both"}
    ]
    assert client.post("/api/reports", json=submission).status_code == 200

    served = client.get(f"/api/runs/{run_id}").json()["report"]
    assert served["nodes"][0]["group"] == "Greeting"
    assert served["nodes"][0]["relations"] == [{"target": "node-2", "label": "exports"}]
    assert served["nodes"][1]["source_refs"][0]["role"] == "Holds the validation branch."
    # Fields added in version 3 come back with their defaults.
    assert served["behavior_changes"][0]["interactions"] == [
        {
            "source": "node-1",
            "target": "node-2",
            "action": "calls greet(name)",
            "phase": "both",
            "kind": "call",
            "data": None,
            "condition": None,
        }
    ]

    report["run_id"] = str(uuid.uuid4())
    report["behavior_changes"][0]["interactions"][0]["target"] = "ghost"
    assert client.post("/api/reports", json=submission).status_code == 422


def test_version_3_reports_round_trip_and_references_are_checked(client: TestClient) -> None:
    run_id = uuid.uuid4()
    submission = make_submission(run_id, **{**v2_fields(), **v3_fields()})
    assert client.post("/api/reports", json=submission).status_code == 200
    served = client.get(f"/api/runs/{run_id}").json()["report"]
    assert served["schema_version"] == 3
    assert strip_defaults(served["operations"]) == strip_defaults(
        submission["report"]["operations"]
    )
    assert served["impacts"][0]["operation_ids"] == ["op-1"]

    broken = make_submission(**v3_fields())
    broken["report"]["impacts"][0]["operation_ids"] = ["op-missing"]
    assert client.post("/api/reports", json=broken).status_code == 422


def test_ingest_is_idempotent_and_latest_report_wins(client: TestClient) -> None:
    run_id = uuid.uuid4()
    first = make_submission(run_id)
    assert client.post("/api/reports", json=first).json()["status"] == "created"
    assert client.post("/api/reports", json=first).json()["status"] == "updated"

    changed = make_submission(run_id, summary="A corrected summary.")
    assert client.post("/api/reports", json=changed).json()["status"] == "updated"

    assert len(client.get("/api/runs").json()) == 1
    assert client.get(f"/api/runs/{run_id}").json()["report"]["summary"] == "A corrected summary."


def test_same_run_id_in_another_repository_is_rejected(client: TestClient) -> None:
    run_id = uuid.uuid4()
    assert client.post("/api/reports", json=make_submission(run_id)).status_code == 200
    other = make_submission(run_id, repo_path="/work/other", repo_name="other")
    response = client.post("/api/reports", json=other)
    assert response.status_code == 409
    # The original report is untouched.
    assert client.get(f"/api/runs/{run_id}").json()["repository"]["name"] == "sample-repo"


def test_runs_are_listed_newest_first_and_limited(client: TestClient) -> None:
    ids = [uuid.uuid4() for _ in range(3)]
    for run_id in ids:
        client.post("/api/reports", json=make_submission(run_id))
    listed = [r["run_id"] for r in client.get("/api/runs").json()]
    assert listed == [str(i) for i in reversed(ids)]
    assert len(client.get("/api/runs", params={"limit": 2}).json()) == 2
    assert client.get("/api/runs", params={"limit": 0}).status_code == 422
    assert client.get("/api/runs", params={"limit": 201}).status_code == 422


def test_unknown_run_is_404_and_bad_id_is_422(client: TestClient) -> None:
    assert client.get(f"/api/runs/{uuid.uuid4()}").status_code == 404
    assert client.get("/api/runs/not-a-uuid").status_code == 422


def test_invalid_report_is_rejected_without_echoing_input(client: TestClient) -> None:
    secret = "sk-this-should-not-be-echoed"
    submission = make_submission(task_status=secret)
    response = client.post("/api/reports", json=submission)
    assert response.status_code == 422
    assert secret not in response.text
    assert client.get("/api/runs").json() == []  # nothing persisted


def test_cross_reference_errors_are_422(client: TestClient) -> None:
    submission = make_submission()
    submission["report"]["nodes"][1]["parent_id"] = "ghost"
    assert client.post("/api/reports", json=submission).status_code == 422


def test_non_json_content_type_is_rejected(client: TestClient) -> None:
    # A cross-site form/fetch can send text/plain without a CORS preflight; it must not be accepted.
    body = json.dumps(make_submission())
    response = client.post("/api/reports", content=body, headers={"content-type": "text/plain"})
    assert response.status_code == 422
    assert client.get("/api/runs").json() == []


def test_oversized_body_rejected_by_content_length(client: TestClient) -> None:
    big = make_submission(summary="x" * 3000)
    big["report"]["limitations"] = ["y" * 900] * 25
    big["padding"] = "z" * (70 * 1024)
    response = client.post("/api/reports", json=big)
    assert response.status_code == 413


def test_oversized_chunked_body_rejected(client: TestClient) -> None:
    def chunks() -> Iterator[bytes]:
        for _ in range(80):
            yield b" " * 1024

    response = client.post(
        "/api/reports", content=chunks(), headers={"content-type": "application/json"}
    )
    assert response.status_code == 413


def test_foreign_host_header_is_rejected(client: TestClient) -> None:
    response = client.get("/api/health", headers={"host": "evil.example.com"})
    assert response.status_code == 400


def test_no_docs_or_openapi_surface(client: TestClient) -> None:
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404


def test_spa_is_served_and_api_404s_stay_json(clean_db: str, tmp_path: Path) -> None:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<html>shell</html>")
    (tmp_path / "assets" / "app.js").write_text("console.log(1)")
    (tmp_path.parent / "outside.txt").write_text("top secret")
    settings = Settings(database_url=clean_db, allowed_hosts=("testserver",), static_dir=tmp_path)
    with TestClient(create_app(settings)) as c:
        assert "shell" in c.get("/").text
        assert "shell" in c.get("/runs/some-client-route").text
        assert c.get("/assets/app.js").text == "console.log(1)"
        assert c.get("/api/nope").json() == {"detail": "not found"}
        # Path traversal must never leak files outside the static root.
        for attempt in ("../outside.txt", "%2e%2e/outside.txt", "assets/../../outside.txt"):
            assert "top secret" not in c.get(f"/{attempt}").text


def test_the_export_viewer_page_is_served_as_a_file_not_as_the_dashboard(
    clean_db: str, tmp_path: Path
) -> None:
    """The export dialog fetches viewer.html and fills it in; the shell must not stand in for it."""
    (tmp_path / "index.html").write_text("<html>shell</html>")
    viewer = '<html><script id="scriberun-data" type="application/json"></script></html>'
    (tmp_path / "viewer.html").write_text(viewer)
    settings = Settings(database_url=clean_db, allowed_hosts=("testserver",), static_dir=tmp_path)
    with TestClient(create_app(settings)) as c:
        response = c.get("/viewer.html")
        assert response.status_code == 200
        assert response.text == viewer
        assert response.headers["content-type"].startswith("text/html")


def test_file_explanations_round_trip_through_the_api(client: TestClient) -> None:
    report = explained()
    report["file_notes"][0]["logic_changes"][0]["significance"] = "behavior"  # served default
    run_id = report["run_id"]
    body = {"repository": {"path": "/work/sample-repo", "name": "sample-repo"}, "report": report}
    assert client.post("/api/reports", json=body).status_code == 200
    served = client.get(f"/api/runs/{run_id}").json()["report"]
    assert strip_defaults(served) == strip_defaults(report)
    assert served["file_notes"][0]["logic_changes"][0]["anchors"] == [
        'raise ValueError("name must not be empty")'
    ]

    report["context_files"].append({"path": "greeter.py", "role": "r", "relevance": "x"})
    response = client.post("/api/reports", json=body)
    assert response.status_code == 422
