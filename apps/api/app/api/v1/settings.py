"""Read-only view of the limits the server enforces, for display in the UI."""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter

from app.core.config import SettingsDep
from app.schemas.common import ApiModel
from app.services.file_validation import EXTENSION_FORMATS
from app.services.parsing import SUPPORTED_ENCODINGS
from app.services.storage_usage import StorageKey, storage_usage

router = APIRouter(prefix="/settings", tags=["settings"])


class LimitsOut(ApiModel):
    max_upload_bytes: int
    max_parquet_upload_bytes: int
    allowed_extensions: list[str]
    csv_encodings: list[str]
    max_import_rows: int
    max_import_columns: int
    import_timeout_seconds: float
    import_max_concurrent: int
    preview_max_rows: int
    default_page_size: int
    api_max_rows: int
    pipeline_timeout_seconds: float
    pipeline_max_join_rows: int
    sql_default_rows: int
    sql_max_rows: int
    sql_timeout_seconds: float
    sql_memory_limit_mb: int
    sql_max_concurrent: int
    quality_timeout_seconds: float
    export_timeout_seconds: float
    max_export_bytes: int
    sql_export_max_rows: int


@router.get("/limits", response_model=LimitsOut)
def get_limits(settings: SettingsDep) -> LimitsOut:
    return LimitsOut(
        max_upload_bytes=settings.max_upload_bytes,
        max_parquet_upload_bytes=settings.max_parquet_upload_bytes,
        allowed_extensions=sorted(EXTENSION_FORMATS),
        csv_encodings=list(SUPPORTED_ENCODINGS),
        max_import_rows=settings.max_import_rows,
        max_import_columns=settings.max_import_columns,
        import_timeout_seconds=settings.import_timeout_seconds,
        import_max_concurrent=settings.import_max_concurrent,
        preview_max_rows=settings.preview_max_rows,
        default_page_size=settings.default_page_size,
        api_max_rows=settings.api_max_rows,
        pipeline_timeout_seconds=settings.pipeline_timeout_seconds,
        pipeline_max_join_rows=settings.pipeline_max_join_rows,
        sql_default_rows=settings.sql_default_rows,
        sql_max_rows=settings.sql_max_rows,
        sql_timeout_seconds=settings.sql_timeout_seconds,
        sql_memory_limit_mb=settings.sql_memory_limit_mb,
        sql_max_concurrent=settings.sql_max_concurrent,
        quality_timeout_seconds=settings.quality_timeout_seconds,
        export_timeout_seconds=settings.export_timeout_seconds,
        max_export_bytes=settings.max_export_bytes,
        sql_export_max_rows=settings.sql_export_max_rows,
    )


class StorageItemOut(ApiModel):
    key: StorageKey
    bytes: int
    files: int


class LastBackupOut(ApiModel):
    """The last backup scripts/backup.ps1 recorded in the volume (ADR-024)."""

    finished_at: datetime
    #: The archive's file name in the host's backups folder (no path).
    file_name: str
    size_bytes: int


class StorageUsageOut(ApiModel):
    """What the storage folder holds, by part, and the free disk space. No paths."""

    items: list[StorageItemOut]
    total_bytes: int
    free_bytes: int
    #: None when no backup has been recorded (or the record is unreadable).
    last_backup: LastBackupOut | None


@router.get("/storage", response_model=StorageUsageOut)
def get_storage(settings: SettingsDep) -> StorageUsageOut:
    """Space used by each part of the storage folder and the last recorded backup (T33)."""
    usage = storage_usage(settings)
    last = usage.last_backup
    return StorageUsageOut(
        items=[
            StorageItemOut(key=item.key, bytes=item.bytes, files=item.files) for item in usage.items
        ],
        total_bytes=usage.total_bytes,
        free_bytes=usage.free_bytes,
        last_backup=(
            None
            if last is None
            else LastBackupOut(
                finished_at=last.finished_at, file_name=last.file_name, size_bytes=last.size_bytes
            )
        ),
    )
