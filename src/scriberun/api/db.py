"""PostgreSQL access: connection pool, ordered migrations, and the report queries."""

from __future__ import annotations

import logging
from typing import Any
from uuid import UUID

from psycopg import Connection
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from scriberun.schemas import RepositoryRef, RunReport

log = logging.getLogger("scriberun.db")

# Ordered, append-only. Each entry is applied once, inside a transaction guarded by an advisory
# lock so concurrent API starts cannot race.
MIGRATIONS: list[tuple[int, str]] = [
    (
        1,
        """
        CREATE TABLE repositories (
            id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            path         text NOT NULL UNIQUE,
            display_name text NOT NULL,
            enabled      boolean NOT NULL DEFAULT true,
            created_at   timestamptz NOT NULL DEFAULT now()
        );

        -- 'state' describes what ScribeRun itself observed. Runs created from a report alone
        -- (no hook evidence yet) are 'unobserved'.
        CREATE TABLE runs (
            id            uuid PRIMARY KEY,
            repository_id uuid NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
            state         text NOT NULL,
            created_at    timestamptz NOT NULL DEFAULT now(),
            updated_at    timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX runs_created_at_idx ON runs (created_at DESC);

        CREATE TABLE reports (
            run_id         uuid PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
            schema_version integer NOT NULL,
            payload        jsonb NOT NULL,
            created_at     timestamptz NOT NULL DEFAULT now(),
            updated_at     timestamptz NOT NULL DEFAULT now()
        );
        """,
    ),
]

_MIGRATION_LOCK_KEY = 0x5C41BE01  # arbitrary constant identifying ScribeRun migrations


class RunRepositoryConflict(Exception):
    """A report was submitted for a run id that already belongs to a different repository."""


def create_pool(database_url: str) -> ConnectionPool:
    pool = ConnectionPool(
        database_url,
        min_size=1,
        max_size=5,
        kwargs={"row_factory": dict_row},
        open=False,
    )
    pool.open(wait=True, timeout=15)
    return pool


def migrate(pool: ConnectionPool) -> None:
    with pool.connection() as conn:
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (_MIGRATION_LOCK_KEY,))
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations ("
            "version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
        )
        applied = {r["version"] for r in conn.execute("SELECT version FROM schema_migrations")}
        for version, sql in MIGRATIONS:
            if version in applied:
                continue
            conn.execute(sql)  # type: ignore[arg-type]
            conn.execute("INSERT INTO schema_migrations (version) VALUES (%s)", (version,))
            log.info("applied migration", extra={"migration": version})


def ping(pool: ConnectionPool) -> bool:
    try:
        with pool.connection(timeout=3) as conn:
            conn.execute("SELECT 1")
        return True
    except Exception:
        log.exception("database ping failed")
        return False


def _required(row: dict[str, Any] | None) -> dict[str, Any]:
    if row is None:
        raise RuntimeError("expected a row from the database but got none")
    return row


def save_report(
    conn: Connection[dict[str, Any]], repository: RepositoryRef, report: RunReport
) -> bool:
    """Persist a report idempotently. Returns True if newly created, False if it replaced one.

    A report for an unknown run id creates the run (Phase 1 has no hook-created runs yet).
    Raises RunRepositoryConflict if the run id already belongs to another repository.
    """
    with conn.transaction():
        repo_row = conn.execute(
            """
            INSERT INTO repositories (path, display_name) VALUES (%s, %s)
            ON CONFLICT (path) DO UPDATE SET path = EXCLUDED.path
            RETURNING id
            """,
            (repository.path, repository.name),
        ).fetchone()
        repository_id: UUID = _required(repo_row)["id"]

        conn.execute(
            "INSERT INTO runs (id, repository_id, state) VALUES (%s, %s, 'unobserved') "
            "ON CONFLICT (id) DO NOTHING",
            (report.run_id, repository_id),
        )
        owner = conn.execute(
            "SELECT repository_id FROM runs WHERE id = %s FOR UPDATE", (report.run_id,)
        ).fetchone()
        if _required(owner)["repository_id"] != repository_id:
            raise RunRepositoryConflict(str(report.run_id))

        payload = report.model_dump(mode="json")
        row = conn.execute(
            """
            INSERT INTO reports (run_id, schema_version, payload) VALUES (%s, %s, %s)
            ON CONFLICT (run_id) DO UPDATE
                SET payload = EXCLUDED.payload,
                    schema_version = EXCLUDED.schema_version,
                    updated_at = now()
            RETURNING (xmax = 0) AS inserted
            """,
            (report.run_id, report.schema_version, Jsonb(payload)),
        ).fetchone()
        inserted = bool(_required(row)["inserted"])
        conn.execute("UPDATE runs SET updated_at = now() WHERE id = %s", (report.run_id,))
        return inserted


_RUN_COLUMNS = """
    r.id AS run_id, r.state, r.created_at, r.updated_at,
    repo.id AS repository_id, repo.display_name AS repository_name, repo.path AS repository_path,
    (rep.run_id IS NOT NULL) AS has_report,
    rep.payload ->> 'task_status' AS task_status,
    rep.payload ->> 'summary' AS summary
"""
_RUN_FROM = """
    FROM runs r
    JOIN repositories repo ON repo.id = r.repository_id
    LEFT JOIN reports rep ON rep.run_id = r.id
"""


def list_runs(conn: Connection[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    return conn.execute(
        f"SELECT {_RUN_COLUMNS} {_RUN_FROM} ORDER BY r.created_at DESC LIMIT %s",  # noqa: S608
        (limit,),
    ).fetchall()


def get_run(conn: Connection[dict[str, Any]], run_id: UUID) -> dict[str, Any] | None:
    return conn.execute(
        f"SELECT {_RUN_COLUMNS}, rep.payload AS report {_RUN_FROM} WHERE r.id = %s",  # noqa: S608
        (run_id,),
    ).fetchone()
