"""Saved expectations of a dataset (T42, ADR-028)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Request

from app.api.v1.datasets import AnalyticsStoreDep
from app.core.config import SettingsDep
from app.db.sqlite import SessionDep
from app.schemas.common import UUID_PATTERN, ErrorResponse
from app.schemas.expectations import (
    ExpectationCheckOut,
    ExpectationsOut,
    ExpectationsUpdate,
    check_out,
    expectations_out,
)
from app.services import expectations
from app.services.datasets import get_ready_version
from app.services.quality import QualityGate

router = APIRouter(prefix="/datasets", tags=["expectations"])

UuidPath = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]
_NOT_FOUND: dict[int | str, dict[str, object]] = {404: {"model": ErrorResponse}}


@router.get("/{dataset_id}/expectations", response_model=ExpectationsOut, responses=_NOT_FOUND)
def get_rules(dataset_id: UuidPath, session: SessionDep) -> ExpectationsOut:
    """The rules saved for a dataset; an empty list when none were saved."""
    return expectations_out(expectations.get_expectations(session, dataset_id))


@router.put("/{dataset_id}/expectations", response_model=ExpectationsOut, responses=_NOT_FOUND)
def put_rules(
    dataset_id: UuidPath, body: ExpectationsUpdate, session: SessionDep
) -> ExpectationsOut:
    """Replace the dataset's rules. They must fit its newest version (422 otherwise)."""
    return expectations_out(expectations.save_expectations(session, dataset_id, body.rules))


@router.get(
    "/{dataset_id}/versions/{version_id}/expectations/check",
    response_model=ExpectationCheckOut,
    responses={
        404: {"model": ErrorResponse},
        408: {"model": ErrorResponse},
        413: {"model": ErrorResponse},
        429: {"model": ErrorResponse},
    },
)
def check(
    dataset_id: UuidPath,
    version_id: UuidPath,
    request: Request,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
) -> ExpectationCheckOut:
    """How many rows of one version break each saved rule. Nothing is stored.

    Shares the quality report's time limit (408) and its one-at-a-time slot (429).
    """
    saved = expectations.get_expectations(session, dataset_id)
    version = get_ready_version(session, dataset_id, version_id)
    gate: QualityGate = request.app.state.quality_gate
    return check_out(expectations.check_version(store, settings, gate, version, saved.rules))
