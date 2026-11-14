"""Per-run file baselines and change detection.

A *baseline* records the working-tree state of a repository when a prompt is submitted: a hash for
every tracked-or-untracked-not-ignored file, plus a private copy of small text files so a diff can
be produced later. Comparing the tree to the baseline yields exactly what changed *during the
run*, so edits that were already uncommitted before the prompt are never attributed to it (and a
plain ``git diff HEAD`` would get this wrong).

Never writes to the monitored repository. Binary, oversized and sensitive files are tracked by
hash only: their content is not copied and no diff is produced.
"""

from __future__ import annotations

import difflib
import fnmatch
import hashlib
import json
import os
import stat
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from scriberun.monitor.state import BlobStore

MAX_FILE_BYTES = 1024 * 1024  # larger files are hashed but not copied or diffed
MAX_TRACKED_FILES = 20_000
MAX_BASELINE_BLOB_BYTES = 64 * 1024 * 1024  # total new text content copied per baseline
MAX_DIFF_BYTES = 200_000  # per file
MAX_DIFF_LINES = 20_000  # difflib is quadratic in the worst case; skip pathological inputs
MAX_TOTAL_DIFF_BYTES = 2 * 1024 * 1024  # per snapshot
MAX_CHANGED_FILES = 500  # per snapshot
_BINARY_SNIFF_BYTES = 8192
_HASH_CHUNK = 1024 * 1024
BASELINE_VERSION = 1

# Content kinds. Only "text" is copied and diffed.
TEXT, BINARY, OVERSIZE, SENSITIVE, BUDGET = "text", "binary", "oversize", "sensitive", "budget"

_SENSITIVE_NAMES = (
    ".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore", "*.kdbx",
    "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*", ".netrc", ".npmrc", ".pypirc",
    ".htpasswd", "credentials", "credentials.*", "secrets.*", "*.tfstate", "*.tfstate.*",
    "*.gpg", "*.asc",
)  # fmt: skip
_SENSITIVE_EXCEPTIONS = (".env.example", ".env.sample", ".env.template", ".env.dist")
_SENSITIVE_DIRS = {".ssh", ".aws", ".gnupg", ".kube", ".docker"}


def is_sensitive(rel_path: str) -> bool:
    """Best-effort: files likely to hold credentials are never copied, diffed or stored."""
    parts = rel_path.split("/")
    name = parts[-1].lower()
    if name in _SENSITIVE_EXCEPTIONS:
        return False
    if any(p.lower() in _SENSITIVE_DIRS for p in parts[:-1]):
        return True
    return any(fnmatch.fnmatchcase(name, pattern) for pattern in _SENSITIVE_NAMES)


@dataclass(frozen=True)
class Entry:
    """What the baseline knows about one file."""

    size: int
    mtime_ns: int
    sha256: str
    kind: str


@dataclass
class Baseline:
    root: str
    created_at: float
    files: dict[str, Entry]
    status: str = "complete"  # complete | partial | unavailable
    note: str | None = None
    skipped: dict[str, int] = field(
        default_factory=lambda: {BINARY: 0, OVERSIZE: 0, SENSITIVE: 0, BUDGET: 0}
    )

    def to_json(self) -> str:
        return json.dumps(
            {
                "version": BASELINE_VERSION,
                "root": self.root,
                "created_at": self.created_at,
                "status": self.status,
                "note": self.note,
                "skipped": self.skipped,
                "files": {p: [e.size, e.mtime_ns, e.sha256, e.kind] for p, e in self.files.items()},
            }
        )

    @classmethod
    def from_json(cls, raw: str) -> Baseline:
        data: dict[str, Any] = json.loads(raw)
        if data.get("version") != BASELINE_VERSION:
            raise ValueError("unsupported baseline version")
        return cls(
            root=data["root"],
            created_at=data["created_at"],
            status=data["status"],
            note=data.get("note"),
            skipped=data["skipped"],
            files={p: Entry(*v) for p, v in data["files"].items()},
        )

    def info(self) -> dict[str, Any]:
        """The summary the API stores (no paths, no content)."""
        return {
            "status": self.status,
            "tracked_files": len(self.files),
            "skipped": self.skipped,
            "note": self.note,
        }


@dataclass
class Change:
    path: str
    change_type: str  # added | modified | deleted
    content: str  # text | binary | oversize | sensitive | budget
    diff: str | None = None
    additions: int = 0
    deletions: int = 0
    diff_truncated: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "path": self.path,
            "change_type": self.change_type,
            "content": self.content,
            "diff": self.diff,
            "additions": self.additions,
            "deletions": self.deletions,
            "diff_truncated": self.diff_truncated,
        }


