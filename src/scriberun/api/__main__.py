"""Run the API: ``python -m scriberun.api`` (used by the Docker image)."""

from __future__ import annotations

import os

import uvicorn

from scriberun.api.app import create_app
from scriberun.api.logging_config import configure_logging


def main() -> None:
    configure_logging(os.environ.get("SCRIBERUN_LOG_LEVEL", "INFO"))
    # In a container the process must bind 0.0.0.0; Docker Compose publishes the port on
    # 127.0.0.1 only. Running directly on the host defaults to loopback.
    host = os.environ.get("SCRIBERUN_HOST", "127.0.0.1")
    port = int(os.environ.get("SCRIBERUN_PORT", "8000"))
    uvicorn.run(create_app(), host=host, port=port, log_config=None, access_log=False)


if __name__ == "__main__":
    main()
