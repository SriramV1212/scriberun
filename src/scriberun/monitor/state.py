"""Host-side monitor state under ``SCRIBERUN_HOME`` (default ``~/.scriberun``).

Layout::

    blobs/<aa>/<sha256>        copies of baseline text files (content-addressed, shared)
    runs/<run_id>/baseline.json  per-run baseline manifest (hashes and metadata, no content)
    sessions/<session_id>.json   pointer from a Claude session to its current run

The directory is created ``0700`` and files ``0600``: baseline copies are source code. Baselines
exist only while a run is active; they are deleted when it finishes, and anything older than the
retention period (and any blob no remaining baseline references) is pruned on the next run.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any

DEFAULT_RETENTION_DAYS = 7
_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,128}$")


def state_home() -> Path:
    raw = os.environ.get("SCRIBERUN_HOME")
    return Path(raw) if raw else Path.home() / ".scriberun"


def safe_id(value: str) -> str:
    """Ids from hook input become file names: only allow a conservative alphabet."""
    if not _ID_PATTERN.match(value):
        raise ValueError("unsafe identifier")
    return value


def _private_dirs(directory: Path, home: Path) -> None:
    """Create ``directory`` and every parent up to ``home`` as 0700.

    ``Path.mkdir(mode=...)`` applies the mode to the leaf only, so each level is set explicitly.
    """
    home.parent.mkdir(parents=True, exist_ok=True)
    chain = [directory, *directory.parents]
    for level in reversed(chain[: chain.index(home) + 1]):
        if not level.exists():
            level.mkdir(mode=0o700)
        os.chmod(level, 0o700)


def _atomic_write(path: Path, data: bytes, home: Path) -> None:
    _private_dirs(path.parent, home)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".tmp-")
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


class BlobStore:
    """Content-addressed store for baseline copies of text files."""

    def __init__(self, directory: Path, home: Path) -> None:
        self.directory = directory
        self.home = home

    def _path(self, sha: str) -> Path:
        return self.directory / sha[:2] / sha

    def has(self, sha: str) -> bool:
        return self._path(sha).is_file()

    def put(self, sha: str, data: bytes) -> None:
        if not self.has(sha):
            _atomic_write(self._path(sha), data, self.home)

    def get(self, sha: str) -> bytes | None:
        try:
            return self._path(sha).read_bytes()
        except OSError:
            return None

    def sweep(self, keep: set[str]) -> int:
        """Delete every blob whose hash is not in ``keep``. Returns how many were removed."""
        removed = 0
        if not self.directory.is_dir():
            return 0
        for sub in self.directory.iterdir():
            if not sub.is_dir():
                continue
            for blob in sub.iterdir():
                if blob.name not in keep and not blob.name.startswith(".tmp-"):
                    with contextlib.suppress(OSError):
                        blob.unlink()
                        removed += 1
        return removed


class StateDir:
    def __init__(self, home: Path | None = None) -> None:
        self.home = home or state_home()
        self.blobs = BlobStore(self.home / "blobs", self.home)

    # -- baselines -------------------------------------------------------------------------

    def baseline_path(self, run_id: str) -> Path:
        return self.home / "runs" / safe_id(run_id) / "baseline.json"

    def save_baseline(self, run_id: str, raw: str) -> None:
        _atomic_write(self.baseline_path(run_id), raw.encode("utf-8"), self.home)

    def load_baseline(self, run_id: str) -> str | None:
        try:
            return self.baseline_path(run_id).read_text(encoding="utf-8")
        except OSError:
            return None

    def delete_baseline(self, run_id: str) -> None:
        shutil.rmtree(self.baseline_path(run_id).parent, ignore_errors=True)

    # -- session -> run pointer -----------------------------------------------------------

    def session_path(self, session_id: str) -> Path:
        return self.home / "sessions" / f"{safe_id(session_id)}.json"

    def save_session(self, session_id: str, data: dict[str, Any]) -> None:
        _atomic_write(self.session_path(session_id), json.dumps(data).encode("utf-8"), self.home)

    def load_session(self, session_id: str) -> dict[str, Any] | None:
        try:
            value = json.loads(self.session_path(session_id).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return value if isinstance(value, dict) else None

    def delete_session(self, session_id: str) -> None:
        with contextlib.suppress(OSError):
            self.session_path(session_id).unlink()

    # -- retention -------------------------------------------------------------------------

    def prune(self, retention_days: int | None = None, now: float | None = None) -> None:
        """Drop stale baselines and session pointers, then blobs nothing references."""
        days = retention_days
        if days is None:
            try:
                days = int(os.environ.get("SCRIBERUN_RETENTION_DAYS", DEFAULT_RETENTION_DAYS))
            except ValueError:
                days = DEFAULT_RETENTION_DAYS
        cutoff = (now or time.time()) - days * 86400

        runs_dir = self.home / "runs"
        referenced: set[str] = set()
        if runs_dir.is_dir():
            for run_dir in runs_dir.iterdir():
                manifest = run_dir / "baseline.json"
                try:
                    if manifest.stat().st_mtime < cutoff:
                        shutil.rmtree(run_dir, ignore_errors=True)
                        continue
                    files = json.loads(manifest.read_text(encoding="utf-8"))["files"]
                    referenced.update(v[2] for v in files.values())
                except (OSError, ValueError, KeyError):
                    shutil.rmtree(run_dir, ignore_errors=True)  # unreadable: cannot be used
        sessions_dir = self.home / "sessions"
        if sessions_dir.is_dir():
            for pointer in sessions_dir.iterdir():
                with contextlib.suppress(OSError):
                    if pointer.stat().st_mtime < cutoff:
                        pointer.unlink()
        self.blobs.sweep(referenced)
