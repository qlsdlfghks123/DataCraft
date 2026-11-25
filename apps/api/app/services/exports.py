"""Exports: write a published dataset version to a CSV or Parquet file (ADR-014).

The file is written batch by batch from the analytics store, in the version's
row order, into ``<storage>/exports/.staging``; only a complete file is moved
to ``<storage>/exports/<uuid>.<ext>`` and recorded. The download name is
display metadata only. A version never changes, so an existing export of the
same version and format is returned instead of writing the file again.

Limits: one time budget (``DATACRAFT_EXPORT_TIMEOUT_SECONDS``), a maximum file
size (``DATACRAFT_MAX_EXPORT_BYTES``) and the free-disk reserve. A stopped
export leaves no file and no row.
"""

from __future__ import annotations

import hashlib
import os
import time
from pathlib import Path
from typing import BinaryIO

import duckdb
import polars as pl
import pyarrow as pa
import pyarrow.parquet as pq
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.core.storage import StoragePathError
from app.db.analytics_store import AnalyticsStore, BatchStream, QueryInterrupted
from app.db.models import AuditEvent, DatasetVersion, ExportFile, VersionStatus
from app.db.types import new_id
from app.domain.exports import (
    EXPORT_POLICY_VERSION,
    ExportFormat,
    download_name,
    guard_text_columns,
)

logger = get_logger("exports")

#: Cells per batch read from the store; rows per batch follow from the width.
BATCH_CELLS = 2_000_000
MIN_BATCH_ROWS = 1_000
MAX_BATCH_ROWS = 100_000
#: How dates and times are written to CSV (the importer reads them back).
CSV_DATETIME_FORMAT = "%Y-%m-%d %H:%M:%S%.f"
CSV_TIME_FORMAT = "%H:%M:%S%.f"
CSV_DATE_FORMAT = "%Y-%m-%d"


class TooLarge(Exception):
    """The file grew past ``DATACRAFT_MAX_EXPORT_BYTES`` (also for SQL results)."""


class OutOfDisk(Exception):
    """Writing would eat into the free-disk reserve."""


