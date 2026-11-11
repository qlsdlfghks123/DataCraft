"""File import service: validate a received upload and store it permanently."""

from __future__ import annotations

from pathlib import Path

from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.db.models import AuditEvent, FileAsset
from app.db.types import new_id
from app.services.file_validation import validate_content
from app.services.upload_stream import ReceivedUpload

logger = get_logger("imports")


def ensure_disk_space(settings: Settings, incoming_bytes: int) -> None:
    """Refuse an upload that would leave less than the configured free-space reserve."""
    if settings.storage.free_bytes() - incoming_bytes < settings.min_free_disk_bytes:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            "저장 공간이 부족해 파일을 불러올 수 없습니다. 디스크 여유 공간을 확보해 주세요.",
            status_code=507,
        )


def store_upload(session: Session, settings: Settings, upload: ReceivedUpload) -> FileAsset:
    """Validate the staged file's content and move it to its permanent location.

    On any failure the staged or stored file is removed and no catalog row
    remains, so a rejected upload leaves nothing behind.
    """
    storage = settings.storage
    file_id = new_id()
    extension = upload.file_format.value
    relative_path = storage.upload_relative_path(file_id, extension)
    final_path = storage.resolve(relative_path)

    try:
        validate_content(
            upload.staging_path,
            upload.file_format,
            max_xlsx_uncompressed_bytes=settings.max_xlsx_uncompressed_bytes,
            max_xlsx_entries=settings.max_xlsx_entries,
        )
        final_path.parent.mkdir(parents=True, exist_ok=False)
        upload.staging_path.replace(final_path)
    except BaseException:
        upload.staging_path.unlink(missing_ok=True)
        _remove_stored(final_path)
        raise

    asset = FileAsset(
        id=file_id,
        display_name=upload.display_name,
        stored_path=relative_path,
        sha256=upload.sha256,
        size_bytes=upload.size_bytes,
        format=extension,
    )
    try:
        session.add(asset)
        session.add(
            AuditEvent(
                event_type="file.uploaded",
                target_id=file_id,
                metadata_json={"format": extension, "size_bytes": upload.size_bytes},
            )
        )
        session.commit()
    except BaseException:
        session.rollback()
        _remove_stored(final_path)
        raise

    logger.info(
        "file stored",
        extra={"file_id": file_id, "format": extension, "size_bytes": upload.size_bytes},
    )
    return asset


def _remove_stored(final_path: Path) -> None:
    final_path.unlink(missing_ok=True)
    if final_path.parent.is_dir() and not any(final_path.parent.iterdir()):
        final_path.parent.rmdir()
