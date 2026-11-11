"""Health endpoint. Reports coarse status only; no paths or configuration."""

from __future__ import annotations

import os

from fastapi import APIRouter

from app import __version__
from app.core.config import SettingsDep
from app.schemas.common import HealthChecks, HealthResponse

router = APIRouter(tags=["health"])

SERVICE_NAME = "datacraft-api"


@router.get("/health", response_model=HealthResponse)
def get_health(settings: SettingsDep) -> HealthResponse:
    storage = settings.storage_dir
    storage_ok = storage.is_dir() and os.access(storage, os.R_OK | os.W_OK)
    return HealthResponse(
        status="ok" if storage_ok else "degraded",
        service=SERVICE_NAME,
        version=__version__,
        checks=HealthChecks(storage="ok" if storage_ok else "unavailable"),
    )