def batch_rows(column_count: int) -> int:
    return max(MIN_BATCH_ROWS, min(MAX_BATCH_ROWS, BATCH_CELLS // max(column_count, 1)))


def _not_found(message: str = "내보낸 파일을 찾을 수 없습니다.") -> AppError:
    return AppError(ErrorCode.NOT_FOUND, message, status_code=404)


def usable_version(session: Session, dataset_id: str, version_id: str) -> DatasetVersion:
    version = session.get(DatasetVersion, version_id)
    if (
        version is None
        or version.dataset_id != dataset_id
        or version.status != VersionStatus.READY.value
        or version.dataset.archived_at is not None
    ):
        raise _not_found("데이터셋 버전을 찾을 수 없습니다.")
    return version


def version_by_id(session: Session, version_id: str) -> DatasetVersion:
    version = session.get(DatasetVersion, version_id)
    if version is None:
        raise _not_found("데이터셋 버전을 찾을 수 없습니다.")
    return usable_version(session, version.dataset_id, version_id)


def file_path(settings: Settings, export: ExportFile) -> Path:
    """The stored file of an export, which must lie inside the exports folder."""
    storage = settings.storage
    try:
        path = storage.resolve(export.stored_path)
    except StoragePathError as error:
        logger.error("export path outside storage", extra={"export_id": export.id})
        raise _not_found() from error
    exports_root = storage.exports.resolve()
    if path.parent != exports_root:
        logger.error("export path outside the exports folder", extra={"export_id": export.id})
        raise _not_found()
    return path


def get_export(session: Session, settings: Settings, export_id: str) -> tuple[ExportFile, Path]:
    """An export of an active dataset whose file is present."""
    export = session.get(ExportFile, export_id)
    if export is None:
        raise _not_found()
    version = session.get(DatasetVersion, export.dataset_version_id)
    if version is None or version.dataset.archived_at is not None:
        raise _not_found()
    path = file_path(settings, export)
    if not path.is_file():
        raise _not_found("내보낸 파일이 저장소에 없습니다. 다시 내보내 주세요.")
    return export, path


def list_exports(session: Session, version: DatasetVersion) -> list[ExportFile]:
    return list(
        session.execute(
            select(ExportFile)
            .where(ExportFile.dataset_version_id == version.id)
            .order_by(ExportFile.created_at.desc(), ExportFile.id)
        ).scalars()
    )


# --- writing ----------------------------------------------------------------


def check_limits(settings: Settings, size: int) -> None:
    if size > settings.max_export_bytes:
        raise TooLarge
    if settings.storage.free_bytes() < settings.min_free_disk_bytes:
        raise OutOfDisk


def _csv(frame: pl.DataFrame, handle: BinaryIO, *, header: bool) -> None:
    """One batch as CSV; the first one carries the byte order mark and the header row."""
    frame.write_csv(
        handle,
        include_bom=header,
        include_header=header,
        datetime_format=CSV_DATETIME_FORMAT,
        time_format=CSV_TIME_FORMAT,
        date_format=CSV_DATE_FORMAT,
    )


def write_csv(stream: BatchStream, handle: BinaryIO, settings: Settings) -> int:
    """UTF-8 with BOM, header row, empty field = empty value, ``""`` = empty text."""
    guarded = 0
    first = True
    for batch in stream.batches:
        frame = pl.from_arrow(batch)
        if not isinstance(frame, pl.DataFrame):  # pragma: no cover - a batch is a table
            raise TypeError("unexpected batch")
        frame, count = guard_text_columns(frame)
        guarded += count
        _csv(frame, handle, header=first)
        first = False
        check_limits(settings, handle.tell())
    if first:
        # No rows: the header alone, so the file still names its columns.
        empty = pl.from_arrow(stream.schema.empty_table())
        if not isinstance(empty, pl.DataFrame):  # pragma: no cover
            raise TypeError("unexpected schema")
        _csv(empty, handle, header=True)
    return guarded


def write_parquet(stream: BatchStream, path: Path, settings: Settings) -> None:
    with pq.ParquetWriter(path, stream.schema) as writer:
        wrote = False
        for batch in stream.batches:
            writer.write_batch(batch)
            wrote = True
            check_limits(settings, path.stat().st_size)
        if not wrote:
            writer.write_table(pa.Table.from_batches([], schema=stream.schema))


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _reusable(
    session: Session, settings: Settings, version: DatasetVersion, file_format: ExportFormat
) -> ExportFile | None:
    existing = session.execute(
        select(ExportFile).where(
            ExportFile.dataset_version_id == version.id,
            ExportFile.format == file_format,
            ExportFile.policy_version == EXPORT_POLICY_VERSION,
        )
    ).scalar_one_or_none()
    if existing is None:
        return None
    try:
        path = file_path(settings, existing)
    except AppError:
        path = None
    if path is not None and path.is_file() and path.stat().st_size == existing.size_bytes:
        return existing
    # The file went missing (or was changed) outside the app: write it again.
    session.delete(existing)
    session.commit()
    return None


def create_export(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    version: DatasetVersion,
    file_format: ExportFormat,
) -> tuple[ExportFile, bool]:
    """The export of ``version`` as ``file_format``, and whether it already existed."""
    existing = _reusable(session, settings, version, file_format)
    if existing is not None:
        return existing, True

    storage = settings.storage
    if storage.free_bytes() < settings.min_free_disk_bytes:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            "저장 공간이 부족해 내보낼 수 없습니다.",
            status_code=507,
        )
    columns = [column["name"] for column in (version.schema_json or {}).get("columns", [])]
    export_id = new_id()
    staging = storage.new_export_staging_path()
    timeout = settings.export_timeout_seconds
    started = time.monotonic()
    guarded = 0
    try:
        with store.read_batches(
            version.physical_table,
            columns,
            batch_rows=batch_rows(len(columns)),
            timeout_seconds=timeout,
        ) as stream:
            if file_format == "csv":
                with staging.open("wb") as handle:
                    guarded = write_csv(stream, handle, settings)
            else:
                write_parquet(stream, staging, settings)
        size = staging.stat().st_size
        check_limits(settings, size)
        digest = _sha256(staging)
        relative = storage.export_relative_path(export_id, file_format)
        final = storage.resolve(relative)
        os.replace(staging, final)
    except QueryInterrupted as interrupted:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            f"{timeout:g}초 안에 파일을 만들지 못해 중단했습니다. 만들던 파일은 지웠습니다.",
            status_code=408,
        ) from interrupted
    except TooLarge as error:
        limit_mib = settings.max_export_bytes / (1024 * 1024)
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            f"내보낼 파일이 최대 크기({limit_mib:,.0f} MiB)를 넘어 중단했습니다. "
            "만들던 파일은 지웠습니다.",
            status_code=413,
        ) from error
    except OutOfDisk as error:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            "저장 공간이 부족해 내보내기를 중단했습니다. 만들던 파일은 지웠습니다.",
            status_code=507,
        ) from error
    except duckdb.OutOfMemoryException as error:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            "파일을 만드는 중 메모리 한도를 넘어 중단했습니다.",
            status_code=413,
        ) from error
    finally:
        staging.unlink(missing_ok=True)

    duration_ms = int((time.monotonic() - started) * 1000)
    export = ExportFile(
        id=export_id,
        dataset_version_id=version.id,
        format=file_format,
        policy_version=EXPORT_POLICY_VERSION,
        stored_path=relative,
        file_name=download_name(version.dataset.name, version.version_number, file_format),
        size_bytes=size,
        sha256=digest,
        row_count=version.row_count,
        guarded_cells=guarded,
    )
    session.add(export)
    session.add(
        AuditEvent(
            event_type="export.created",
            target_id=export_id,
            metadata_json={
                "dataset_version_id": version.id,
                "format": file_format,
                "size_bytes": size,
                "duration_ms": duration_ms,
            },
        )
    )
    try:
        session.commit()
    except BaseException:
        session.rollback()
        final.unlink(missing_ok=True)
        existing = _reusable(session, settings, version, file_format)
        if existing is not None:
            return existing, True
        raise
    logger.info(
        "export written",
        extra={
            "export_id": export_id,
            "format": file_format,
            "rows": version.row_count,
            "size_bytes": size,
            "duration_ms": duration_ms,
        },
    )
    return export, False
