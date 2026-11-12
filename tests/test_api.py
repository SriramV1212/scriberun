from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import make_submission
from scriberun.api.app import create_app
from scriberun.api.config import Settings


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
    assert detail["report"] == submission["report"]
    assert detail["repository"]["path"] == "/work/sample-repo"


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
