"""FastAPI application factory.

Run with a single worker (one process owns the embedded DuckDB file):
``uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1``
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app import __version__
from app.api.v1.router import API_V1_PREFIX, api_router
from app.core.config import Settings
from app.core.errors import register_exception_handlers
from app.core.logging import configure_logging, get_logger
from app.core.request_context import RequestContextMiddleware
from app.core.security import LocalRequestGuardMiddleware
from app.db.analytics_store import AnalyticsStore
from app.db.sqlite import (
    BACKUP_DIRNAME,
    METADATA_FILENAME,
    create_session_factory,
    create_sqlite_engine,
    run_migrations,
)
from app.services.assistant import AssistantGate, RelayClient
from app.services.imports import ImportGate
from app.services.quality import QualityGate
from app.services.query_executor import QueryRegistry
from app.services.recovery import reconcile_unpublished
from app.services.transformations import RowCountGate
from app.workers.jobs import JobRunner

logger = get_logger("main")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings
    storage = settings.storage
    storage.ensure()
    leftovers = storage.clear_staging()
    if leftovers:
        logger.info("removed interrupted uploads and exports", extra={"count": leftovers})

    # The catalog is migrated before the app accepts any request.
    db_path = settings.storage_dir / METADATA_FILENAME
    engine = create_sqlite_engine(db_path)
    run_migrations(engine, db_path=db_path, backup_dir=settings.storage_dir / BACKUP_DIRNAME)
    app.state.engine = engine
    app.state.session_factory = create_session_factory(engine)

    # This process is the only owner of the DuckDB file (ADR-004).
    try:
        store = AnalyticsStore(
            storage.analytics_db,
            memory_limit_mb=settings.sql_memory_limit_mb,
            temp_dir=storage.analytics_temp,
            max_temp_mb=settings.analytics_max_temp_mb,
        )
    except BaseException:
        engine.dispose()
        raise
    app.state.analytics_store = store
    # SQL Studio queries running now: the concurrency cap and cancellation by id.
    app.state.query_registry = QueryRegistry(settings.sql_max_concurrent)
    # Data quality reports are computed one at a time.
    app.state.quality_gate = QualityGate()
    # Imports at the same time are capped (each holds a whole table in memory).
    app.state.import_gate = ImportGate(settings.import_max_concurrent)
    # Row counts for the pipeline editor: one at a time, the newest wins (T30).
    app.state.row_count_gate = RowCountGate()

    runner = JobRunner()
    app.state.job_runner = runner
    try:
        # Remove anything a previous run left unpublished before serving requests.
        with app.state.session_factory() as session:
            app.state.reconcile_report = reconcile_unpublished(session, store, settings)
        # Started only now: nothing may run while the stores are being reconciled.
        runner.start()
        logger.info("api started", extra={"version": __version__})
        yield
    finally:
        # Jobs stop first (a running pipeline is recorded as interrupted) so
        # nothing touches the stores while they close.
        if not runner.stop():
            logger.error("background jobs did not stop in time")
        store.close()
        engine.dispose()
        logger.info("api stopped")


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    configure_logging(settings.log_level)

    app = FastAPI(
        title="DataCraft Studio API",
        version=__version__,
        lifespan=lifespan,
        # Swagger UI / ReDoc load assets from public CDNs; the app must not
        # trigger outbound requests, so only the raw OpenAPI document is served.
        docs_url=None,
        redoc_url=None,
        openapi_url=f"{API_V1_PREFIX}/openapi.json",
    )
    app.state.settings = settings
    # Optional AI assistant (ADR-020): the only address the API calls out to is
    # the relay on the internal network, and questions at once are capped.
    app.state.assistant_relay = RelayClient(
        settings.ai_relay_url,
        settings.ai_timeout_seconds,
        token=settings.ai_relay_token.get_secret_value() if settings.ai_relay_token else None,
    )
    app.state.assistant_gate = AssistantGate(settings.ai_max_concurrent)

    register_exception_handlers(app)
    # Middleware added last runs first: request context wraps the guard so
    # rejected requests still get a request ID and an access log line.
    app.add_middleware(
        LocalRequestGuardMiddleware,
        allowed_hosts=settings.allowed_host_list,
        internal_hosts=settings.internal_host_list,
    )
    app.add_middleware(RequestContextMiddleware)
    app.include_router(api_router, prefix=API_V1_PREFIX)
    return app


app = create_app()
