"""Dataset endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Request
from starlette.concurrency import run_in_threadpool

from app.core.config import SettingsDep
from app.db.sqlite import SessionDep
from app.schemas.common import ErrorResponse
from app.schemas.datasets import FileAssetOut, ImportResponse
from app.services.imports import ensure_disk_space, store_upload
from app.services.upload_stream import receive_upload

router = APIRouter(prefix="/datasets", tags=["datasets"])

_UPLOAD_ERRORS: dict[int | str, dict[str, object]] = {
    400: {"model": ErrorResponse},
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
                        "properties": {"file": {"type": "string", "format": "binary"}},
                    }
                }
            },
        }
    },
)
async def import_file(
    request: Request, settings: SettingsDep, session: SessionDep
) -> ImportResponse:
    """Upload one CSV, XLSX, JSON, JSONL or Parquet file."""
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
    # Content checks and the catalog write are blocking work.
    asset = await run_in_threadpool(store_upload, session, settings, upload)
    return ImportResponse(file=FileAssetOut.model_validate(asset))
