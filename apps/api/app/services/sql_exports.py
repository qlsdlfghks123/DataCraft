"""SQL result exports: the whole result of an approved query as a file (T33, ADR-024).

The query goes through the same gate as SQL Studio (``query_executor.check_query``)
with the export row limit instead of the screen's, holds a query slot (so it
counts toward the concurrency limit and can be cancelled by its ``query_id``),
and is read as Arrow batches into ``exports/.staging``. A finished file moves
to ``exports/.sql-results/<uuid>.<ext>``; it is not recorded in the catalog and
is removed an hour later (or when the app starts). CSV files follow the
dataset export policy (ADR-014): UTF-8 with BOM, a header row and the formula
guard.
"""

from __future__ import annotations

import os
import time
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import duckdb
import pyarrow as pa
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.db.analytics_store import AnalyticsStore, BatchStream, QueryInterrupted
from app.db.models import AuditEvent
from app.db.types import new_id
from app.domain.exports import ExportFormat
from app.services.exports import (
    OutOfDisk,
    TooLarge,
    check_limits,
    write_csv,
    write_parquet,
)
from app.services.query_executor import QueryRegistry, check_export_query, query_failed

logger = get_logger("sql_exports")

#: Rows per Arrow batch read from the result.
BATCH_ROWS = 20_000
#: How long a SQL result file can be downloaded.
KEEP_SECONDS = 3600
#: The name the browser saves the file under.
DOWNLOAD_STEM = "SQL_결과"
FORMATS: tuple[ExportFormat, ...] = ("csv", "parquet")


class _TooManyRows(Exception):
    pass


@dataclass(frozen=True)
class SqlExport:
    id: str
    format: ExportFormat
    file_name: str
    size_bytes: int
    row_count: int
    column_count: int
    guarded_cells: int
    duration_ms: int
    expires_at: datetime


def unique_names(names: list[str]) -> list[str]:
    """Result column names made distinct: a repeated name gets ``_2``, ``_3``…"""
    seen: set[str] = set()
    result: list[str] = []
    for name in names:
        candidate = name
        counter = 2
        while candidate in seen:
            candidate = f"{name}_{counter}"
            counter += 1
        seen.add(candidate)
        result.append(candidate)
    return result


def _supported(data_type: pa.DataType) -> bool:
    """Types both writers handle as they are (the app's own column types)."""
    types = pa.types
    return bool(
        types.is_null(data_type)
        or types.is_boolean(data_type)
        or types.is_integer(data_type)
        or types.is_floating(data_type)
        or types.is_decimal(data_type)
        or types.is_string(data_type)
        or types.is_large_string(data_type)
        or types.is_date32(data_type)
        or types.is_timestamp(data_type)
        or types.is_time(data_type)
    )


def _as_text(column: pa.Array | pa.ChunkedArray) -> pa.Array:
    return pa.array(
        [None if value is None else str(value) for value in column.to_pylist()],
        type=pa.string(),
    )


class _Normalizer:
    """Distinct column names, unknown types as text, and the export row limit."""

    def __init__(self, schema: pa.Schema, max_rows: int) -> None:
        names = unique_names(list(schema.names))
        self.as_text = [not _supported(field.type) for field in schema]
        self.schema = pa.schema(
            [
                pa.field(name, pa.string() if text else field.type)
                for name, field, text in zip(names, schema, self.as_text, strict=True)
            ]
        )
        self.max_rows = max_rows
        self.rows = 0

    def batch(self, batch: pa.RecordBatch) -> pa.RecordBatch:
        self.rows += batch.num_rows
        if self.rows > self.max_rows:
            raise _TooManyRows
        columns = [
            _as_text(column) if text else column
            for column, text in zip(batch.columns, self.as_text, strict=True)
        ]
        return pa.RecordBatch.from_arrays(columns, schema=self.schema)

    def stream(self, source: BatchStream) -> BatchStream:
        def batches() -> Iterator[pa.RecordBatch]:
            for batch in source.batches:
                yield self.batch(batch)

        return BatchStream(schema=self.schema, batches=batches())


def results_dir(settings: Settings) -> Path:
    return settings.storage.sql_results


def remove_expired(settings: Settings, *, now: float | None = None) -> int:
    """Delete SQL result files older than ``KEEP_SECONDS``."""
    folder = results_dir(settings)
    if not folder.is_dir():
        return 0
    limit = (time.time() if now is None else now) - KEEP_SECONDS
    removed = 0
    for path in folder.iterdir():
        try:
            if path.is_file() and path.stat().st_mtime < limit:
                path.unlink(missing_ok=True)
                removed += 1
        except OSError:
            continue
    return removed


