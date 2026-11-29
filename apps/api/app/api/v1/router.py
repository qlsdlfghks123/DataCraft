"""Version 1 API router. Mounted at ``/api/v1``."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1 import (
    assistant,
    charts,
    dashboards,
    datasets,
    expectations,
    exports,
    health,
    history,
    jobs,
    pipelines,
    quality,
    settings,
    sql,
)
from app.schemas.common import ErrorResponse

API_V1_PREFIX = "/api/v1"

api_router = APIRouter(
    responses={
        422: {"model": ErrorResponse},
        500: {"model": ErrorResponse},
    }
)
api_router.include_router(health.router)
api_router.include_router(datasets.router)
api_router.include_router(exports.dataset_router)
api_router.include_router(exports.router)
api_router.include_router(history.router)
api_router.include_router(pipelines.router)
api_router.include_router(sql.router)
api_router.include_router(charts.router)
api_router.include_router(dashboards.router)
api_router.include_router(quality.router)
api_router.include_router(expectations.router)
api_router.include_router(jobs.router)
api_router.include_router(settings.router)
api_router.include_router(assistant.router)
