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
    (
        2,
        """
        -- Phase 2: hook-observed runs. Existing rows keep working: new columns are nullable or
        -- defaulted, and runs created from a report alone stay 'unobserved'.
        CREATE TABLE sessions (
            id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            repository_id     uuid NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
            claude_session_id text NOT NULL,
            created_at        timestamptz NOT NULL DEFAULT now(),
            last_seen_at      timestamptz NOT NULL DEFAULT now(),
            UNIQUE (repository_id, claude_session_id)
        );

        ALTER TABLE runs
            ADD COLUMN session_id        uuid REFERENCES sessions(id) ON DELETE SET NULL,
            ADD COLUMN prompt_id         text,
            ADD COLUMN prompt            text,
            ADD COLUMN stopped_at        timestamptz,
            ADD COLUMN stop_reason       text,
            ADD COLUMN code_changed      boolean NOT NULL DEFAULT false,
            ADD COLUMN baseline          jsonb,
            ADD COLUMN snapshot_at       timestamptz,
            ADD COLUMN changes_total     integer NOT NULL DEFAULT 0,
            ADD COLUMN changes_truncated boolean NOT NULL DEFAULT false,
            ADD COLUMN event_count       integer NOT NULL DEFAULT 0;
        CREATE INDEX runs_session_idx ON runs (session_id);

        -- Sanitized activity summaries only: never raw tool input or output.
        CREATE TABLE events (
            id          bigserial PRIMARY KEY,
            run_id      uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
            occurred_at timestamptz NOT NULL,
            event_type  text NOT NULL,
            tool_name   text,
            status      text NOT NULL,
            summary     text NOT NULL,
            detail      jsonb NOT NULL DEFAULT '{}'::jsonb
        );
        CREATE INDEX events_run_idx ON events (run_id, occurred_at, id);

        -- The current set of changes since the run's baseline (replaced by each snapshot).
        CREATE TABLE file_changes (
            run_id         uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
            path           text NOT NULL,
            change_type    text NOT NULL,
            content        text NOT NULL,
            diff           text,
            additions      integer NOT NULL DEFAULT 0,
            deletions      integer NOT NULL DEFAULT 0,
            diff_truncated boolean NOT NULL DEFAULT false,
            updated_at     timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (run_id, path)
        );
        """,
    ),
    (
        3,
        """
        -- Development-only token metrics (see monitor_schemas.RunUsage). Nullable and unused
        -- unless SCRIBERUN_DEV_METRICS is enabled.
        ALTER TABLE runs ADD COLUMN usage jsonb;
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


def upsert_repository(conn: Connection[dict[str, Any]], repository: RepositoryRef) -> UUID:
    row = conn.execute(
        """
        INSERT INTO repositories (path, display_name) VALUES (%s, %s)
        ON CONFLICT (path) DO UPDATE SET path = EXCLUDED.path
        RETURNING id
        """,
        (repository.path, repository.name),
    ).fetchone()
    repo_id: UUID = _required(row)["id"]
    return repo_id


def save_report(
    conn: Connection[dict[str, Any]], repository: RepositoryRef, report: RunReport
) -> bool:
    """Persist a report idempotently. Returns True if newly created, False if it replaced one.

    A report for an unknown run id creates an 'unobserved' run (no hook evidence). A report for a
    run the hooks already observed attaches to that run without changing its observed state.
    Raises RunRepositoryConflict if the run id already belongs to another repository.
    """
    with conn.transaction():
        repository_id = upsert_repository(conn, repository)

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


# A run that is still 'running' but silent for this long is reported as 'stale': Claude Code does
# not fire Stop when the user interrupts, so a quiet run is probably abandoned.
STALE_AFTER_MINUTES = 30

_RUN_COLUMNS = f"""
    r.id AS run_id,
    CASE WHEN r.state = 'running'
              AND r.updated_at < now() - interval '{STALE_AFTER_MINUTES} minutes'
         THEN 'stale' ELSE r.state END AS state,
    r.created_at, r.updated_at, r.session_id, r.code_changed, r.changes_total AS files_changed,
    left(r.prompt, 300) AS prompt_excerpt,
    repo.id AS repository_id, repo.display_name AS repository_name, repo.path AS repository_path,
    (rep.run_id IS NOT NULL) AS has_report,
    rep.payload ->> 'task_status' AS task_status,
    rep.payload ->> 'title' AS title,
    rep.payload ->> 'summary' AS summary
"""
_RUN_FROM = """
    FROM runs r
    JOIN repositories repo ON repo.id = r.repository_id
    LEFT JOIN reports rep ON rep.run_id = r.id
"""

# History lists coding runs only: a run appears once file changes were observed or a report was
# received. Read-only prompts never become visible (and are deleted when they stop).
_VISIBLE = "(rep.run_id IS NOT NULL OR r.code_changed)"


def list_runs(conn: Connection[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    return conn.execute(
        f"SELECT {_RUN_COLUMNS} {_RUN_FROM} WHERE {_VISIBLE} "  # noqa: S608
        "ORDER BY r.created_at DESC LIMIT %s",
        (limit,),
    ).fetchall()


def get_run(conn: Connection[dict[str, Any]], run_id: UUID) -> dict[str, Any] | None:
    return conn.execute(
        f"""
        SELECT {_RUN_COLUMNS},
               sess.claude_session_id, r.prompt, r.prompt_id, r.stopped_at, r.stop_reason,
               r.baseline, r.changes_truncated, r.snapshot_at, r.event_count, r.usage,
               rep.payload AS report
        {_RUN_FROM}
        LEFT JOIN sessions sess ON sess.id = r.session_id
        WHERE r.id = %s
        """,  # noqa: S608
        (run_id,),
    ).fetchone()
