from __future__ import annotations

import copy
import json
import os
import socket
import subprocess
import threading
import time
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import uvicorn

from scriberun.api.app import create_app
from scriberun.api.config import Settings
from scriberun.monitor.state import StateDir

FIXTURES = Path(__file__).parent / "fixtures"

TEST_DB_URL = os.environ.get(
    "SCRIBERUN_TEST_DATABASE_URL",
    "postgresql://scriberun:scriberun@127.0.0.1:5433/scriberun_test",
)


def make_report(run_id: uuid.UUID | str | None = None, **overrides: Any) -> dict[str, Any]:
    """A valid report as plain JSON-compatible data."""
    report: dict[str, Any] = {
        "schema_version": 1,
        "run_id": str(run_id or uuid.uuid4()),
        "task_status": "completed",
        "summary": "Added input validation to the greeting function.",
        "behavior_changes": [
            {
                "id": "change-1",
                "title": "Empty names are rejected",
                "description": "greet() now raises ValueError for an empty name.",
                "representation": "flow",
                "before_steps": ["greet('') returned 'Hello, !'"],
                "after_steps": ["greet('') raises ValueError"],
                "uncertainties": [],
            }
        ],
        "nodes": [
            {
                "id": "node-1",
                "parent_id": None,
                "kind": "module",
                "name": "greeter",
                "responsibility": "Builds greetings.",
                "behavior_change": "unchanged",
                "related_node_ids": ["node-2"],
                "source_refs": [{"path": "greeter.py", "symbol": None}],
            },
            {
                "id": "node-2",
                "parent_id": "node-1",
                "kind": "function",
                "name": "greet",
                "responsibility": "Returns a greeting for a name.",
                "behavior_change": "Validates that the name is non-empty.",
                "related_node_ids": [],
                "source_refs": [{"path": "greeter.py", "symbol": "greet"}],
            },
        ],
        "decisions": [
            {
                "choice": "Raise ValueError",
                "reason": "Callers can distinguish bad input from a valid greeting.",
                "alternatives_recorded": [],
            }
        ],
        "verification": [{"check": "pytest -q", "outcome": "passed"}],
        "incomplete_work": [],
        "limitations": ["Only the happy path and empty string were exercised."],
    }
    report.update(overrides)
    return copy.deepcopy(report)


def v2_fields() -> dict[str, Any]:
    """The optional fields added in report schema version 2, valid against ``make_report``."""
    return {
        "schema_version": 2,
        "review_guide": {
            "start_here": [
                {
                    "path": "greeter.py",
                    "symbol": "greet",
                    "why": "The new validation branch is the whole change.",
                    "priority": "high",
                }
            ],
            "next_actions": ["Decide whether whitespace-only names should also be rejected."],
        },
        "file_notes": [
            {
                "path": "greeter.py",
                "role": "Builds greeting strings.",
                "change": "greet() validates its argument.",
                "group": "Core",
            },
            {"path": "tests/test_greeter.py", "role": "Unit tests for greeter.", "group": "Tests"},
        ],
        "invariants": ["greet() never returns a greeting without a name."],
    }


def v3_fields() -> dict[str, Any]:
    """The optional fields added in report schema version 3, valid against ``make_report``:
    one operation explained in full with a flow, one listed briefly, and an impact."""
    return {
        "schema_version": 3,
        "operations": [
            {
                "id": "op-1",
                "title": "Greet a user",
                "summary": "Empty names are rejected before a greeting is built.",
                "why": "An empty name produced 'Hello, !'.",
                "trigger": "greet(name)",
                "before_summary": "Any name, even an empty one, was formatted into a greeting.",
                "after_summary": "An empty name raises ValueError.",
                "before": ["greet formats any name"],
                "after": ["greet checks the name", "an empty name raises ValueError"],
                "flow": [
                    {"source": "node-1", "target": "node-2", "action": "calls greet(name)",
                     "phase": "both", "kind": "call", "data": "the name"},
                    {"source": "node-2", "target": "node-1", "action": "raises ValueError",
                     "phase": "after", "kind": "failure", "condition": "if the name is empty"},
                    {"source": "node-2", "target": "node-2", "action": "formats the name",
                     "phase": "before", "kind": "call"},
                ],
                "node_ids": ["node-2"],
                "paths": ["greeter.py"],
            },
            {"id": "op-2", "title": "Run the tests", "summary": "A test covers empty names."},
        ],
        "impacts": [
            {
                "category": "business_logic",
                "summary": "Callers passing an empty name now get an exception.",
                "implication": "Callers that never validated names must now handle ValueError.",
                "high": True,
                "reach": "broad",
                "checks": [
                    {
                        "path": "greeter.py",
                        "symbol": "greet",
                        "look_for": "The empty-name branch runs before any formatting.",
                    }
                ],
                "operation_ids": ["op-1"],
                "node_ids": ["node-2"],
                "paths": ["greeter.py"],
            }
        ],
    }  # fmt: skip


def strip_defaults(value: Any) -> Any:
    """Drop empty optional values (None, [], {}) so a served report can be compared with what
    was sent: fields the sender left out come back as empty defaults."""
    if isinstance(value, dict):
        cleaned = {k: strip_defaults(v) for k, v in value.items()}
        return {k: v for k, v in cleaned.items() if v not in (None, [], {})}
    if isinstance(value, list):
        return [strip_defaults(v) for v in value]
    return value


