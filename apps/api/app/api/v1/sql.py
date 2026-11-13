"""SQL Studio endpoints: what can be queried, check a query, run it, cancel it.

A query runs inside the request that asked for it (these are plain ``def``
endpoints, so each runs on a worker thread). The client chooses the query id,
which lets a second request cancel the first while it is still running.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request

from app.api.v1.datasets import AnalyticsStoreDep
from app.core.config import SettingsDep
from app.db.sqlite import SessionDep
from app.schemas.common import UUID_PATTERN, ErrorResponse
from app.schemas.sql import (
    SqlCancelOut,
    SqlQueryRequest,
    SqlResultOut,
    SqlTablesOut,
    SqlValidateRequest,
    SqlValidationOut,
    result_out,
    table_out,
    table_ref_out,
)
from app.services import query_executor
from app.services.query_executor import QueryRegistry

router = APIRouter(prefix="/sql", tags=["sql"])


def get_query_registry(request: Request) -> QueryRegistry:
    registry: QueryRegistry = request.app.state.query_registry
    return registry


QueryRegistryDep = Annotated[QueryRegistry, Depends(get_query_registry)]
QueryIdPath = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]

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
