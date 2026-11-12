"""Shared API contracts."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class ApiModel(BaseModel):
    """Base for all API contracts: unknown fields are rejected."""

    model_config = ConfigDict(extra="forbid")


class ErrorDetail(ApiModel):
    field: str | None = None
    message: str


class ErrorBody(ApiModel):
    code: str
    message: str
    request_id: str
    details: list[ErrorDetail] = Field(default_factory=list)


class ErrorResponse(ApiModel):
    error: ErrorBody


class HealthChecks(ApiModel):
    storage: Literal["ok", "unavailable"]
    database: Literal["ok", "unavailable"]
    analytics: Literal["ok", "unavailable"]
    # Whether the catalog and the analytics store agreed at startup.
    consistency: Literal["ok", "unavailable"]


class HealthResponse(ApiModel):
    status: Literal["ok", "degraded"]
    service: str
    version: str
    checks: HealthChecks