@dataclass
class Snapshot:
    taken_at: float
    changes: list[Change]
    total_changed: int
    truncated: bool

    def to_dict(self, taken_at_iso: str) -> dict[str, Any]:
        return {
            "taken_at": taken_at_iso,
            "files": [c.to_dict() for c in self.changes],
            "total_changed": self.total_changed,
            "truncated": self.truncated,
        }


# ---------------------------------------------------------------------------------------------
# File discovery and classification
# ---------------------------------------------------------------------------------------------


def list_repo_files(root: Path) -> list[str] | None:
    """Tracked plus untracked-but-not-ignored files (repo-relative, forward slashes).

    Returns ``None`` when ``root`` is not a git repository, so the caller can say so honestly
    instead of guessing which directories to walk.
    """
    try:
        out = subprocess.run(  # noqa: S603 - fixed argv, no shell
            [  # noqa: S607
                "git",
                "-C",
                str(root),
                "ls-files",
                "-z",
                "--cached",
                "--others",
                "--exclude-standard",
            ],  # fmt: skip
            capture_output=True,
            timeout=30,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if out.returncode != 0:
        return None
    names = {n.decode("utf-8", errors="surrogateescape") for n in out.stdout.split(b"\0") if n}
    return sorted(names)


def _lstat_regular(path: Path) -> os.stat_result | None:
    """``lstat`` that returns None for missing files, symlinks and anything not a regular file."""
    try:
        st = os.lstat(path)
    except OSError:
        return None
    return st if stat.S_ISREG(st.st_mode) else None


def _hash_stream(path: Path) -> str | None:
    digest = hashlib.sha256()
    try:
        with open(path, "rb") as handle:
            while chunk := handle.read(_HASH_CHUNK):
                digest.update(chunk)
    except OSError:
        return None
    return digest.hexdigest()


def _classify(
    root: Path, rel: str, st: os.stat_result, blobs: BlobStore | None, budget: list[int]
) -> Entry | None:
    """Hash a file and decide whether its content may be copied.

    ``blobs`` is None when scanning (current content is read directly for the diff, so nothing
    is stored). ``budget`` is a one-item list holding the remaining blob bytes (mutated).
    """
    path = root / rel
    if is_sensitive(rel):
        sha = _hash_stream(path)
        return Entry(st.st_size, st.st_mtime_ns, sha, SENSITIVE) if sha else None
    if st.st_size > MAX_FILE_BYTES:
        sha = _hash_stream(path)
        return Entry(st.st_size, st.st_mtime_ns, sha, OVERSIZE) if sha else None
    try:
        data = path.read_bytes()
    except OSError:
        return None
    sha = hashlib.sha256(data).hexdigest()
    if b"\0" in data[:_BINARY_SNIFF_BYTES]:
        return Entry(st.st_size, st.st_mtime_ns, sha, BINARY)
    if blobs is None or blobs.has(sha):
        return Entry(st.st_size, st.st_mtime_ns, sha, TEXT)
    if len(data) > budget[0]:
        return Entry(st.st_size, st.st_mtime_ns, sha, BUDGET)
    blobs.put(sha, data)
    budget[0] -= len(data)
    return Entry(st.st_size, st.st_mtime_ns, sha, TEXT)


def build_baseline(root: Path, blobs: BlobStore) -> Baseline:
    """Capture the current working tree as the run's starting state."""
    names = list_repo_files(root)
    baseline = Baseline(root=str(root), created_at=time.time(), files={})
    if names is None:
        baseline.status = "unavailable"
        baseline.note = "Not a git repository: file changes cannot be tracked."
        return baseline

    budget = [MAX_BASELINE_BLOB_BYTES]
    for index, rel in enumerate(names):
        if index >= MAX_TRACKED_FILES:
            baseline.status = "partial"
            baseline.note = f"Only the first {MAX_TRACKED_FILES} files were tracked."
            break
        st = _lstat_regular(root / rel)
        if st is None:
            continue
        entry = _classify(root, rel, st, blobs, budget)
        if entry is None:
            continue
        baseline.files[rel] = entry
        if entry.kind != TEXT:
            baseline.skipped[entry.kind] += 1
    if baseline.skipped[BUDGET] and baseline.status == "complete":
        baseline.status = "partial"
        baseline.note = "Baseline size budget reached: some files cannot be diffed."
    return baseline


# ---------------------------------------------------------------------------------------------
# Change detection
# ---------------------------------------------------------------------------------------------


def _lines(text: str) -> list[str]:
    """Split into lines the way git shows them, marking a missing final newline."""
    lines = text.splitlines(keepends=True)
    if lines and not lines[-1].endswith("\n"):
        lines[-1] += "\n\\ No newline at end of file\n"
    return lines


def make_diff(rel: str, old: str, new: str, *, added: bool, deleted: bool) -> tuple[str, int, int]:
    old_lines, new_lines = _lines(old), _lines(new)
    diff = difflib.unified_diff(
        old_lines,
        new_lines,
        fromfile="/dev/null" if added else f"a/{rel}",
        tofile="/dev/null" if deleted else f"b/{rel}",
        n=3,
    )
    text = "".join(diff)
    additions = deletions = 0
    for line in text.splitlines():
        if line.startswith("+") and not line.startswith("+++"):
            additions += 1
        elif line.startswith("-") and not line.startswith("---"):
            deletions += 1
    return text, additions, deletions


def _decode(data: bytes) -> str:
    # PostgreSQL text cannot hold NUL bytes; a NUL past the binary sniff window becomes U+FFFD.
    return data.decode("utf-8", errors="replace").replace("\x00", "\ufffd")


def _read_text(path: Path) -> str | None:
    try:
        return _decode(path.read_bytes())
    except OSError:
        return None


def _bound_diff(text: str) -> tuple[str, bool]:
    raw = text.encode("utf-8")
    if len(raw) <= MAX_DIFF_BYTES:
        return text, False
    return raw[:MAX_DIFF_BYTES].decode("utf-8", errors="ignore") + "\n… diff truncated …\n", True


def _build_change(
    root: Path, rel: str, old: Entry | None, new: Entry | None, blobs: BlobStore
) -> Change:
    change_type = "added" if old is None else "deleted" if new is None else "modified"
    kind = (new or old).kind  # type: ignore[union-attr]
    if old is not None and new is not None and old.kind != new.kind:
        kind = new.kind if new.kind != TEXT else old.kind
    change = Change(rel, change_type, kind)
    if kind != TEXT:
        return change  # recorded by path and type only

    old_text = ""
    if old is not None:
        stored = blobs.get(old.sha256)
        if stored is None:
            change.content = BUDGET  # baseline copy was not kept
            return change
        old_text = _decode(stored)
    new_text = ""
    if new is not None:
        read = _read_text(root / rel)
        if read is None:
            change.content = BUDGET
            return change
        new_text = read

    if max(old_text.count("\n"), new_text.count("\n")) > MAX_DIFF_LINES:
        change.content = OVERSIZE
        return change
    text, change.additions, change.deletions = make_diff(
        rel, old_text, new_text, added=old is None, deleted=new is None
    )
    change.diff, change.diff_truncated = _bound_diff(text)
    return change


def scan(root: Path, baseline: Baseline, blobs: BlobStore) -> Snapshot:
    """Compare the working tree with the baseline.

    Files whose size and mtime match the baseline are assumed unchanged (as git does); everything
    else is re-hashed, so a ``touch`` is not reported as a change.
    """
    taken_at = time.time()
    current = list_repo_files(root)
    if current is None:
        return Snapshot(taken_at, [], 0, False)

    changes: list[Change] = []
    seen: set[str] = set()
    budget = [MAX_BASELINE_BLOB_BYTES]
    for rel in current:
        st = _lstat_regular(root / rel)
        if st is None:
            continue  # tracked-but-missing files fall through to the deleted check below
        seen.add(rel)
        old = baseline.files.get(rel)
        if old is not None and old.size == st.st_size and old.mtime_ns == st.st_mtime_ns:
            continue
        new = _classify(root, rel, st, None, budget)
        if new is None:
            continue
        if old is not None and old.sha256 == new.sha256:
            continue
        changes.append(_build_change(root, rel, old, new, blobs))

    for rel, old in baseline.files.items():
        if rel not in seen and _lstat_regular(root / rel) is None:
            changes.append(_build_change(root, rel, old, None, blobs))

    changes.sort(key=lambda c: c.path)
    total = len(changes)
    truncated = total > MAX_CHANGED_FILES
    kept = changes[:MAX_CHANGED_FILES]

    used = 0
    for change in kept:  # enforce the per-snapshot diff budget deterministically (path order)
        if change.diff is None:
            continue
        size = len(change.diff.encode("utf-8"))
        if used + size > MAX_TOTAL_DIFF_BYTES:
            change.diff = None
            change.additions = change.deletions = 0
            change.content = BUDGET
        else:
            used += size
    return Snapshot(taken_at, kept, total, truncated)
