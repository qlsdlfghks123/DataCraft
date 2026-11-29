"""SQL Studio execution: approve a query, run it within limits, shape the result.

Nothing here builds SQL from user text. A query goes through
``sql_guard.approve`` and only the SQL that returns is handed to the store.
"""

from __future__ import annotations

import re
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

import duckdb
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.db.analytics_store import AnalyticsStore, QueryInterrupted
from app.db.models import Dataset, DatasetVersion, VersionStatus
from app.schemas.common import ErrorDetail
from app.services.datasets import to_json_cell
from app.services.parsing import LogicalType
from app.services.sql_guard import ApprovedQuery, QueryDenied, QueryTable, approve

logger = get_logger("sql")

_PHYSICAL_NAME_RE = re.compile(r"ds_[0-9a-f]{32}", re.IGNORECASE)
_INTERNAL_NAME_RE = re.compile(r"__row_index|dc_cte_\d+", re.IGNORECASE)
_MAX_ERROR_DETAIL = 300
_INTEGER_TYPES = frozenset(
    {
        "TINYINT",
        "SMALLINT",
        "INTEGER",
        "BIGINT",
        "HUGEINT",
        "UTINYINT",
        "USMALLINT",
        "UINTEGER",
        "UBIGINT",
        "UHUGEINT",
    }
)
#: DuckDB failures caused by the query itself, whose first line helps the user.
_EXPLAINABLE = (
    duckdb.BinderException,
    duckdb.CatalogException,
    duckdb.ConversionException,
    duckdb.InvalidInputException,
    duckdb.OutOfRangeException,
    duckdb.ParserException,
)


@dataclass(frozen=True)
class ResultColumn:
    name: str
    #: One of the app's column types; anything else DuckDB returns is shown as text.
    type: LogicalType


@dataclass(frozen=True)
class QueryOutcome:
    columns: list[ResultColumn]
    #: JSON-safe values, at most ``row_limit`` rows.
    rows: list[list[Any]]
    #: True when the query had more rows than were returned.
    truncated: bool
    row_limit: int
    duration_ms: int
    tables: tuple[QueryTable, ...]


class QueryRegistry:
    """Queries that are running now: caps how many, and lets one be cancelled."""

    def __init__(self, max_concurrent: int) -> None:
        self._max = max_concurrent
        self._lock = threading.Lock()
        self._running: dict[str, Callable[[], None] | None] = {}
        self._cancelled: set[str] = set()

    @contextmanager
    def slot(self, query_id: str) -> Iterator[Callable[[Callable[[], None]], None]]:
        """Reserve a place for ``query_id``. Yields the function that takes its interrupter."""
        with self._lock:
            if query_id in self._running:
                raise AppError(
                    ErrorCode.CONFLICT, "같은 쿼리가 이미 실행 중입니다.", status_code=409
                )
            if len(self._running) >= self._max:
                raise AppError(
                    ErrorCode.RESOURCE_LIMIT,
                    f"쿼리는 동시에 {self._max}개까지 실행할 수 있습니다. "
                    "실행 중인 쿼리가 끝난 뒤 다시 시도해 주세요.",
                    status_code=429,
                )
            self._running[query_id] = None

        def attach(interrupt: Callable[[], None]) -> None:
            with self._lock:
                self._running[query_id] = interrupt
                cancelled = query_id in self._cancelled
            if cancelled:
                # The cancellation arrived before the query had started.
                interrupt()

        try:
            yield attach
        finally:
            with self._lock:
                self._running.pop(query_id, None)
                self._cancelled.discard(query_id)

    def running_count(self) -> int:
        """How many queries (and SQL result exports) are running now."""
        with self._lock:
            return len(self._running)

    def cancel(self, query_id: str) -> bool:
        """Stop a running query. False when no query with this id is running."""
        with self._lock:
            if query_id not in self._running:
                return False
            self._cancelled.add(query_id)
            interrupt = self._running[query_id]
        if interrupt is not None:
            interrupt()
        return True

    def is_running(self, query_id: str) -> bool:
        with self._lock:
            return query_id in self._running

    def was_cancelled(self, query_id: str) -> bool:
        with self._lock:
            return query_id in self._cancelled


