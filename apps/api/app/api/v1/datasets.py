"""Dataset endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from starlette.concurrency import run_in_threadpool

from app.core.config import SettingsDep
from app.db.analytics_store import AnalyticsStore
from app.db.sqlite import SessionDep
from app.schemas.common import UUID_PATTERN, ErrorResponse
from app.schemas.datasets import (
    ColumnOut,
    DatasetDetailOut,
    DatasetListOut,
    DatasetSummaryOut,
    DatasetVersionOut,
    ImportPreviewOut,
    ImportResponse,
    ParseWarningOut,
    PreviewColumnOut,
    PreviewOut,
    dataset_out,
    dataset_version_out,
    file_asset_out,
)
from app.services.datasets import (
    archive_dataset,
    get_dataset,
    get_ready_version,
    list_datasets,
    preview_rows,
    to_json_cell,
)
from app.services.imports import (
    PREVIEW_ROWS,
    ImportGate,
    ensure_disk_space,
    preview_upload,
    run_import,
)
from app.services.upload_stream import receive_upload

router = APIRouter(prefix="/datasets", tags=["datasets"])


def get_analytics_store(request: Request) -> AnalyticsStore:
    store: AnalyticsStore = request.app.state.analytics_store
    return store


AnalyticsStoreDep = Annotated[AnalyticsStore, Depends(get_analytics_store)]

_NOT_FOUND: dict[int | str, dict[str, object]] = {404: {"model": ErrorResponse}}
UuidPath = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]


@router.get("", response_model=DatasetListOut)
def list_all(
    settings: SettingsDep,
    session: SessionDep,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> DatasetListOut:
    """Datasets with at least one published version, newest first."""
    page_size = min(limit or settings.default_page_size, settings.api_max_rows)
    listings, total = list_datasets(session, offset=offset, limit=page_size)
    return DatasetListOut(
        items=[
            DatasetSummaryOut(
                id=listing.dataset.id,
                name=listing.dataset.name,
                description=listing.dataset.description,
                created_at=listing.dataset.created_at,
                version_count=listing.version_count,
                latest_version=(
                    dataset_version_out(listing.latest_version) if listing.latest_version else None
                ),
            )
            for listing in listings
        ],
        total=total,
        offset=offset,
        limit=page_size,
    )


@router.get("/{dataset_id}", response_model=DatasetDetailOut, responses=_NOT_FOUND)
def get_one(dataset_id: UuidPath, session: SessionDep) -> DatasetDetailOut:
    dataset, versions = get_dataset(session, dataset_id)
    return DatasetDetailOut(
        id=dataset.id,
        name=dataset.name,
        description=dataset.description,
        created_at=dataset.created_at,
        versions=[dataset_version_out(version) for version in versions],
    )


@router.post(
    "/{dataset_id}/archive",
    status_code=204,
    responses={**_NOT_FOUND, 409: {"model": ErrorResponse}},
)
def archive(dataset_id: UuidPath, session: SessionDep) -> Response:
    """Take a dataset out of use. Nothing is deleted from storage.

    Refused (409, with the list in ``details``) while a chart, a pipeline's
    current revision or an unfinished run still reads one of its versions.
    """
    dataset, _versions = get_dataset(session, dataset_id)
    archive_dataset(session, dataset)
    return Response(status_code=204)


@router.get(
    "/{dataset_id}/versions/{version_id}/schema",
    response_model=DatasetVersionOut,
    responses=_NOT_FOUND,
)
def get_schema(
    dataset_id: UuidPath, version_id: UuidPath, session: SessionDep
) -> DatasetVersionOut:
    """Column names, types, null counts and row count of one published version."""
    return dataset_version_out(get_ready_version(session, dataset_id, version_id))


@router.get(
    "/{dataset_id}/versions/{version_id}/preview",
    response_model=PreviewOut,
    responses=_NOT_FOUND,
)
def get_preview(
    dataset_id: UuidPath,
    version_id: UuidPath,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> PreviewOut:
    """A page of rows in original order. The page size is capped by the server."""
    version = get_ready_version(session, dataset_id, version_id)
    page_size = min(limit or settings.default_page_size, settings.preview_max_rows)
    columns = (version.schema_json or {}).get("columns", [])
    return PreviewOut(
        columns=[PreviewColumnOut(name=c["name"], type=c["type"]) for c in columns],
        rows=preview_rows(store, version, offset=offset, limit=page_size),
        offset=offset,
        limit=page_size,
        total_rows=version.row_count,
    )


_UPLOAD_ERRORS: dict[int | str, dict[str, object]] = {
    400: {"model": ErrorResponse},
    404: {"model": ErrorResponse},
    408: {"model": ErrorResponse},
    409: {"model": ErrorResponse},
    413: {"model": ErrorResponse},
    415: {"model": ErrorResponse},
    429: {"model": ErrorResponse},
    507: {"model": ErrorResponse},
}


@router.post(
    "/import",
    status_code=201,
    response_model=ImportResponse,
    responses=_UPLOAD_ERRORS,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "required": ["file"],
                        "properties": {
                            "file": {"type": "string", "format": "binary"},
                            "name": {"type": "string", "maxLength": 200},
                            "dataset_id": {"type": "string", "format": "uuid"},
                            "encoding": {"type": "string", "enum": ["utf-8", "cp949"]},
                            "sheet": {"type": "string", "maxLength": 31},
                        },
                    }
                }
            },
        }
    },
)
async def import_file(
    request: Request, settings: SettingsDep, session: SessionDep, store: AnalyticsStoreDep
) -> ImportResponse:
    """Upload one CSV, XLSX, JSON, JSONL or Parquet file as a new dataset version.

    Without ``dataset_id`` a new dataset is created (named ``name`` or after the
    file). With ``dataset_id`` the file becomes the next version of that dataset.
    ``sheet`` picks the worksheet of an XLSX file (the first by default); the
    same workbook read from another sheet is not a duplicate.
    """
    largest_limit = max(settings.max_upload_bytes, settings.max_parquet_upload_bytes)
    gate: ImportGate = request.app.state.import_gate
    # Taken before the body is read, so a refused import does not upload first.
    with gate.slot():
        ensure_disk_space(settings, largest_limit)

        upload = await receive_upload(
            content_type=request.headers.get("content-type"),
            content_length=request.headers.get("content-length"),
            body=request.stream(),
            staging_path=settings.storage.new_staging_path(),
            limit_for=lambda file_format: settings.upload_limit_bytes(file_format.value),
            max_any_format_bytes=largest_limit,
        )
        # Parsing, loading and the catalog writes are blocking work, bounded by
        # DATACRAFT_IMPORT_TIMEOUT_SECONDS (ADR-019).
        result = await run_in_threadpool(run_import, session, store, settings, upload)
    return ImportResponse(
        dataset=dataset_out(result.dataset),
        version=dataset_version_out(result.version),
        file=file_asset_out(result.file),
        job_id=result.job.id,
    )


@router.post(
    "/import/preview",
    response_model=ImportPreviewOut,
    responses=_UPLOAD_ERRORS,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "required": ["file"],
                        "properties": {
                            "file": {"type": "string", "format": "binary"},
                            "encoding": {"type": "string", "enum": ["utf-8", "cp949"]},
                            "sheet": {"type": "string", "maxLength": 31},
                        },
                    }
                }
            },
        }
    },
)
async def preview_import(request: Request, settings: SettingsDep) -> ImportPreviewOut:
    """Read a file as an import would and show the result; nothing is stored (T32).

    Without ``encoding`` a CSV file is read with the first of UTF-8 and CP949
    that fits, and the answer says which. ``sheet`` picks the worksheet of an
    XLSX file (the first by default); the answer lists them all. The same
    upload limits, time limit and one-at-a-time rule as an import apply.
    """
    largest_limit = max(settings.max_upload_bytes, settings.max_parquet_upload_bytes)
    gate: ImportGate = request.app.state.import_gate
    with gate.slot():
        ensure_disk_space(settings, largest_limit)
        upload = await receive_upload(
            content_type=request.headers.get("content-type"),
            content_length=request.headers.get("content-length"),
            body=request.stream(),
            staging_path=settings.storage.new_staging_path(),
            limit_for=lambda file_format: settings.upload_limit_bytes(file_format.value),
            max_any_format_bytes=largest_limit,
        )
        preview = await run_in_threadpool(preview_upload, settings, upload)
    parsed = preview.parsed
    return ImportPreviewOut(
        file_name=upload.display_name,
        format=upload.file_format.value,
        size_bytes=upload.size_bytes,
        encoding=preview.encoding,
        encoding_detected=preview.encoding_detected,
        sheets=preview.sheets,
        sheet=preview.sheet,
        row_count=parsed.row_count,
        column_count=len(parsed.columns),
        columns=[ColumnOut.model_validate(column.as_dict()) for column in parsed.columns],
        warnings=[ParseWarningOut.model_validate(item.as_dict()) for item in parsed.warnings],
        rows=[
            [to_json_cell(value) for value in row]
            for row in parsed.frame.head(PREVIEW_ROWS).iter_rows()
        ],
    )
