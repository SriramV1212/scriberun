"""Host-side monitor state: private storage, retention and pruning."""

from __future__ import annotations

import hashlib
import json
import os
import stat
import time
from pathlib import Path

import pytest

from scriberun.monitor.state import StateDir, safe_id


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def put_blob(state: StateDir, data: bytes) -> str:
    sha = hashlib.sha256(data).hexdigest()
    state.blobs.put(sha, data)
    return sha


def baseline_referencing(*shas: str) -> str:
    return json.dumps({"files": {f"f{i}": [1, 1, sha, "text"] for i, sha in enumerate(shas)}})


def test_state_is_private_at_every_level(tmp_path: Path) -> None:
    old_umask = os.umask(0o022)  # a permissive umask must not weaken the state directory
    try:
        home = tmp_path / "nested" / "home"
        state = StateDir(home)
        sha = put_blob(state, b"source code\n")
        state.save_baseline("run-1", "{}")
        state.save_session("sess-1", {"run_id": "run-1"})
    finally:
        os.umask(old_umask)
    for directory in (
        home,
        home / "blobs",
        home / "blobs" / sha[:2],
        home / "runs",
        home / "runs" / "run-1",
        home / "sessions",
    ):
        assert mode(directory) == 0o700, directory
    for file in (
        home / "blobs" / sha[:2] / sha,
        home / "runs" / "run-1" / "baseline.json",
        home / "sessions" / "sess-1.json",
    ):
        assert mode(file) == 0o600, file


def test_blobs_are_content_addressed_and_deduplicated(state: StateDir) -> None:
    sha = put_blob(state, b"same\n")
    assert put_blob(state, b"same\n") == sha
    assert state.blobs.get(sha) == b"same\n" and state.blobs.get("0" * 64) is None
    assert len(list((state.home / "blobs").rglob("*"))) == 2  # one directory, one file


def test_baseline_and_session_round_trip_and_delete(state: StateDir) -> None:
    state.save_baseline("run-1", '{"a": 1}')
    assert state.load_baseline("run-1") == '{"a": 1}'
    state.delete_baseline("run-1")
    assert state.load_baseline("run-1") is None
    state.save_session("s", {"run_id": "r", "finished": False})
    assert state.load_session("s") == {"run_id": "r", "finished": False}
    state.delete_session("s")
    assert state.load_session("s") is None
    assert state.load_session("never-existed") is None


def test_a_corrupt_session_pointer_reads_as_missing(state: StateDir) -> None:
    state.save_session("s", {"x": 1})
    state.session_path("s").write_text("{ not json")
    assert state.load_session("s") is None


@pytest.mark.parametrize("bad", ["", "../x", "a/b", "a b", "x" * 129, "ü", "a\x00b"])
def test_unsafe_ids_are_rejected(bad: str) -> None:
    with pytest.raises(ValueError):
        safe_id(bad)


def test_prune_removes_blobs_no_baseline_references(state: StateDir) -> None:
    kept, orphan = put_blob(state, b"kept\n"), put_blob(state, b"orphan\n")
    state.save_baseline("run-1", baseline_referencing(kept))
    state.prune()
    assert state.blobs.has(kept) and not state.blobs.has(orphan)


def test_prune_drops_stale_baselines_and_then_their_blobs(state: StateDir) -> None:
    sha = put_blob(state, b"old\n")
    state.save_baseline("old-run", baseline_referencing(sha))
    state.save_session("old-session", {"run_id": "old-run"})
    long_ago = time.time() - 30 * 86400
    for path in (state.baseline_path("old-run"), state.session_path("old-session")):
        os.utime(path, (long_ago, long_ago))
    state.prune(retention_days=7)
    assert state.load_baseline("old-run") is None
    assert state.load_session("old-session") is None
    assert not state.blobs.has(sha)


def test_prune_keeps_recent_baselines(state: StateDir) -> None:
    sha = put_blob(state, b"fresh\n")
    state.save_baseline("run-1", baseline_referencing(sha))
    state.prune(retention_days=7)
    assert state.load_baseline("run-1") is not None and state.blobs.has(sha)


def test_prune_discards_unreadable_baselines(state: StateDir) -> None:
    state.save_baseline("broken", "{ not json")
    state.prune()
    assert state.load_baseline("broken") is None


def test_retention_can_be_set_through_the_environment(
    state: StateDir, monkeypatch: pytest.MonkeyPatch
) -> None:
    state.save_baseline("run-1", baseline_referencing())
    two_days_ago = time.time() - 2 * 86400
    os.utime(state.baseline_path("run-1"), (two_days_ago, two_days_ago))
    monkeypatch.setenv("SCRIBERUN_RETENTION_DAYS", "1")
    state.prune()
    assert state.load_baseline("run-1") is None
    monkeypatch.setenv("SCRIBERUN_RETENTION_DAYS", "not-a-number")
    state.save_baseline("run-2", baseline_referencing())
    state.prune()  # falls back to the default instead of raising
    assert state.load_baseline("run-2") is not None


def test_prune_on_an_empty_home_is_a_noop(tmp_path: Path) -> None:
    StateDir(tmp_path / "nothing-here").prune()
