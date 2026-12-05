"""API server configuration, read from environment variables."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

DEFAULT_DATABASE_URL = "postgresql://scriberun:scriberun@127.0.0.1:5433/scriberun"
# A report holds a note for every changed file (up to 300), so it can exceed a few hundred KB.
DEFAULT_MAX_BODY_BYTES = 1024 * 1024
# Hook snapshots carry diffs, so /api/monitor/* accepts larger (still bounded) bodies.
DEFAULT_MAX_MONITOR_BODY_BYTES = 4 * 1024 * 1024
# Only loopback names are accepted in the Host header (mitigates DNS-rebinding against localhost).
DEFAULT_ALLOWED_HOSTS = ("localhost", "127.0.0.1")


@dataclass(frozen=True)
class Settings:
    database_url: str = DEFAULT_DATABASE_URL
    max_body_bytes: int = DEFAULT_MAX_BODY_BYTES
    max_monitor_body_bytes: int = DEFAULT_MAX_MONITOR_BODY_BYTES
    allowed_hosts: tuple[str, ...] = DEFAULT_ALLOWED_HOSTS
    static_dir: Path | None = None
    # Development-only token metrics: off unless explicitly enabled.
    dev_metrics: bool = False

    @classmethod
    def from_env(cls) -> Settings:
        hosts = os.environ.get("SCRIBERUN_ALLOWED_HOSTS")
        static = os.environ.get("SCRIBERUN_STATIC_DIR")
        return cls(
            database_url=os.environ.get("SCRIBERUN_DATABASE_URL", DEFAULT_DATABASE_URL),
            max_body_bytes=int(os.environ.get("SCRIBERUN_MAX_BODY_BYTES", DEFAULT_MAX_BODY_BYTES)),
            max_monitor_body_bytes=int(
                os.environ.get("SCRIBERUN_MAX_MONITOR_BODY_BYTES", DEFAULT_MAX_MONITOR_BODY_BYTES)
            ),
            allowed_hosts=tuple(h.strip() for h in hosts.split(",") if h.strip())
            if hosts
            else DEFAULT_ALLOWED_HOSTS,
            static_dir=Path(static) if static else None,
            dev_metrics=os.environ.get("SCRIBERUN_DEV_METRICS", "").strip().lower()
            in {"1", "true", "yes", "on"},
        )
