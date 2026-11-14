"""``scriberun init`` / ``uninit``: explicit, reversible, repository-scoped."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from scriberun import cli

EVENTS = {
    "UserPromptSubmit",
    "PostToolUse",
    "PostToolUseFailure",
    "Stop",
    "StopFailure",
    "SessionEnd",
}


def settings_of(repo: Path) -> dict[str, Any]:
    return json.loads((repo / ".claude" / "settings.local.json").read_text())


def ours(settings: dict[str, Any]) -> list[str]:
    return [
        h["command"]
        for groups in settings.get("hooks", {}).values()
        for g in groups
        for h in g["hooks"]
        if "-m scriberun.hook" in h["command"]
    ]


def test_init_installs_every_lifecycle_hook(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["init", "--repo", str(repo)]) == 0
    settings = settings_of(repo)
    assert set(settings["hooks"]) == EVENTS
    assert len(ours(settings)) == len(EVENTS)
    for event, groups in settings["hooks"].items():
        (group,) = groups
        (handler,) = group["hooks"]
        assert handler["type"] == "command" and handler["timeout"] > 0
        assert ("matcher" in group) == (event in {"PostToolUse", "PostToolUseFailure"})
    out = capsys.readouterr().out
    assert "claude mcp add --scope local scriberun" in out and "scriberun uninit" in out


def test_init_is_idempotent(repo: Path) -> None:
    cli.main(["init", "--repo", str(repo)])
    first = (repo / ".claude" / "settings.local.json").read_text()
    cli.main(["init", "--repo", str(repo)])
    assert (repo / ".claude" / "settings.local.json").read_text() == first


def test_init_preserves_unrelated_settings_and_hooks(repo: Path) -> None:
    path = repo / ".claude" / "settings.local.json"
    path.parent.mkdir()
    existing = {
        "permissions": {"allow": ["Bash(ls:*)"]},
        "env": {"FOO": "bar"},
        "hooks": {
            "PostToolUse": [
                {"matcher": "Edit", "hooks": [{"type": "command", "command": "lint.sh"}]}
            ],
            "Notification": [{"hooks": [{"type": "command", "command": "notify.sh"}]}],
        },
    }
    path.write_text(json.dumps(existing))
    cli.main(["init", "--repo", str(repo)])
    merged = settings_of(repo)
    assert merged["permissions"] == existing["permissions"] and merged["env"] == existing["env"]
    assert merged["hooks"]["Notification"] == existing["hooks"]["Notification"]
    post = merged["hooks"]["PostToolUse"]
    assert post[0] == existing["hooks"]["PostToolUse"][0]
    assert len(post) == 2 and "scriberun.hook" in post[1]["hooks"][0]["command"]


def test_uninit_removes_only_scriberun_entries(repo: Path) -> None:
    path = repo / ".claude" / "settings.local.json"
    path.parent.mkdir()
    other = {
        "hooks": {
            "PostToolUse": [
                {"matcher": "Edit", "hooks": [{"type": "command", "command": "lint.sh"}]}
            ]
        },
        "env": {"A": "1"},
    }
    path.write_text(json.dumps(other))
    cli.main(["init", "--repo", str(repo)])
    cli.main(["uninit", "--repo", str(repo)])
    assert settings_of(repo) == other


def test_uninit_deletes_a_file_it_leaves_empty(repo: Path) -> None:
    cli.main(["init", "--repo", str(repo)])
    cli.main(["uninit", "--repo", str(repo)])
    assert not (repo / ".claude" / "settings.local.json").exists()


def test_uninit_without_settings_is_a_noop(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["uninit", "--repo", str(repo)]) == 0
    assert "Nothing to remove" in capsys.readouterr().out


def test_invalid_json_is_never_overwritten(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = repo / ".claude" / "settings.local.json"
    path.parent.mkdir()
    path.write_text("{ not json")
    assert cli.main(["init", "--repo", str(repo)]) == 1
    assert path.read_text() == "{ not json"
    assert "not valid JSON" in capsys.readouterr().err


def test_non_object_settings_are_rejected(repo: Path) -> None:
    path = repo / ".claude" / "settings.local.json"
    path.parent.mkdir()
    path.write_text("[1, 2]")
    assert cli.main(["init", "--repo", str(repo)]) == 1
    assert path.read_text() == "[1, 2]"


def test_non_git_directories_are_refused(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    plain = tmp_path / "plain"
    plain.mkdir()
    assert cli.main(["init", "--repo", str(plain)]) == 1
    assert "not a git repository" in capsys.readouterr().err
    assert not (plain / ".claude").exists()


def test_dry_run_prints_without_writing(repo: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["init", "--repo", str(repo), "--dry-run"]) == 0
    assert "scriberun.hook" in capsys.readouterr().out
    assert not (repo / ".claude").exists()


def test_init_only_touches_the_local_settings_file(repo: Path) -> None:
    before = {p.relative_to(repo) for p in repo.rglob("*") if p.is_file() and ".git" not in p.parts}
    cli.main(["init", "--repo", str(repo)])
    after = {p.relative_to(repo) for p in repo.rglob("*") if p.is_file() and ".git" not in p.parts}
    assert after - before == {Path(".claude/settings.local.json")}
    assert not (repo / ".mcp.json").exists()


def test_api_url_is_baked_into_the_command_and_must_be_loopback(repo: Path) -> None:
    assert cli.main(["init", "--repo", str(repo), "--api-url", "http://127.0.0.1:8123"]) == 0
    assert all("SCRIBERUN_API_URL=http://127.0.0.1:8123 " in c for c in ours(settings_of(repo)))
    assert cli.main(["init", "--repo", str(repo), "--api-url", "http://example.com"]) == 1


def test_python_path_with_spaces_is_quoted(repo: Path) -> None:
    cli.main(["init", "--repo", str(repo), "--python", "/opt/my env/bin/python"])
    assert all(c.startswith("'/opt/my env/bin/python' -m") for c in ours(settings_of(repo)))


def test_init_from_a_subdirectory_targets_the_repository_root(repo: Path) -> None:
    sub = repo / "src" / "deep"
    sub.mkdir(parents=True)
    cli.main(["init", "--repo", str(sub)])
    assert (repo / ".claude" / "settings.local.json").exists()
    assert not (sub / ".claude").exists()
