"""Version 1 API router. Mounted at ``/api/v1``."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1 import health
from app.schemas.common import ErrorResponse

API_V1_PREFIX = "/api/v1"

api_router = APIRouter(
    responses={
        422: {"model": ErrorResponse},
        500: {"model": ErrorResponse},
    }
)
api_router.include_router(health.router)
