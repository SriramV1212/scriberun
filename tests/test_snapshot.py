"""Baselines and change detection, against real git repositories on disk."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from conftest import make_repo, write_file
from scriberun.monitor import snapshot
from scriberun.monitor.snapshot import Baseline, build_baseline, is_sensitive, scan
from scriberun.monitor.state import StateDir


def changes_by_path(result: snapshot.Snapshot) -> dict[str, snapshot.Change]:
    return {c.path: c for c in result.changes}


def test_unchanged_tree_has_no_changes(repo: Path, state: StateDir) -> None:
    baseline = build_baseline(repo, state.blobs)
    result = scan(repo, baseline, state.blobs)
    assert result.changes == [] and result.total_changed == 0
    assert baseline.status == "complete"
    assert set(baseline.files) == {"greeter.py"}


def test_modified_file_has_a_unified_diff(repo: Path, state: StateDir) -> None:
    baseline = build_baseline(repo, state.blobs)
    write_file(
        repo,
        "greeter.py",
        'def greet(n):\n    if not n:\n        raise ValueError\n    return "Hello, " + n\n',
    )
    (change,) = scan(repo, baseline, state.blobs).changes
    assert (change.path, change.change_type, change.content) == ("greeter.py", "modified", "text")
    assert change.diff is not None
    assert "--- a/greeter.py" in change.diff and "+++ b/greeter.py" in change.diff
    assert "+    if not n:" in change.diff
    assert (change.additions, change.deletions) == (2, 0)


def test_added_untracked_file(repo: Path, state: StateDir) -> None:
    baseline = build_baseline(repo, state.blobs)
    write_file(repo, "pkg/util.py", "def add(a, b):\n    return a + b\n")
    (change,) = scan(repo, baseline, state.blobs).changes
    assert (change.path, change.change_type) == ("pkg/util.py", "added")
    assert change.diff is not None and "--- /dev/null" in change.diff
    assert change.additions == 2 and change.deletions == 0


def test_deleted_file(repo: Path, state: StateDir) -> None:
    baseline = build_baseline(repo, state.blobs)
    (repo / "greeter.py").unlink()
    (change,) = scan(repo, baseline, state.blobs).changes
    assert (change.path, change.change_type) == ("greeter.py", "deleted")
    assert change.diff is not None and "+++ /dev/null" in change.diff
    assert change.deletions == 2 and change.additions == 0


def test_deleting_an_untracked_file_created_before_the_run(repo: Path, state: StateDir) -> None:
    write_file(repo, "scratch.txt", "keep me\n")
    baseline = build_baseline(repo, state.blobs)
    (repo / "scratch.txt").unlink()
    (change,) = scan(repo, baseline, state.blobs).changes
    assert (change.path, change.change_type) == ("scratch.txt", "deleted")


def test_preexisting_uncommitted_changes_are_not_attributed_to_the_run(
    repo: Path, state: StateDir
) -> None:
    # The developer already has a dirty tree: a modified tracked file and a new untracked one.
    write_file(repo, "greeter.py", "# edited by a human before the prompt\n")
    write_file(repo, "notes.txt", "my scratch notes\n")
    baseline = build_baseline(repo, state.blobs)

    assert scan(repo, baseline, state.blobs).changes == [], "dirty tree must not count as run work"

    write_file(repo, "other.py", "x = 1\n")
    only = changes_by_path(scan(repo, baseline, state.blobs))
    assert set(only) == {"other.py"}


def test_further_edits_to_a_dirty_file_show_only_the_runs_delta(
    repo: Path, state: StateDir
) -> None:
    write_file(repo, "greeter.py", "line one\nline two\n")  # pre-existing uncommitted edit
    baseline = build_baseline(repo, state.blobs)
    write_file(repo, "greeter.py", "line one\nline two\nline three\n")
    (change,) = scan(repo, baseline, state.blobs).changes
    assert change.diff is not None
    assert "+line three" in change.diff
    assert "Hello" not in change.diff, "the committed content must not leak into the diff"
    assert (change.additions, change.deletions) == (1, 0)


def test_gitignored_files_are_not_tracked(repo: Path, state: StateDir) -> None:
    write_file(repo, ".gitignore", "build/\n*.log\n")
    baseline = build_baseline(repo, state.blobs)
    write_file(repo, "build/out.js", "compiled\n")
    write_file(repo, "run.log", "noise\n")
    result = scan(repo, baseline, state.blobs)
    assert {c.path for c in result.changes} == set()  # .gitignore itself pre-dates the baseline


def test_touching_a_file_without_changing_it_is_not_a_change(repo: Path, state: StateDir) -> None:
    baseline = build_baseline(repo, state.blobs)
    original = (repo / "greeter.py").read_text()
    write_file(repo, "greeter.py", original)  # same content, new mtime
    assert scan(repo, baseline, state.blobs).changes == []


def test_binary_files_are_reported_without_content_or_diff(repo: Path, state: StateDir) -> None:
    write_file(repo, "logo.bin", b"\x00\x01\x02binary")
    baseline = build_baseline(repo, state.blobs)
    assert baseline.skipped["binary"] == 1
    write_file(repo, "logo.bin", b"\x00\x01\x02changed!")
    (change,) = scan(repo, baseline, state.blobs).changes
    assert (change.change_type, change.content, change.diff) == ("modified", "binary", None)


def test_sensitive_files_are_hashed_but_never_copied_or_diffed(repo: Path, state: StateDir) -> None:
    write_file(repo, ".env", "API_TOKEN=super-secret-value\n")
    baseline = build_baseline(repo, state.blobs)
    assert baseline.files[".env"].kind == "sensitive"
    assert baseline.skipped["sensitive"] == 1
    write_file(repo, ".env", "API_TOKEN=another-secret-value\n")
    (change,) = scan(repo, baseline, state.blobs).changes
    assert (change.path, change.change_type, change.content) == (".env", "modified", "sensitive")
    assert change.diff is None and change.additions == 0

    stored = b"".join(p.read_bytes() for p in (state.home / "blobs").rglob("*") if p.is_file())
    assert b"super-secret-value" not in stored and b"another-secret-value" not in stored


def test_oversize_files_are_tracked_by_hash_only(
    repo: Path, state: StateDir, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(snapshot, "MAX_FILE_BYTES", 100)
    write_file(repo, "big.txt", "a" * 500)
    baseline = build_baseline(repo, state.blobs)
    write_file(repo, "big.txt", "b" * 500)
    (change,) = scan(repo, baseline, state.blobs).changes
    assert (change.content, change.diff) == ("oversize", None)


def test_symlinks_are_ignored(repo: Path, state: StateDir, tmp_path: Path) -> None:
    outside = tmp_path / "outside.txt"
    outside.write_text("outside the repo\n")
    baseline = build_baseline(repo, state.blobs)
    os.symlink(outside, repo / "link.txt")
    assert scan(repo, baseline, state.blobs).changes == []


def test_non_git_directory_is_reported_as_unavailable(tmp_path: Path, state: StateDir) -> None:
    plain = tmp_path / "plain"
    plain.mkdir()
    baseline = build_baseline(plain, state.blobs)
    assert baseline.status == "unavailable" and baseline.note
    assert scan(plain, baseline, state.blobs).changes == []


def test_missing_trailing_newline_is_visible_in_the_diff(repo: Path, state: StateDir) -> None:
    write_file(repo, "a.txt", "one\n")
    baseline = build_baseline(repo, state.blobs)
    write_file(repo, "a.txt", "one")
    (change,) = scan(repo, baseline, state.blobs).changes
    assert change.diff is not None and "No newline at end of file" in change.diff


def test_file_cap_marks_the_baseline_partial(
    tmp_path: Path, state: StateDir, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(snapshot, "MAX_TRACKED_FILES", 3)
    repo = make_repo(tmp_path / "many", {f"f{i}.txt": f"{i}\n" for i in range(6)})
    baseline = build_baseline(repo, state.blobs)
    assert baseline.status == "partial" and len(baseline.files) == 3
    assert baseline.note and "first 3" in baseline.note


def test_blob_budget_marks_files_as_undiffable(
    tmp_path: Path, state: StateDir, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(snapshot, "MAX_BASELINE_BLOB_BYTES", 10)
    repo = make_repo(tmp_path / "budget", {"a.txt": "x" * 8 + "\n", "b.txt": "y" * 50 + "\n"})
    baseline = build_baseline(repo, state.blobs)
    assert baseline.status == "partial" and baseline.skipped["budget"] == 1
    write_file(repo, "b.txt", "z" * 50 + "\n")
    (change,) = scan(repo, baseline, state.blobs).changes
    assert (change.path, change.content, change.diff) == ("b.txt", "budget", None)


def test_changed_file_cap_truncates_and_reports_the_total(
    tmp_path: Path, state: StateDir, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(snapshot, "MAX_CHANGED_FILES", 2)
    repo = make_repo(tmp_path / "r", {"seed.txt": "s\n"})
    baseline = build_baseline(repo, state.blobs)
    for name in "abcd":
        write_file(repo, f"{name}.txt", "new\n")
    result = scan(repo, baseline, state.blobs)
    assert result.total_changed == 4 and len(result.changes) == 2 and result.truncated


def test_oversized_diffs_are_truncated(
    repo: Path, state: StateDir, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(snapshot, "MAX_DIFF_BYTES", 200)
    baseline = build_baseline(repo, state.blobs)
    write_file(repo, "big.py", "".join(f"line {i}\n" for i in range(500)))
    (change,) = scan(repo, baseline, state.blobs).changes
    assert change.diff_truncated and change.diff is not None and "diff truncated" in change.diff
    assert change.additions == 500


def test_total_diff_budget_drops_later_diffs_deterministically(
    tmp_path: Path, state: StateDir, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(snapshot, "MAX_TOTAL_DIFF_BYTES", 150)
    repo = make_repo(tmp_path / "r", {"seed.txt": "s\n"})
    baseline = build_baseline(repo, state.blobs)
    for name in ("a", "b", "c"):
        write_file(repo, f"{name}.txt", f"{name} content\n")
    changes = changes_by_path(scan(repo, baseline, state.blobs))
    assert changes["a.txt"].diff is not None
    assert changes["c.txt"].diff is None and changes["c.txt"].content == "budget"


def test_nul_bytes_after_the_binary_sniff_window_do_not_reach_the_diff(
    repo: Path, state: StateDir
) -> None:
    baseline = build_baseline(repo, state.blobs)
    write_file(repo, "odd.txt", b"a" * 9000 + b"\x00tail\n")
    (change,) = scan(repo, baseline, state.blobs).changes
    assert change.diff is not None and "\x00" not in change.diff


def test_baseline_survives_a_json_round_trip(repo: Path, state: StateDir) -> None:
    baseline = build_baseline(repo, state.blobs)
    restored = Baseline.from_json(baseline.to_json())
    assert restored.files == baseline.files and restored.info() == baseline.info()
    with pytest.raises(ValueError):
        Baseline.from_json('{"version": 99}')


def _fingerprint(root: Path) -> dict[str, tuple[int, int]]:
    """(size, mtime) of every file under root, including .git."""
    return {
        str(p.relative_to(root)): (p.stat().st_size, p.stat().st_mtime_ns)
        for p in root.rglob("*")
        if p.is_file()
    }


def test_monitoring_is_read_only_toward_the_repository(repo: Path, state: StateDir) -> None:
    write_file(repo, "dirty.txt", "pre-existing\n")
    before = _fingerprint(repo)
    baseline = build_baseline(repo, state.blobs)
    scan(repo, baseline, state.blobs)
    assert _fingerprint(repo) == before, "baseline/scan changed something in the repository"
    assert repo not in state.home.parents, "monitor state must live outside the repository"


@pytest.mark.parametrize(
    "path",
    [".env", ".env.local", "config/.env.production", "certs/server.pem", "id_rsa", "a/id_ed25519.pub",
     "keys/service.key", "terraform.tfstate", ".aws/credentials", "x/.ssh/config", "secrets.yaml",
     ".npmrc", "store.kdbx", "creds/credentials.json"],
)  # fmt: skip
def test_sensitive_path_patterns(path: str) -> None:
    assert is_sensitive(path)


@pytest.mark.parametrize(
    "path", [".env.example", "src/env.py", "README.md", "app/secrets_manager.py", "keyboard.txt"]
)
def test_ordinary_paths_are_not_sensitive(path: str) -> None:
    assert not is_sensitive(path)
