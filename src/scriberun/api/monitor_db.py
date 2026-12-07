"""Persistence for hook-observed runs: starts, activity events, change snapshots, finishes."""

from __future__ import annotations

import logging
from typing import Any
from uuid import UUID

from psycopg import Connection
from psycopg.types.json import Jsonb

from scriberun.api.db import RunRepositoryConflict, _required, get_run, upsert_repository
from scriberun.monitor_schemas import (
    ChangeSnapshot,
    EventSubmission,
    RunFinish,
    RunStart,
    RunUsage,
)

log = logging.getLogger("scriberun.monitor")

MAX_EVENTS_PER_RUN = 5000
Row = dict[str, Any]


def start_run(conn: Connection[Row], start: RunStart) -> str:
    """Create the observed run (idempotent). Returns ``created`` or ``exists``.

    If a report already created the run (``unobserved``) the run is upgraded to observed. Raises
    ``RunRepositoryConflict`` if the id belongs to another repository.
    """
    with conn.transaction():
        repository_id = upsert_repository(conn, start.repository)
        session = _required(
            conn.execute(
                """
                INSERT INTO sessions (repository_id, claude_session_id) VALUES (%s, %s)
                ON CONFLICT (repository_id, claude_session_id)
                    DO UPDATE SET last_seen_at = now()
                RETURNING id
                """,
                (repository_id, start.claude_session_id),
            ).fetchone()
        )["id"]
        inserted = conn.execute(
            """
            INSERT INTO runs (id, repository_id, state, session_id, prompt_id, prompt, baseline)
            VALUES (%s, %s, 'running', %s, %s, %s, %s)
            ON CONFLICT (id) DO NOTHING
            RETURNING id
            """,
            (
                start.run_id,
                repository_id,
                session,
                start.prompt_id,
                start.prompt,
                Jsonb(start.baseline.model_dump(mode="json")),
            ),
        ).fetchone()
        if inserted is not None:
            return "created"
        owner = _required(
            conn.execute(
                "SELECT repository_id FROM runs WHERE id = %s FOR UPDATE", (start.run_id,)
            ).fetchone()
        )
        if owner["repository_id"] != repository_id:
            raise RunRepositoryConflict(str(start.run_id))
        conn.execute(
            """
            UPDATE runs SET state = 'running', session_id = %s, prompt_id = %s, prompt = %s,
                            baseline = %s, updated_at = now()
            WHERE id = %s AND state = 'unobserved'
            """,
            (
                session,
                start.prompt_id,
                start.prompt,
                Jsonb(start.baseline.model_dump(mode="json")),
                start.run_id,
            ),
        )
        return "exists"


def _lock_run(conn: Connection[Row], run_id: UUID) -> Row | None:
    return conn.execute(
        "SELECT id, state, snapshot_at, event_count, code_changed FROM runs "
        "WHERE id = %s FOR UPDATE",
        (run_id,),
    ).fetchone()


def _apply_snapshot(conn: Connection[Row], run: Row, snapshot: ChangeSnapshot) -> bool:
    """Replace the run's change set; a snapshot older than the stored one is ignored."""
    run_id = run["id"]
    if run["snapshot_at"] is not None and snapshot.taken_at < run["snapshot_at"]:
        return False
    paths = [f.path for f in snapshot.files]
    conn.execute("DELETE FROM file_changes WHERE run_id = %s AND path <> ALL(%s)", (run_id, paths))
    with conn.cursor() as cur:
        cur.executemany(
            """
            INSERT INTO file_changes
                (run_id, path, change_type, content, diff, additions, deletions, diff_truncated)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (run_id, path) DO UPDATE
                SET change_type = EXCLUDED.change_type, content = EXCLUDED.content,
                    diff = EXCLUDED.diff, additions = EXCLUDED.additions,
                    deletions = EXCLUDED.deletions, diff_truncated = EXCLUDED.diff_truncated,
                    updated_at = now()
            WHERE (file_changes.change_type, file_changes.content, file_changes.diff,
                   file_changes.diff_truncated)
                  IS DISTINCT FROM
                  (EXCLUDED.change_type, EXCLUDED.content, EXCLUDED.diff, EXCLUDED.diff_truncated)
            """,
            [
                (
                    run_id,
                    f.path,
                    f.change_type,
                    f.content,
                    f.diff,
                    f.additions,
                    f.deletions,
                    f.diff_truncated,
                )
                for f in snapshot.files
            ],
        )
    conn.execute(
        """
        UPDATE runs SET snapshot_at = %s, changes_total = %s, changes_truncated = %s,
                        code_changed = code_changed OR %s
        WHERE id = %s
        """,
        (
            snapshot.taken_at,
            snapshot.total_changed,
            snapshot.truncated,
            snapshot.total_changed > 0,
            run_id,
        ),
    )
    return True


