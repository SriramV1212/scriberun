"""Structured JSON logging. Never log prompts, code, report contents or secrets."""

from __future__ import annotations

import json
import logging
import sys
from datetime import UTC, datetime

# Extra attributes that may be attached to log records (`log.info("...", extra={...})`).
_EXTRA_KEYS = ("run_id", "migration", "status", "path", "method", "http_status")


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry: dict[str, object] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname.lower(),
            "logger": record.name,
            "message": record.getMessage(),
        }
        for key in _EXTRA_KEYS:
            if hasattr(record, key):
                entry[key] = getattr(record, key)
        if record.exc_info:
            # Exception type only: messages can embed user data.
            entry["exception"] = record.exc_info[0].__name__ if record.exc_info[0] else None
        return json.dumps(entry)


def configure_logging(level: str = "INFO") -> None:
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger("scriberun")
    root.handlers[:] = [handler]
    root.setLevel(level)
    root.propagate = False
