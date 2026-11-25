"""SQL Studio API contracts."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from pydantic import Field, StringConstraints

from app.db.models import SavedQuery
from app.domain.exports import ExportFormat
from app.schemas.common import UUID_PATTERN, ApiModel
from app.schemas.datasets import ColumnType
from app.services.query_executor import QueryOutcome, TableListing
from app.services.saved_queries import MAX_NAME_LENGTH
from app.services.sql_exports import SqlExport
from app.services.sql_guard import MAX_SQL_LENGTH, DenyReason, QueryTable

#: The same bound the gate applies, so an oversized body is refused before it is parsed.
SqlText = Annotated[str, StringConstraints(max_length=MAX_SQL_LENGTH)]
QueryId = Annotated[str, StringConstraints(pattern=UUID_PATTERN, min_length=36, max_length=36)]
#: The server caps this at its own maximum; a larger request is not an error.
RowLimit = Annotated[int, Field(ge=1, le=1_000_000)]


class SqlColumnOut(ApiModel):
    name: str
    type: ColumnType


class SqlTableOut(ApiModel):
    """A dataset a query may read, under the name to write in ``FROM``."""

    name: str
    dataset_id: str
    version_id: str
    version_number: int
    row_count: int
    columns: list[SqlColumnOut]


class SqlTablesOut(ApiModel):
    tables: list[SqlTableOut]


class SqlTableRefOut(ApiModel):
    """A dataset version a query read (or would read)."""

    name: str
    dataset_id: str
    version_id: str
    version_number: int


class SqlValidateRequest(ApiModel):
    sql: SqlText
    max_rows: RowLimit | None = None


class SqlValidationOut(ApiModel):
    """Whether the query may run. Nothing is executed to decide this."""

    valid: bool
    #: Stable reason code and Korean explanation when the query is refused.
    reason: DenyReason | None
    message: str | None
    tables: list[SqlTableRefOut]
    #: Rows a run of this query would return at most.
    row_limit: int


class SqlQueryRequest(ApiModel):
    sql: SqlText
    #: Chosen by the client so the same id can cancel the query while it runs.
    query_id: QueryId
    max_rows: RowLimit | None = None


class SqlResultOut(ApiModel):
    """Rows of a finished query. Cells are JSON scalars in column order."""

    query_id: str
    columns: list[SqlColumnOut]
    rows: list[list[Any]]
    row_count: int
    #: True when the query had more rows than ``row_limit``.
    truncated: bool
    row_limit: int
    duration_ms: int
    tables: list[SqlTableRefOut]


class SqlCancelOut(ApiModel):
    query_id: str
    #: False when no query with this id was running (it may have just finished).
    cancelled: bool


def table_ref_out(table: QueryTable) -> SqlTableRefOut:
    return SqlTableRefOut(
        name=table.name,
        dataset_id=table.dataset_id,
        version_id=table.version_id,
        version_number=table.version_number,
    )


def table_out(listing: TableListing) -> SqlTableOut:
    return SqlTableOut(
        name=listing.table.name,
        dataset_id=listing.table.dataset_id,
        version_id=listing.table.version_id,
        version_number=listing.table.version_number,
        row_count=listing.row_count,
        columns=[SqlColumnOut(name=column.name, type=column.type) for column in listing.columns],
    )


def result_out(query_id: str, outcome: QueryOutcome) -> SqlResultOut:
    return SqlResultOut(
        query_id=query_id,
        columns=[SqlColumnOut(name=column.name, type=column.type) for column in outcome.columns],
        rows=outcome.rows,
        row_count=len(outcome.rows),
        truncated=outcome.truncated,
        row_limit=outcome.row_limit,
        duration_ms=outcome.duration_ms,
        tables=[table_ref_out(table) for table in outcome.tables],
    )


# --- result files and saved queries (T33, ADR-024) ------------------------------


class SqlExportRequest(ApiModel):
    sql: SqlText
    #: Chosen by the client; ``POST /sql/queries/{query_id}/cancel`` stops the export.
    query_id: QueryId
    format: ExportFormat


class SqlExportOut(ApiModel):
    """A temporary file with the whole result of a query. Its location is never exposed."""

    id: str
    format: ExportFormat
    #: Name offered to the browser.
    file_name: str
    size_bytes: int
    row_count: int
    column_count: int
    #: CSV only: text cells written with a leading apostrophe (formula guard).
    guarded_cells: int
    duration_ms: int
    #: After this the file is removed and ``GET /sql/exports/{id}`` answers 404.
    expires_at: datetime


def sql_export_out(export: SqlExport) -> SqlExportOut:
    return SqlExportOut(
        id=export.id,
        format=export.format,
        file_name=export.file_name,
        size_bytes=export.size_bytes,
        row_count=export.row_count,
        column_count=export.column_count,
        guarded_cells=export.guarded_cells,
        duration_ms=export.duration_ms,
        expires_at=export.expires_at,
    )


SavedQueryName = Annotated[str, StringConstraints(min_length=1, max_length=MAX_NAME_LENGTH)]
SavedQueryText = Annotated[str, StringConstraints(min_length=1, max_length=MAX_SQL_LENGTH)]


class SavedQueryRequest(ApiModel):
    name: SavedQueryName
    sql: SavedQueryText


class SavedQueryOut(ApiModel):
    id: str
    name: str
    sql: str
    created_at: datetime
    updated_at: datetime


class SavedQueryListOut(ApiModel):
    #: The most recently changed first.
    items: list[SavedQueryOut]


def saved_query_out(saved: SavedQuery) -> SavedQueryOut:
    return SavedQueryOut(
        id=saved.id,
        name=saved.name,
        sql=saved.sql,
        created_at=saved.created_at,
        updated_at=saved.updated_at,
    )
