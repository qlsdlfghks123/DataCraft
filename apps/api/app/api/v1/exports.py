"""Export endpoints: write a dataset version to a file, list and download files (ADR-014)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Query
from fastapi.responses import FileResponse

from app.api.v1.datasets import AnalyticsStoreDep
from app.core.config import SettingsDep
from app.db.sqlite import SessionDep
from app.domain.exports import MEDIA_TYPES
from app.schemas.common import UUID_PATTERN, ErrorResponse
from app.schemas.exports import ExportListOut, ExportOut, ExportRequest, export_out
from app.services import exports

Uuid = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]

dataset_router = APIRouter(prefix="/datasets", tags=["exports"])
router = APIRouter(prefix="/exports", tags=["exports"])

_CREATE_ERRORS: dict[int | str, dict[str, object]] = {
    404: {"model": ErrorResponse},
    408: {"model": ErrorResponse},
    413: {"model": ErrorResponse},
    507: {"model": ErrorResponse},
}


@dataset_router.post(
    "/{dataset_id}/versions/{version_id}/export",
    response_model=ExportOut,
    responses=_CREATE_ERRORS,
)
def create(
    dataset_id: Uuid,
    version_id: Uuid,
    body: ExportRequest,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
) -> ExportOut:
    """Write the version to a CSV or Parquet file and return its record.

    The file name and location are chosen by the server. CSV text cells that
    a spreadsheet would read as a formula get a leading apostrophe. An
    existing export of the same version and format is returned (``reused``).
    """
    version = exports.usable_version(session, dataset_id, version_id)
    export, reused = exports.create_export(session, store, settings, version, body.format)
    return export_out(export, version, reused=reused)


@router.get("", response_model=ExportListOut, responses={404: {"model": ErrorResponse}})
def list_for_version(
    session: SessionDep,
    dataset_version_id: Annotated[str, Query(pattern=UUID_PATTERN, min_length=36, max_length=36)],
) -> ExportListOut:
    """Exports of one published dataset version, newest first."""
    version = exports.version_by_id(session, dataset_version_id)
    return ExportListOut(
        items=[export_out(item, version) for item in exports.list_exports(session, version)]
    )


@router.get(
    "/{export_id}",
    response_class=FileResponse,
    responses={
        200: {
            "description": "The file",
            "content": {
                "text/csv": {"schema": {"type": "string", "format": "binary"}},
                "application/vnd.apache.parquet": {
                    "schema": {"type": "string", "format": "binary"}
                },
            },
        },
        404: {"model": ErrorResponse},
    },
)
def download(export_id: Uuid, settings: SettingsDep, session: SessionDep) -> FileResponse:
    """Download an export as an attachment."""
    export, path = exports.get_export(session, settings, export_id)
    return FileResponse(
        path,
        media_type=MEDIA_TYPES[export.format],
        filename=export.file_name,
        content_disposition_type="attachment",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"},
    )
