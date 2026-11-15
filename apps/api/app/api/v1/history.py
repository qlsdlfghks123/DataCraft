"""History endpoints: provenance of a version, comparison of two versions, the archive (ADR-015)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response

from app.api.v1.datasets import AnalyticsStoreDep
from app.core.config import SettingsDep
from app.db.sqlite import SessionDep
from app.schemas.common import UUID_PATTERN, ErrorResponse
from app.schemas.history import (
    ArchiveOut,
    ComparisonOut,
    ProvenanceOut,
    archive_out,
    comparison_out,
    provenance_out,
)
from app.services import history
from app.services.datasets import get_dataset, get_ready_version

Uuid = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]
UuidQuery = Annotated[str, Query(pattern=UUID_PATTERN, min_length=36, max_length=36)]
_NOT_FOUND: dict[int | str, dict[str, object]] = {404: {"model": ErrorResponse}}

router = APIRouter(tags=["history"])


@router.get(
    "/datasets/{dataset_id}/versions/{version_id}/provenance",
    response_model=ProvenanceOut,
    responses=_NOT_FOUND,
)
def get_provenance(dataset_id: Uuid, version_id: Uuid, session: SessionDep) -> ProvenanceOut:
    """Where a version came from: its uploaded file, or the pipeline run and exact inputs."""
    version = get_ready_version(session, dataset_id, version_id)
    return provenance_out(history.provenance(session, version))


@router.get(
    "/datasets/{dataset_id}/compare",
    response_model=ComparisonOut,
    responses={**_NOT_FOUND, 408: {"model": ErrorResponse}, 413: {"model": ErrorResponse}},
)
def compare(
    dataset_id: Uuid,
    base: UuidQuery,
    target: UuidQuery,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
) -> ComparisonOut:
    """Schema changes and rows only in one of two versions of the same dataset."""
    dataset, _versions = get_dataset(session, dataset_id)
    return comparison_out(history.compare_versions(session, store, settings, dataset, base, target))


@router.get("/archive", response_model=ArchiveOut)
def list_archived(session: SessionDep) -> ArchiveOut:
    """Archived datasets and pipelines, most recently archived first."""
    return archive_out(*history.archived(session))


@router.post(
    "/datasets/{dataset_id}/unarchive",
    status_code=204,
    responses={**_NOT_FOUND, 409: {"model": ErrorResponse}},
)
def unarchive_dataset(dataset_id: Uuid, session: SessionDep) -> Response:
    """Bring an archived dataset back into use (409 when its name is taken)."""
    history.unarchive_dataset(session, dataset_id)
    return Response(status_code=204)


@router.post(
    "/pipelines/{pipeline_id}/unarchive",
    status_code=204,
    responses={**_NOT_FOUND, 409: {"model": ErrorResponse}},
)
def unarchive_pipeline(pipeline_id: Uuid, session: SessionDep) -> Response:
    """Bring an archived pipeline back into use (409 when its name is taken)."""
    history.unarchive_pipeline(session, pipeline_id)
    return Response(status_code=204)
