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
from scriberun.api import db, models, monitor_db
from scriberun.api.config import Settings
from scriberun.api.limits import BodySizeLimitMiddleware
from scriberun.monitor_schemas import EventSubmission, RunFinish, RunStart, RunUsage
from scriberun.schemas import ReportSubmission

log = logging.getLogger("scriberun.api")


class ReportAccepted(BaseModel):
    run_id: UUID
    status: Literal["created", "updated"]


class RunStarted(BaseModel):
    run_id: UUID
    status: Literal["created", "exists"]


class RunFinished(BaseModel):
    run_id: UUID
    # 'discarded': no file change and no report, so the run was not a coding run and was deleted.
    status: Literal["finished", "discarded"]
    # True only in development-metrics mode for a kept run: the hook then sends token usage.
    usage_requested: bool = False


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
    app.add_middleware(
        BodySizeLimitMiddleware,
        max_bytes=settings.max_body_bytes,
        overrides={"/api/monitor/": settings.max_monitor_body_bytes},
    )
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
        return models.RunDetail.from_row(row, dev_metrics=settings.dev_metrics)

    @app.post("/api/monitor/runs")
    def start_run(start: RunStart, request: Request) -> RunStarted:
        try:
            with pool_of(request).connection() as conn:
                status = monitor_db.start_run(conn, start)
        except db.RunRepositoryConflict:
            log.warning("run start rejected: run belongs to another repository", extra=_rid(start))
            raise HTTPException(
                status_code=409, detail="run_id already belongs to a different repository"
            ) from None
        log.info("run started", extra={**_rid(start), "status": status})
        return RunStarted(run_id=start.run_id, status=status)  # type: ignore[arg-type]

    @app.post("/api/monitor/runs/{run_id}/events")
    def add_event(run_id: UUID, submission: EventSubmission, request: Request) -> dict[str, str]:
        with pool_of(request).connection() as conn:
            found = monitor_db.add_event(conn, run_id, submission)
        if not found:
            raise HTTPException(status_code=404, detail="run not found")
        log.debug("event recorded", extra={"run_id": str(run_id)})
        return {"status": "recorded"}

    @app.post("/api/monitor/runs/{run_id}/finish")
    def finish_run(run_id: UUID, finish: RunFinish, request: Request) -> RunFinished:
        with pool_of(request).connection() as conn:
            status = monitor_db.finish_run(conn, run_id, finish)
        if status == "not_found":
            raise HTTPException(status_code=404, detail="run not found")
        log.info("run finished", extra={"run_id": str(run_id), "status": status})
        return RunFinished(
            run_id=run_id,
            status=status,  # type: ignore[arg-type]
            usage_requested=settings.dev_metrics and status == "finished",
        )

    if settings.dev_metrics:
        # Registered only in development-metrics mode: otherwise this surface does not exist
        # (not even a validation error would reveal it).
        @app.post("/api/monitor/runs/{run_id}/usage")
        def set_run_usage(run_id: UUID, usage: RunUsage, request: Request) -> dict[str, str]:
            with pool_of(request).connection() as conn:
                found = monitor_db.set_usage(conn, run_id, usage)
            if not found:
                raise HTTPException(status_code=404, detail="run not found")
            log.info("usage recorded", extra={"run_id": str(run_id), "status": usage.completeness})
            return {"status": "recorded"}

    @app.get("/api/runs/{run_id}/events")
    def run_events(
        run_id: UUID, request: Request, limit: Annotated[int, Query(ge=1, le=1000)] = 500
    ) -> models.EventList:
        with pool_of(request).connection() as conn:
            result = monitor_db.list_events(conn, run_id, limit)
        if result is None:
            raise HTTPException(status_code=404, detail="run not found")
        rows, total = result
        return models.EventList(events=[models.EventOut.from_row(r) for r in rows], total=total)

    @app.get("/api/runs/{run_id}/files")
    def run_files(run_id: UUID, request: Request) -> models.FileList:
        with pool_of(request).connection() as conn:
            result = monitor_db.list_files(conn, run_id)
        if result is None:
            raise HTTPException(status_code=404, detail="run not found")
        rows, head = result
        return models.FileList(
            files=[models.FileOut(**r) for r in rows],
            total_changed=head["changes_total"],
            truncated=head["changes_truncated"],
            taken_at=head["snapshot_at"],
        )

    @app.get("/api/runs/{run_id}/files/diff")
    def run_file_diff(
        run_id: UUID, request: Request, path: Annotated[str, Query(min_length=1, max_length=500)]
    ) -> models.FileDiff:
        # The path is only ever a lookup key into stored rows; the API never opens it.
        with pool_of(request).connection() as conn:
            row = monitor_db.get_file(conn, run_id, path)
        if row is None:
            raise HTTPException(status_code=404, detail="file change not found")
        return models.FileDiff(**row)

    @app.get("/api/runs/{run_id}/bundle")
    def run_bundle(run_id: UUID, request: Request) -> models.RunBundle:
        """The whole run in one consistent read, for exports. The dashboard never calls this."""
        with pool_of(request).connection() as conn:
            rows = monitor_db.read_bundle(conn, run_id)
        if rows is None:
            raise HTTPException(status_code=404, detail="run not found")
        run, (event_rows, event_total), (file_rows, head), diff_rows = rows
        return models.RunBundle(
            # Development token metrics are not part of an export.
            run=models.RunDetail.from_row(run, dev_metrics=False),
            events=models.EventList(
                events=[models.EventOut.from_row(r) for r in event_rows], total=event_total
            ),
            files=models.FileList(
                files=[models.FileOut(**r) for r in file_rows],
                total_changed=head["changes_total"],
                truncated=head["changes_truncated"],
                taken_at=head["snapshot_at"],
            ),
            diffs={r["path"]: models.FileDiff(**r) for r in diff_rows},
        )

    _mount_spa(app, settings)
    return app


def _rid(start: RunStart) -> dict[str, str]:
    return {"run_id": str(start.run_id)}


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
