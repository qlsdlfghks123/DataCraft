"""SQL Studio API contracts."""

from __future__ import annotations

from typing import Annotated, Any

from pydantic import Field, StringConstraints

from app.schemas.common import UUID_PATTERN, ApiModel
from app.schemas.datasets import ColumnType
from app.services.query_executor import QueryOutcome, TableListing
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