def _not_found() -> AppError:
    return AppError(
        ErrorCode.NOT_FOUND,
        "SQL 결과 파일이 없습니다. 받을 수 있는 시간(1시간)이 지났거나 앱이 다시 시작했습니다. "
        "쿼리를 다시 내보내 주세요.",
        status_code=404,
    )


def download_path(settings: Settings, export_id: str) -> tuple[Path, ExportFormat]:
    """The file of a SQL result export that may still be downloaded."""
    folder = results_dir(settings)
    for file_format in FORMATS:
        # ``export_id`` was checked as a UUID by the route; the name is ours.
        path = folder / f"{export_id}.{file_format}"
        if path.is_file():
            if path.stat().st_mtime < time.time() - KEEP_SECONDS:
                path.unlink(missing_ok=True)
                raise _not_found()
            return path, file_format
    raise _not_found()


def download_name(file_format: ExportFormat) -> str:
    return f"{DOWNLOAD_STEM}.{file_format}"


def create_sql_export(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    registry: QueryRegistry,
    sql: str,
    *,
    query_id: str,
    file_format: ExportFormat,
) -> SqlExport:
    """Run ``sql`` through the gate and write its whole result to a temporary file."""
    max_rows = settings.sql_export_max_rows
    approved = check_export_query(session, settings, sql)
    remove_expired(settings)
    storage = settings.storage
    if storage.free_bytes() < settings.min_free_disk_bytes:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT, "저장 공간이 부족해 내보낼 수 없습니다.", status_code=507
        )
    timeout = settings.export_timeout_seconds
    export_id = new_id()
    staging = storage.new_export_staging_path()
    started = time.monotonic()
    guarded = 0
    try:
        with (
            registry.slot(query_id) as attach,
            store.stream_approved_select(
                approved.sql,
                batch_rows=BATCH_ROWS,
                timeout_seconds=timeout,
                on_start=attach,
            ) as source,
        ):
            normalizer = _Normalizer(source.schema, max_rows)
            stream = normalizer.stream(source)
            if file_format == "csv":
                with staging.open("wb") as handle:
                    guarded = write_csv(stream, handle, settings)
            else:
                write_parquet(stream, staging, settings)
        size = staging.stat().st_size
        check_limits(settings, size)
        final = results_dir(settings) / f"{export_id}.{file_format}"
        final.parent.mkdir(parents=True, exist_ok=True)
        os.replace(staging, final)
    except QueryInterrupted as interrupted:
        if interrupted.timed_out:
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                f"{timeout:g}초 안에 파일을 만들지 못해 중단했습니다. 만들던 파일은 지웠습니다.",
                status_code=408,
            ) from interrupted
        raise AppError(
            ErrorCode.CANCELLED,
            "내보내기를 취소했습니다. 만들던 파일은 지웠습니다.",
            status_code=409,
        ) from interrupted
    except _TooManyRows as error:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            f"결과가 {max_rows:,}행을 넘어 내보내지 않았습니다. 조건을 좁히거나, 파이프라인으로 "
            "결과 데이터셋을 만든 뒤 데이터셋 화면에서 내보내 주세요.",
            status_code=413,
        ) from error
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
    except duckdb.Error as error:
        raise query_failed(error) from error
    finally:
        staging.unlink(missing_ok=True)

    duration_ms = int((time.monotonic() - started) * 1000)
    session.add(
        AuditEvent(
            event_type="sql.exported",
            target_id=export_id,
            metadata_json={
                "format": file_format,
                "rows": normalizer.rows,
                "size_bytes": size,
                "duration_ms": duration_ms,
            },
        )
    )
    session.commit()
    # Only counts and timing - never the query text or a value (ADR-009).
    logger.info(
        "sql result exported",
        extra={
            "query_id": query_id,
            "format": file_format,
            "rows": normalizer.rows,
            "size_bytes": size,
            "duration_ms": duration_ms,
        },
    )
    return SqlExport(
        id=export_id,
        format=file_format,
        file_name=download_name(file_format),
        size_bytes=size,
        row_count=normalizer.rows,
        column_count=len(normalizer.schema),
        guarded_cells=guarded,
        duration_ms=duration_ms,
        expires_at=datetime.now(UTC) + timedelta(seconds=KEEP_SECONDS),
    )