def make_submission(
    run_id: uuid.UUID | str | None = None,
    repo_path: str = "/work/sample-repo",
    repo_name: str = "sample-repo",
    **report_overrides: Any,
) -> dict[str, Any]:
    return {
        "repository": {"path": repo_path, "name": repo_name},
        "report": make_report(run_id, **report_overrides),
    }


def _db_reachable() -> bool:
    try:
        import psycopg

        with psycopg.connect(TEST_DB_URL.rsplit("/", 1)[0] + "/postgres", connect_timeout=3):
            return True
    except Exception:
        return False


@pytest.fixture(scope="session")
def test_database_url() -> str:
    """URL of a freshly reset PostgreSQL test database (``scriberun_test``).

    Skips when Postgres is unreachable, unless SCRIBERUN_REQUIRE_DB=1 (used in CI), in which
    case the tests fail loudly instead.
    """
    if not _db_reachable():
        msg = f"PostgreSQL not reachable for tests ({TEST_DB_URL}); run `docker compose up -d db`"
        if os.environ.get("SCRIBERUN_REQUIRE_DB") == "1":
            pytest.fail(msg)
        pytest.skip(msg)

    import psycopg

    admin_url = TEST_DB_URL.rsplit("/", 1)[0] + "/postgres"
    db_name = TEST_DB_URL.rsplit("/", 1)[1]
    with psycopg.connect(admin_url, autocommit=True) as admin:
        exists = admin.execute(
            "SELECT 1 FROM pg_database WHERE datname = %s", (db_name,)
        ).fetchone()
        if not exists:
            admin.execute(f'CREATE DATABASE "{db_name}"')  # type: ignore[arg-type]
    with psycopg.connect(TEST_DB_URL, autocommit=True) as conn:
        conn.execute("DROP SCHEMA public CASCADE")
        conn.execute("CREATE SCHEMA public")
    return TEST_DB_URL


@pytest.fixture
def clean_db(test_database_url: str) -> Iterator[str]:
    """Empty the ScribeRun tables (keeping migrations) before each test."""
    import psycopg

    with psycopg.connect(test_database_url, autocommit=True) as conn:
        exists = conn.execute("SELECT to_regclass('public.repositories')").fetchone()
        if exists and exists[0]:
            conn.execute("TRUNCATE repositories CASCADE")
    yield test_database_url


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


# -- git repositories and monitor state ---------------------------------------------------------


def git(repo: Path, *args: str) -> str:
    out = subprocess.run(  # noqa: S603
        [
            "git",
            "-c", "user.email=test@example.com",
            "-c", "user.name=Test",
            "-c", "commit.gpgsign=false",
            "-C", str(repo),
            *args,
        ],
        capture_output=True,
        text=True,
        check=True,
    )  # fmt: skip
    return out.stdout


def make_repo(path: Path, files: dict[str, str] | None = None) -> Path:
    """A committed git repository containing ``files`` (default: one small Python module)."""
    path.mkdir(parents=True, exist_ok=True)
    git(path, "init", "-q")
    for rel, text in (files or {"greeter.py": 'def greet(n):\n    return "Hello, " + n\n'}).items():
        target = path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
    git(path, "add", "-A")
    git(path, "commit", "-q", "-m", "init")
    return path.resolve()


_clock = [2_000_000_000]


def write_file(repo: Path, rel: str, content: str | bytes) -> None:
    """Write a file and give it a fresh mtime, so same-size edits are not hidden by timestamp
    granularity (the stat fast path treats equal size + mtime as unchanged, as git does)."""
    target = repo / rel
    target.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(content, bytes):
        target.write_bytes(content)
    else:
        target.write_text(content)
    _clock[0] += 5
    os.utime(target, (_clock[0], _clock[0]))


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    return make_repo(tmp_path / "repo")


@pytest.fixture
def state(tmp_path: Path) -> StateDir:
    return StateDir(tmp_path / "scriberun-home")


def real_payloads() -> list[dict[str, Any]]:
    """Hook payloads captured from real Claude Code sessions (contents/paths sanitised)."""
    data = json.loads((FIXTURES / "claude_hook_payloads.json").read_text())
    return list(data["payloads"])


def fill_repo_path(payload: dict[str, Any], repo: Path) -> dict[str, Any]:
    return json.loads(json.dumps(payload).replace("{repo}", str(repo)))


def _serve(settings: Settings) -> Iterator[str]:
    """Run the real API under uvicorn on a free loopback port for the duration of a test."""
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    server = uvicorn.Server(
        uvicorn.Config(create_app(settings), host="127.0.0.1", port=port, log_level="warning")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 15
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.05)
    assert server.started, "uvicorn did not start"
    yield f"http://127.0.0.1:{port}"
    server.should_exit = True
    thread.join(timeout=10)


@pytest.fixture
def live_api(clean_db: str) -> Iterator[str]:
    yield from _serve(Settings(database_url=clean_db))


@pytest.fixture
def live_api_dev(clean_db: str) -> Iterator[str]:
    """The API with development-only token metrics enabled."""
    yield from _serve(Settings(database_url=clean_db, dev_metrics=True))
