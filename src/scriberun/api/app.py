"""FastAPI application: report ingestion, run queries, health check, and the built SPA."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from psycopg_pool import ConnectionPool
from pydantic import BaseModel
from starlette.middleware.trustedhost import TrustedHostMiddleware

from scriberun import __version__
from scriberun.api import db, models
from scriberun.api.config import Settings
from scriberun.api.limits import BodySizeLimitMiddleware
from scriberun.schemas import ReportSubmission

log = logging.getLogger("scriberun.api")


class ReportAccepted(BaseModel):
    run_id: UUID
    status: Literal["created", "updated"]


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        pool = db.create_pool(settings.database_url)
        db.migrate(pool)
        app.state.pool = pool
        log.info("api started", extra={"status": "ready"})
        try:
            yield
        finally:
            pool.close()

    app = FastAPI(
        title="ScribeRun",
        version=__version__,
        lifespan=lifespan,
        # The API is local-only; do not advertise an interactive docs surface by default.
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.add_middleware(BodySizeLimitMiddleware, max_bytes=settings.max_body_bytes)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(settings.allowed_hosts))

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        # Return only location and message: the default response echoes the submitted input.
        detail = [{"loc": [str(p) for p in e["loc"]], "msg": e["msg"]} for e in exc.errors()]
        return JSONResponse(status_code=422, content={"detail": detail})

    def pool_of(request: Request) -> ConnectionPool:
        return request.app.state.pool  # type: ignore[no-any-return]

    @app.get("/api/health")
    def health(request: Request) -> JSONResponse:
        ok = db.ping(pool_of(request))
        return JSONResponse(
            status_code=200 if ok else 503,
            content={
                "status": "ok" if ok else "degraded",
                "database": "ok" if ok else "unavailable",
                "version": __version__,
            },
        )

    @app.post("/api/reports", status_code=200)
    def ingest_report(submission: ReportSubmission, request: Request) -> ReportAccepted:
        run_id = submission.report.run_id
        try:
            with pool_of(request).connection() as conn:
                created = db.save_report(conn, submission.repository, submission.report)
        except db.RunRepositoryConflict:
            log.warning(
                "report rejected: run belongs to another repository", extra={"run_id": str(run_id)}
            )
            raise HTTPException(
                status_code=409, detail="run_id already belongs to a different repository"
            ) from None
        status = "created" if created else "updated"
        log.info("report saved", extra={"run_id": str(run_id), "status": status})
        return ReportAccepted(run_id=run_id, status=status)

    @app.get("/api/runs")
    def list_runs(
        request: Request, limit: Annotated[int, Query(ge=1, le=200)] = 50
    ) -> list[models.RunSummary]:
        with pool_of(request).connection() as conn:
            rows = db.list_runs(conn, limit)
        return [models.RunSummary.from_row(r) for r in rows]

    @app.get("/api/runs/{run_id}")
    def get_run(run_id: UUID, request: Request) -> models.RunDetail:
        with pool_of(request).connection() as conn:
            row = db.get_run(conn, run_id)
        if row is None:
            raise HTTPException(status_code=404, detail="run not found")
        return models.RunDetail.from_row(row)

    _mount_spa(app, settings)
    return app


def _mount_spa(app: FastAPI, settings: Settings) -> None:
    """Serve the built React app if present. Unknown /api paths stay 404 JSON."""
    static_dir = settings.static_dir
    if static_dir is None or not (static_dir / "index.html").is_file():
        return
    root = static_dir.resolve()
    if (root / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=root / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str) -> Any:
        if path.startswith("api/"):
            raise HTTPException(status_code=404, detail="not found")
        candidate = (root / path).resolve()
        # Only serve files that are inside the static root; everything else is the SPA shell.
        if path and candidate.is_file() and candidate.is_relative_to(root):
            return FileResponse(candidate)
        return FileResponse(root / "index.html")
