from __future__ import annotations

import copy
import os
import uuid
from collections.abc import Iterator
from typing import Any

import pytest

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
