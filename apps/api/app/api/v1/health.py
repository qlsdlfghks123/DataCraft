"""Health endpoint. Reports coarse status only; no paths or configuration."""

from __future__ import annotations

import os
from typing import Literal

from fastapi import APIRouter, Request
from sqlalchemy import Engine, text
from sqlalchemy.exc import SQLAlchemyError

from app import __version__
from app.core.config import SettingsDep
from app.db.analytics_store import AnalyticsStore
from app.schemas.common import HealthChecks, HealthResponse
from app.services.recovery import ReconcileReport

router = APIRouter(tags=["health"])

SERVICE_NAME = "datacraft-api"

CheckResult = Literal["ok", "unavailable"]


def _check_database(request: Request) -> CheckResult:
    engine: Engine | None = getattr(request.app.state, "engine", None)
    if engine is None:
        return "unavailable"
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except SQLAlchemyError:
        return "unavailable"
    return "ok"


@router.get("/health", response_model=HealthResponse)
def get_health(request: Request, settings: SettingsDep) -> HealthResponse:
    storage = settings.storage_dir
    storage_check: CheckResult = (
        "ok" if storage.is_dir() and os.access(storage, os.R_OK | os.W_OK) else "unavailable"
    )
    database_check = _check_database(request)
    store: AnalyticsStore | None = getattr(request.app.state, "analytics_store", None)
    analytics_check: CheckResult = "ok" if store is not None and store.ping() else "unavailable"
    # Set once at startup: do the catalog and the analytics store agree?
    report: ReconcileReport | None = getattr(request.app.state, "reconcile_report", None)
    consistency_check: CheckResult = (
        "ok" if report is not None and report.consistent else "unavailable"
    )
    healthy = all(
        check == "ok"
        for check in (storage_check, database_check, analytics_check, consistency_check)
    )
    return HealthResponse(
        status="ok" if healthy else "degraded",
        service=SERVICE_NAME,
        version=__version__,
        checks=HealthChecks(
            storage=storage_check,
            database=database_check,
            analytics=analytics_check,
            consistency=consistency_check,
        ),
    )
