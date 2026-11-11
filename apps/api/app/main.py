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

logger = get_logger("main")


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings
    settings.storage_dir.mkdir(parents=True, exist_ok=True)
    logger.info("api started", extra={"version": __version__})
    yield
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
