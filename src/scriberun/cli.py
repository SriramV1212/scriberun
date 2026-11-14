"""``scriberun init`` / ``scriberun uninit``: opt a repository in or out of monitoring.

``init`` merges ScribeRun's Claude Code hooks into ``<repo>/.claude/settings.local.json`` (the
personal, per-developer settings file). It never edits application source, never touches
``.mcp.json`` or the user's global Claude configuration, and ``uninit`` removes exactly the
entries it added. Standard library only.
"""

from __future__ import annotations

import argparse
import json
import os
import shlex
import sys
import tempfile
from pathlib import Path
from typing import Any

from scriberun.common import resolve_api_url

HOOK_MODULE = "scriberun.hook"
SETTINGS_RELATIVE = Path(".claude") / "settings.local.json"

# (event, uses a tool matcher, timeout in seconds)
_HOOK_EVENTS: tuple[tuple[str, bool, int], ...] = (
    ("UserPromptSubmit", False, 60),
    ("PostToolUse", True, 30),
    ("PostToolUseFailure", True, 30),
    ("Stop", False, 30),
    ("StopFailure", False, 15),
    ("SessionEnd", False, 10),
)


class SettingsError(Exception):
    """The existing settings file cannot be safely merged."""


def hook_command(python: str, api_url: str | None) -> str:
    parts = [shlex.quote(python), "-m", HOOK_MODULE]
    prefix = f"SCRIBERUN_API_URL={shlex.quote(api_url)} " if api_url else ""
    return prefix + " ".join(parts)


def _is_ours(handler: Any) -> bool:
    return (
        isinstance(handler, dict)
        and isinstance(handler.get("command"), str)
        and f"-m {HOOK_MODULE}" in handler["command"]
    )


def remove_hooks(settings: dict[str, Any]) -> dict[str, Any]:
    """Return ``settings`` without ScribeRun's hook entries; everything else is untouched."""
    hooks = settings.get("hooks")
    if not isinstance(hooks, dict):
        return settings
    cleaned: dict[str, Any] = {}
    for event, groups in hooks.items():
        if not isinstance(groups, list):
            cleaned[event] = groups
            continue
        kept_groups = []
        for group in groups:
            handlers = group.get("hooks") if isinstance(group, dict) else None
            if not isinstance(handlers, list):
                kept_groups.append(group)
                continue
            remaining = [h for h in handlers if not _is_ours(h)]
            if remaining:
                kept_groups.append({**group, "hooks": remaining})
        if kept_groups:
            cleaned[event] = kept_groups
    result = {k: v for k, v in settings.items() if k != "hooks"}
    if cleaned:
        result["hooks"] = cleaned
    return result


def install_hooks(settings: dict[str, Any], command: str) -> dict[str, Any]:
    """Return ``settings`` with ScribeRun's hooks added (any earlier ScribeRun entries replaced)."""
    result = remove_hooks(settings)
    hooks = dict(result.get("hooks") or {})
    for event, with_matcher, timeout in _HOOK_EVENTS:
        group: dict[str, Any] = {
            "hooks": [{"type": "command", "command": command, "timeout": timeout}]
        }
        if with_matcher:
            group = {"matcher": "", **group}
        hooks[event] = [*list(hooks.get(event) or []), group]
    result["hooks"] = hooks
    return result


def load_settings(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise SettingsError(f"{path} is not valid JSON ({exc}); fix it or remove it first") from exc
    if not isinstance(value, dict):
        raise SettingsError(f"{path} must contain a JSON object")
    return value


def write_settings(path: Path, settings: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".settings-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(settings, handle, indent=2)
            handle.write("\n")
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def _repo_root(path: str | None) -> Path:
    from scriberun.common import detect_repository_root

    root = detect_repository_root(Path(path).resolve() if path else Path.cwd())
    if not (root / ".git").exists():
        raise SettingsError(f"{root} is not a git repository (ScribeRun tracks changes with git)")
    return root


def cmd_init(args: argparse.Namespace) -> int:
    root = _repo_root(args.repo)
    api_url = resolve_api_url(args.api_url) if args.api_url else None
    python = args.python or sys.executable
    settings_path = root / SETTINGS_RELATIVE
    merged = install_hooks(load_settings(settings_path), hook_command(python, api_url))
    if args.dry_run:
        print(json.dumps(merged, indent=2))
        return 0
    write_settings(settings_path, merged)
    adapter = f"{shlex.quote(python)} -m scriberun.adapter"
    print(f"ScribeRun hooks installed for {root}")
    print(f"  wrote {settings_path}")
    print("  Restart Claude Code in this repository (or start a new session).")
    print("  Check `git status`: this file holds a machine-specific path and should not be")
    print("  committed. Add .claude/settings.local.json to your global gitignore if needed.")
    print("Register the MCP tool for run reports (once per repository), from inside it:")
    print(f"  claude mcp add --scope local scriberun -- {adapter}")
    print("Start the stack with `docker compose up -d` and open http://localhost:8000.")
    print(f"Remove with: scriberun uninit --repo {shlex.quote(str(root))}")
    return 0


def cmd_uninit(args: argparse.Namespace) -> int:
    root = _repo_root(args.repo)
    settings_path = root / SETTINGS_RELATIVE
    if not settings_path.exists():
        print(f"Nothing to remove: {settings_path} does not exist.")
        return 0
    cleaned = remove_hooks(load_settings(settings_path))
    if cleaned:
        write_settings(settings_path, cleaned)
        print(f"Removed ScribeRun hooks from {settings_path} (other settings kept).")
    else:
        settings_path.unlink()
        print(f"Removed ScribeRun hooks; deleted the now-empty {settings_path}.")
    print("Also remove the MCP tool if you added it: claude mcp remove scriberun -s local")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="scriberun", description="ScribeRun command line.")
    sub = parser.add_subparsers(dest="command", required=True)
    for name, handler, help_text in (
        ("init", cmd_init, "enable monitoring for a git repository"),
        ("uninit", cmd_uninit, "remove ScribeRun's hooks from a repository"),
    ):
        p = sub.add_parser(name, help=help_text)
        p.add_argument("--repo", help="repository path (default: current directory)")
        p.set_defaults(handler=handler)
        if name == "init":
            p.add_argument("--api-url", help="loopback API URL to bake into the hooks")
            p.add_argument("--python", help="Python interpreter that runs the hook")
            p.add_argument("--dry-run", action="store_true", help="print the merged settings only")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return int(args.handler(args))
    except (SettingsError, ValueError) as exc:
        print(f"scriberun: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
