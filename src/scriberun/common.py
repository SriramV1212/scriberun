"""Standard-library-only helpers shared by the MCP adapter, the hook process and the CLI.

Hook processes start on every Claude Code tool call, so this module must not import pydantic,
httpx or the MCP SDK.
"""

from __future__ import annotations

import logging
import os
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

log = logging.getLogger("scriberun.common")

DEFAULT_API_URL = "http://127.0.0.1:8000"
_LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}


def resolve_api_url(raw: str | None = None) -> str:
    """Return the API base URL, refusing anything that is not a loopback address.

    Reports and observed code changes contain prompt- and code-derived text; they must not leave
    the machine.
    """
    url = (raw or os.environ.get("SCRIBERUN_API_URL") or DEFAULT_API_URL).rstrip("/")
    parts = urlsplit(url)
    if parts.scheme not in {"http", "https"} or parts.hostname not in _LOOPBACK_HOSTS:
        raise ValueError(
            f"SCRIBERUN_API_URL must be an http(s) loopback URL (localhost/127.0.0.1), got {url!r}"
        )
    return url


def detect_repository_root(start: Path | None = None) -> Path:
    """Return the repository root Claude is working in.

    Uses ``CLAUDE_PROJECT_DIR`` (set by Claude Code for MCP servers and hooks), falling back to
    the working directory, then asks git for the top level (read-only). Hooks and the MCP adapter
    both call this so a run observed by hooks and a report sent by the adapter agree on identity.
    """
    base = (start or Path(os.environ.get("CLAUDE_PROJECT_DIR") or Path.cwd())).resolve()
    try:
        out = subprocess.run(  # noqa: S603 - fixed argv, no shell, no user-controlled input
            ["git", "-C", str(base), "rev-parse", "--show-toplevel"],  # noqa: S607
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if out.returncode == 0 and out.stdout.strip():
            return Path(out.stdout.strip()).resolve()
    except (OSError, subprocess.SubprocessError):
        log.warning("git not available; using the working directory as repository identity")
    return base
