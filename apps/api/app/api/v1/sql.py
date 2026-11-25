"""SQL Studio endpoints: what can be queried, check a query, run it, cancel it.

A query runs inside the request that asked for it (these are plain ``def``
endpoints, so each runs on a worker thread). The client chooses the query id,
which lets a second request cancel the first while it is still running.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request, Response
from fastapi.responses import FileResponse

from app.api.v1.datasets import AnalyticsStoreDep
from app.core.config import SettingsDep
from app.db.sqlite import SessionDep
from app.domain.exports import MEDIA_TYPES
from app.schemas.common import UUID_PATTERN, ErrorResponse
from app.schemas.sql import (
    SavedQueryListOut,
    SavedQueryOut,
    SavedQueryRequest,
    SqlCancelOut,
    SqlExportOut,
    SqlExportRequest,
    SqlQueryRequest,
    SqlResultOut,
    SqlTablesOut,
    SqlValidateRequest,
    SqlValidationOut,
    result_out,
    saved_query_out,
    sql_export_out,
    table_out,
    table_ref_out,
)
from app.services import query_executor, saved_queries, sql_exports
from app.services.query_executor import QueryRegistry

router = APIRouter(prefix="/sql", tags=["sql"])


def get_query_registry(request: Request) -> QueryRegistry:
    registry: QueryRegistry = request.app.state.query_registry
    return registry


QueryRegistryDep = Annotated[QueryRegistry, Depends(get_query_registry)]
QueryIdPath = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]
Uuid = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]

_QUERY_ERRORS: dict[int | str, dict[str, object]] = {
    400: {"model": ErrorResponse},
    408: {"model": ErrorResponse},
    409: {"model": ErrorResponse},
    413: {"model": ErrorResponse},
    429: {"model": ErrorResponse},
}


@router.get("/tables", response_model=SqlTablesOut)
def list_tables(session: SessionDep) -> SqlTablesOut:
    """Datasets a query may read, by the name to write in ``FROM``, with their columns.

    A name always means the latest published version of that dataset.
    """
    return SqlTablesOut(tables=[table_out(item) for item in query_executor.list_tables(session)])


@router.post("/validate", response_model=SqlValidationOut)
def validate(
    body: SqlValidateRequest, settings: SettingsDep, session: SessionDep
) -> SqlValidationOut:
    """Decide whether a query may run, without running it.

    A refused query is a normal answer here (``valid: false`` with the reason),
    not an error.
    """
    check = query_executor.inspect_query(session, settings, body.sql, max_rows=body.max_rows)
    return SqlValidationOut(
        valid=check.approved is not None,
        reason=check.denied.reason if check.denied else None,
        message=check.denied.message if check.denied else None,
        tables=[table_ref_out(table) for table in check.approved.tables] if check.approved else [],
        row_limit=check.row_limit,
    )


@router.post("/query", response_model=SqlResultOut, responses=_QUERY_ERRORS)
def run(
    body: SqlQueryRequest,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
    registry: QueryRegistryDep,
) -> SqlResultOut:
    """Run one read-only SELECT and return at most the row limit.

    Refusals are ``QUERY_DENIED`` (422, reason code in ``details``); a query
    that fails is ``QUERY_FAILED`` (400); the time, memory and concurrency
    limits are ``RESOURCE_LIMIT`` (408 / 413 / 429); a query stopped through
    the cancel endpoint is ``CANCELLED`` (409).
    """
    outcome = query_executor.run_query(
        session,
        store,
        settings,
        registry,
        body.sql,
        query_id=body.query_id,
        max_rows=body.max_rows,
    )
    return result_out(body.query_id, outcome)


@router.post("/queries/{query_id}/cancel", response_model=SqlCancelOut)
def cancel(query_id: QueryIdPath, registry: QueryRegistryDep) -> SqlCancelOut:
    """Stop the running query with this id. Harmless when it is not running."""
    return SqlCancelOut(query_id=query_id, cancelled=registry.cancel(query_id))


# --- result files (T33, ADR-024) -------------------------------------------------

_EXPORT_ERRORS: dict[int | str, dict[str, object]] = {
    **_QUERY_ERRORS,
    507: {"model": ErrorResponse},
}


@router.post("/exports", response_model=SqlExportOut, responses=_EXPORT_ERRORS)
def export_result(
    body: SqlExportRequest,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
    registry: QueryRegistryDep,
) -> SqlExportOut:
    """Write the whole result of one read-only SELECT to a temporary CSV or Parquet file.

    The query passes the same gate as ``/sql/query`` with the export row
    limit (``DATACRAFT_SQL_EXPORT_MAX_ROWS``); a larger result is refused
    (413) rather than cut off. It holds a query slot (429 when all are busy)
    and stops on ``POST /sql/queries/{query_id}/cancel`` (409) or after the
    export time limit (408). CSV text cells that a spreadsheet would read as
    a formula get a leading apostrophe. The file can be downloaded for an
    hour; the query text is never stored or logged.
    """
    export = sql_exports.create_sql_export(
        session,
        store,
        settings,
        registry,
        body.sql,
        query_id=body.query_id,
        file_format=body.format,
    )
    return sql_export_out(export)


@router.get(
    "/exports/{export_id}",
    response_class=FileResponse,
    responses={
        200: {
            "description": "The file",
            "content": {
                "text/csv": {"schema": {"type": "string", "format": "binary"}},
                "application/vnd.apache.parquet": {
                    "schema": {"type": "string", "format": "binary"}
                },
            },
        },
        404: {"model": ErrorResponse},
    },
)
def download_result(export_id: Uuid, settings: SettingsDep) -> FileResponse:
    """Download a SQL result file as an attachment, within an hour of making it."""
    path, file_format = sql_exports.download_path(settings, export_id)
    return FileResponse(
        path,
        media_type=MEDIA_TYPES[file_format],
        filename=sql_exports.download_name(file_format),
        content_disposition_type="attachment",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"},
    )


# --- saved queries (T33, ADR-024) -----------------------------------------------

_SAVED_ERRORS: dict[int | str, dict[str, object]] = {
    404: {"model": ErrorResponse},
    409: {"model": ErrorResponse},
    413: {"model": ErrorResponse},
}


@router.get("/saved-queries", response_model=SavedQueryListOut)
def list_saved(session: SessionDep) -> SavedQueryListOut:
    """Saved queries, the most recently changed first."""
    return SavedQueryListOut(
        items=[saved_query_out(item) for item in saved_queries.list_saved_queries(session)]
    )


@router.post(
    "/saved-queries", status_code=201, response_model=SavedQueryOut, responses=_SAVED_ERRORS
)
def create_saved(body: SavedQueryRequest, session: SessionDep) -> SavedQueryOut:
    """Keep the SQL text under a new name. Nothing is checked or run."""
    return saved_query_out(saved_queries.create_saved_query(session, body.name, body.sql))


@router.put("/saved-queries/{saved_id}", response_model=SavedQueryOut, responses=_SAVED_ERRORS)
def update_saved(saved_id: Uuid, body: SavedQueryRequest, session: SessionDep) -> SavedQueryOut:
    """Replace the name and text of a saved query."""
    return saved_query_out(saved_queries.update_saved_query(session, saved_id, body.name, body.sql))


@router.delete(
    "/saved-queries/{saved_id}",
    status_code=204,
    responses={404: {"model": ErrorResponse}},
)
def delete_saved(saved_id: Uuid, session: SessionDep) -> Response:
    """Delete a saved query. Only its text and name are removed."""
    saved_queries.delete_saved_query(session, saved_id)
    return Response(status_code=204)