@dataclass(frozen=True)
class TableColumn:
    name: str
    type: LogicalType


@dataclass(frozen=True)
class TableListing:
    """What the dataset browser shows for one table. Never the physical name."""

    table: QueryTable
    row_count: int
    columns: tuple[TableColumn, ...]


def _latest_versions(session: Session) -> list[tuple[Dataset, DatasetVersion]]:
    """Every active dataset with its latest published version, ordered by name."""
    latest = (
        select(
            DatasetVersion.dataset_id,
            func.max(DatasetVersion.version_number).label("version_number"),
        )
        .where(DatasetVersion.status == VersionStatus.READY.value)
        .group_by(DatasetVersion.dataset_id)
        .subquery()
    )
    rows = session.execute(
        select(Dataset, DatasetVersion)
        .join(latest, latest.c.dataset_id == Dataset.id)
        .join(
            DatasetVersion,
            (DatasetVersion.dataset_id == Dataset.id)
            & (DatasetVersion.version_number == latest.c.version_number),
        )
        .where(Dataset.archived_at.is_(None))
        .order_by(Dataset.name)
    ).all()
    return [(dataset, version) for dataset, version in rows]


def _query_table(dataset: Dataset, version: DatasetVersion) -> QueryTable:
    return QueryTable(
        name=dataset.name,
        physical_table=version.physical_table,
        columns=tuple(column["name"] for column in (version.schema_json or {}).get("columns", [])),
        dataset_id=dataset.id,
        version_id=version.id,
        version_number=version.version_number,
    )


def load_catalog(session: Session) -> dict[str, QueryTable]:
    """The tables a query may read, by dataset name."""
    return {
        dataset.name: _query_table(dataset, version)
        for dataset, version in _latest_versions(session)
    }


def list_tables(session: Session) -> list[TableListing]:
    """The same tables as ``load_catalog`` with what a person needs to write a query."""
    return [
        TableListing(
            table=_query_table(dataset, version),
            row_count=version.row_count,
            columns=tuple(
                TableColumn(name=column["name"], type=column["type"])
                for column in (version.schema_json or {}).get("columns", [])
            ),
        )
        for dataset, version in _latest_versions(session)
    ]


def _row_limit(settings: Settings, requested: int | None) -> int:
    return min(requested or settings.sql_default_rows, settings.sql_max_rows)


def _denied(denied: QueryDenied) -> AppError:
    return AppError(
        ErrorCode.QUERY_DENIED,
        denied.message,
        status_code=422,
        details=[ErrorDetail(field="reason", message=denied.reason)],
    )


@dataclass(frozen=True)
class QueryCheck:
    """The gate's decision on a query: exactly one of ``approved`` and ``denied``."""

    approved: ApprovedQuery | None
    denied: QueryDenied | None
    row_limit: int


def inspect_query(
    session: Session, settings: Settings, sql: str, *, max_rows: int | None = None
) -> QueryCheck:
    """Decide whether ``sql`` may run, without running it. A refusal is a result."""
    row_limit = _row_limit(settings, max_rows)
    try:
        approved = approve(sql, load_catalog(session), max_rows=row_limit)
    except QueryDenied as denied:
        return QueryCheck(approved=None, denied=denied, row_limit=row_limit)
    return QueryCheck(approved=approved, denied=None, row_limit=row_limit)


def check_query(
    session: Session, settings: Settings, sql: str, *, max_rows: int | None = None
) -> ApprovedQuery:
    """The query to execute for ``sql``. Raises ``AppError`` when it is refused."""
    check = inspect_query(session, settings, sql, max_rows=max_rows)
    if check.approved is None:
        assert check.denied is not None  # noqa: S101 - one of the two is always set
        raise _denied(check.denied) from check.denied
    return check.approved


def check_export_query(session: Session, settings: Settings, sql: str) -> ApprovedQuery:
    """The query to execute for a result file: the same gate, the export row limit.

    The screen's row limits (``sql_max_rows``) do not apply; a file holds the
    whole result up to ``sql_export_max_rows`` (T33, ADR-024).
    """
    try:
        return approve(sql, load_catalog(session), max_rows=settings.sql_export_max_rows)
    except QueryDenied as denied:
        raise _denied(denied) from denied


