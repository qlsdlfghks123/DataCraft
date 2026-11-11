"""Dataset endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.concurrency import run_in_threadpool

from app.core.config import SettingsDep
from app.db.analytics_store import AnalyticsStore
from app.db.sqlite import SessionDep
from app.schemas.common import ErrorResponse
from app.schemas.datasets import (
    ImportResponse,
    dataset_out,
    dataset_version_out,
    file_asset_out,
)
from app.services.imports import ensure_disk_space, run_import
from app.services.upload_stream import receive_upload

router = APIRouter(prefix="/datasets", tags=["datasets"])


def get_analytics_store(request: Request) -> AnalyticsStore:
    store: AnalyticsStore = request.app.state.analytics_store
    return store


AnalyticsStoreDep = Annotated[AnalyticsStore, Depends(get_analytics_store)]

_UPLOAD_ERRORS: dict[int | str, dict[str, object]] = {
    400: {"model": ErrorResponse},
    404: {"model": ErrorResponse},
    409: {"model": ErrorResponse},
    413: {"model": ErrorResponse},
    415: {"model": ErrorResponse},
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
    """
    largest_limit = max(settings.max_upload_bytes, settings.max_parquet_upload_bytes)
    ensure_disk_space(settings, largest_limit)

    upload = await receive_upload(
        content_type=request.headers.get("content-type"),
        content_length=request.headers.get("content-length"),
        body=request.stream(),
        staging_path=settings.storage.new_staging_path(),
        limit_for=lambda file_format: settings.upload_limit_bytes(file_format.value),
        max_any_format_bytes=largest_limit,
    )
    # Parsing, loading and the catalog writes are blocking work.
    result = await run_in_threadpool(run_import, session, store, settings, upload)
    return ImportResponse(
        dataset=dataset_out(result.dataset),
        version=dataset_version_out(result.version),
        file=file_asset_out(result.file),
        job_id=result.job.id,
    )