def add_event(conn: Connection[Row], run_id: UUID, submission: EventSubmission) -> bool:
    """Record an activity event and/or a change snapshot. False if the run does not exist."""
    with conn.transaction():
        run = _lock_run(conn, run_id)
        if run is None:
            return False
        event = submission.event
        if event is not None:
            if run["event_count"] >= MAX_EVENTS_PER_RUN:
                log.warning(
                    "event dropped: run reached its event limit", extra={"run_id": str(run_id)}
                )
            else:
                conn.execute(
                    """
                    INSERT INTO events (run_id, occurred_at, event_type, tool_name, status,
                                        summary, detail)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        run_id,
                        event.occurred_at,
                        event.type,
                        event.tool_name,
                        event.status,
                        event.summary,
                        Jsonb(event.detail.model_dump(mode="json")),
                    ),
                )
                conn.execute(
                    "UPDATE runs SET event_count = event_count + 1 WHERE id = %s", (run_id,)
                )
        if submission.changes is not None:
            _apply_snapshot(conn, run, submission.changes)
        conn.execute("UPDATE runs SET updated_at = now() WHERE id = %s", (run_id,))
        return True


def finish_run(conn: Connection[Row], run_id: UUID, finish: RunFinish) -> str:
    """Close a run. Returns ``finished``, ``discarded`` or ``not_found``.

    A run in which no file change was observed and no report was received is not a coding run:
    it is deleted (prompt, events and all) instead of being retained.
    """
    with conn.transaction():
        run = _lock_run(conn, run_id)
        if run is None:
            return "not_found"
        if finish.changes is not None:
            _apply_snapshot(conn, run, finish.changes)
        current = _required(
            conn.execute(
                """
                SELECT r.state, r.code_changed, (rep.run_id IS NOT NULL) AS has_report
                FROM runs r LEFT JOIN reports rep ON rep.run_id = r.id WHERE r.id = %s
                """,
                (run_id,),
            ).fetchone()
        )
        if not current["code_changed"] and not current["has_report"]:
            conn.execute("DELETE FROM runs WHERE id = %s", (run_id,))
            return "discarded"
        if current["state"] in {"running", "unobserved"}:
            conn.execute(
                """
                UPDATE runs SET state = %s, stop_reason = %s, stopped_at = now(),
                                updated_at = now()
                WHERE id = %s
                """,
                (finish.state, finish.reason, run_id),
            )
        else:
            conn.execute("UPDATE runs SET updated_at = now() WHERE id = %s", (run_id,))
        return "finished"


def set_usage(conn: Connection[Row], run_id: UUID, usage: RunUsage) -> bool:
    """Store development-only token metrics (replaces earlier ones). False if no such run."""
    row = conn.execute(
        "UPDATE runs SET usage = %s WHERE id = %s RETURNING id",
        (Jsonb(usage.model_dump(mode="json")), run_id),
    ).fetchone()
    return row is not None


# -- reads ---------------------------------------------------------------------------------


def run_exists(conn: Connection[Row], run_id: UUID) -> bool:
    return conn.execute("SELECT 1 FROM runs WHERE id = %s", (run_id,)).fetchone() is not None


def list_events(conn: Connection[Row], run_id: UUID, limit: int) -> tuple[list[Row], int] | None:
    """The latest ``limit`` events in time order, plus the stored total. None if no such run."""
    head = conn.execute("SELECT event_count FROM runs WHERE id = %s", (run_id,)).fetchone()
    if head is None:
        return None
    rows = conn.execute(
        """
        SELECT * FROM (
            SELECT id, occurred_at, event_type, tool_name, status, summary, detail
            FROM events WHERE run_id = %s ORDER BY occurred_at DESC, id DESC LIMIT %s
        ) latest ORDER BY occurred_at, id
        """,
        (run_id, limit),
    ).fetchall()
    return rows, int(head["event_count"])


def list_files(conn: Connection[Row], run_id: UUID) -> tuple[list[Row], Row] | None:
    """Changed files (without diffs) and the run's snapshot summary. None if no such run."""
    head = conn.execute(
        "SELECT snapshot_at, changes_total, changes_truncated FROM runs WHERE id = %s", (run_id,)
    ).fetchone()
    if head is None:
        return None
    rows = conn.execute(
        """
        SELECT path, change_type, content, additions, deletions, diff_truncated, updated_at,
               (diff IS NOT NULL) AS has_diff
        FROM file_changes WHERE run_id = %s ORDER BY path
        """,
        (run_id,),
    ).fetchall()
    return rows, head


def read_bundle(
    conn: Connection[Row], run_id: UUID
) -> tuple[Row, tuple[list[Row], int], tuple[list[Row], Row], list[Row]] | None:
    """A run with its events, changed files and diffs, all from one point in time.

    A separate query for each part would let a live run change in between (an event that is not
    counted yet, a file whose diff differs from its listed line counts). One repeatable-read,
    read-only transaction takes a single snapshot of the database for all of them. Returns None if
    there is no such run.
    """
    with conn.transaction():
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        run = get_run(conn, run_id)
        events = list_events(conn, run_id, MAX_EVENTS_PER_RUN)
        files = list_files(conn, run_id)
        diffs = conn.execute(
            """
            SELECT path, change_type, content, diff, additions, deletions, diff_truncated,
                   updated_at
            FROM file_changes WHERE run_id = %s AND diff IS NOT NULL ORDER BY path
            """,
            (run_id,),
        ).fetchall()
    if run is None or events is None or files is None:
        return None
    return run, events, files, diffs


def get_file(conn: Connection[Row], run_id: UUID, path: str) -> Row | None:
    return conn.execute(
        """
        SELECT path, change_type, content, diff, additions, deletions, diff_truncated, updated_at
        FROM file_changes WHERE run_id = %s AND path = %s
        """,
        (run_id, path),
    ).fetchone()