def _logical_type(duckdb_type: str) -> LogicalType:
    base = duckdb_type.split("(", 1)[0].strip().upper()
    if base in _INTEGER_TYPES:
        return "integer"
    if base in {"DOUBLE", "FLOAT", "REAL"}:
        return "float"
    if base in {"DECIMAL", "NUMERIC"}:
        return "decimal"
    if base == "BOOLEAN":
        return "boolean"
    if base == "DATE":
        return "date"
    if base.startswith("TIMESTAMP"):
        return "datetime"
    if base == "TIME":
        return "time"
    return "string"


def _cell(value: Any) -> Any:
    # Decimals keep every digit as text, like the dataset preview (ADR-017).
    return to_json_cell(value)


def _safe_detail(error: duckdb.Error) -> str:
    """The first line of DuckDB's message, without internal names or the query text."""
    first_line = str(error).split("\n", 1)[0].strip()
    first_line = _PHYSICAL_NAME_RE.sub("(데이터셋)", first_line)
    first_line = _INTERNAL_NAME_RE.sub("(내부 이름)", first_line)
    return first_line[:_MAX_ERROR_DETAIL]


def query_failed(error: duckdb.Error) -> AppError:
    if isinstance(error, duckdb.OutOfMemoryException):
        return AppError(
            ErrorCode.RESOURCE_LIMIT,
            "쿼리가 메모리 한도를 넘어 중단했습니다. 조건을 좁히거나 필요한 열만 선택해 주세요.",
            status_code=413,
        )
    if isinstance(error, _EXPLAINABLE):
        return AppError(
            ErrorCode.QUERY_FAILED,
            "쿼리를 실행하지 못했습니다. 열 이름과 자료형을 확인해 주세요.",
            status_code=400,
            details=[ErrorDetail(field="sql", message=_safe_detail(error))],
        )
    # Not something the user can fix from the message: keep it out of the response.
    logger.error("query failed", extra={"exception_type": type(error).__name__})
    return AppError(
        ErrorCode.QUERY_FAILED,
        "쿼리를 실행하는 중 문제가 발생했습니다.",
        status_code=400,
    )


def run_query(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    registry: QueryRegistry,
    sql: str,
    *,
    query_id: str,
    max_rows: int | None = None,
) -> QueryOutcome:
    """Approve and execute ``sql``. Raises ``AppError`` for every refusal and failure."""
    approved = check_query(session, settings, sql, max_rows=max_rows)
    started = time.monotonic()
    with registry.slot(query_id) as attach:
        try:
            result = store.run_approved_select(
                approved.sql,
                max_rows=approved.row_limit,
                timeout_seconds=settings.sql_timeout_seconds,
                on_start=attach,
            )
        except QueryInterrupted as interrupted:
            if interrupted.timed_out:
                raise AppError(
                    ErrorCode.RESOURCE_LIMIT,
                    f"쿼리가 {settings.sql_timeout_seconds:g}초 안에 끝나지 않아 중단했습니다. "
                    "조건을 좁히거나 결합을 줄여 주세요.",
                    status_code=408,
                ) from interrupted
            raise AppError(
                ErrorCode.CANCELLED, "쿼리 실행을 취소했습니다.", status_code=409
            ) from interrupted
        except duckdb.Error as error:
            raise query_failed(error) from error
    duration_ms = int((time.monotonic() - started) * 1000)

    truncated = len(result.rows) > approved.row_limit
    rows = result.rows[: approved.row_limit]
    # Only counts and timing are logged - never the query text or any value.
    logger.info(
        "query finished",
        extra={
            "query_id": query_id,
            "rows": len(rows),
            "truncated": truncated,
            "duration_ms": duration_ms,
        },
    )
    return QueryOutcome(
        columns=[ResultColumn(name, _logical_type(kind)) for name, kind in result.columns],
        rows=[[_cell(value) for value in row] for row in rows],
        truncated=truncated,
        row_limit=approved.row_limit,
        duration_ms=duration_ms,
        tables=approved.tables,
    )
