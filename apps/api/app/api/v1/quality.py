"""Data quality report endpoints (ADR-013)."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Query, Request
from sqlalchemy.orm import Session

from app.api.v1.datasets import AnalyticsStoreDep
from app.core.config import SettingsDep
from app.db.models import QualityReport
from app.db.sqlite import SessionDep
from app.domain.quality import FindingCode
from app.schemas.common import UUID_PATTERN, ErrorResponse
from app.schemas.datasets import PreviewColumnOut
from app.schemas.quality import (
    FindingRowsOut,
    QualityReportListOut,
    QualityReportOut,
    QualityReportRequest,
    report_out,
    summary_out,
)
from app.services import quality

router = APIRouter(prefix="/quality-reports", tags=["quality"])

Uuid = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]
_NOT_FOUND: dict[int | str, dict[str, object]] = {404: {"model": ErrorResponse}}
_RUN_ERRORS: dict[int | str, dict[str, object]] = {
    404: {"model": ErrorResponse},
    408: {"model": ErrorResponse},
    413: {"model": ErrorResponse},
    429: {"model": ErrorResponse},
}


def _out(session: Session, report: QualityReport) -> QualityReportOut:
    version = quality.usable_version(session, report.dataset_version_id)
    rules, algorithm_version = quality.stored_rules(report)
    return report_out(report, version, rules, algorithm_version)


@router.get("", response_model=QualityReportListOut, responses=_NOT_FOUND)
def list_for_version(
    session: SessionDep,
    dataset_version_id: Annotated[str, Query(pattern=UUID_PATTERN, min_length=36, max_length=36)],
) -> QualityReportListOut:
    """Stored reports of one published dataset version, newest first."""
    version = quality.usable_version(session, dataset_version_id)
    items = []
    for report in quality.list_reports(session, version):
        rules, algorithm_version = quality.stored_rules(report)
        items.append(summary_out(report, version, rules, algorithm_version))
    return QualityReportListOut(items=items)


@router.post("", response_model=QualityReportOut, responses=_RUN_ERRORS)
def run(
    body: QualityReportRequest,
    request: Request,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
) -> QualityReportOut:
    """The report of a version under the given rules.

    A version never changes, so a report that was stored for the same rules
    is returned as it is; otherwise every row is measured now, within the
    quality time limit, and the result is stored.
    """
    version = quality.usable_version(session, body.dataset_version_id)
    gate: quality.QualityGate = request.app.state.quality_gate
    report = quality.create_report(session, store, settings, gate, version, body.rules)
    return _out(session, report)


@router.get("/{report_id}", response_model=QualityReportOut, responses=_NOT_FOUND)
def get_one(report_id: Uuid, session: SessionDep) -> QualityReportOut:
    return _out(session, quality.get_report(session, report_id))


@router.get(
    "/{report_id}/rows",
    response_model=FindingRowsOut,
    responses={
        404: {"model": ErrorResponse},
        408: {"model": ErrorResponse},
        422: {"model": ErrorResponse},
    },
)
def finding_rows(
    report_id: Uuid,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
    code: Annotated[FindingCode, Query()],
    column: Annotated[str | None, Query(min_length=1, max_length=128)] = None,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> FindingRowsOut:
    """The rows behind one finding of a stored report, in original order (T31).

    Only a finding the report has can be asked for (404 otherwise); a column
    whose values are all the same has no rows to pick (422). Rows are picked
    with the report's own rule and thresholds, so ``total`` equals the
    finding's count. At most the preview row limit is returned, within the
    SQL time limit (408).
    """
    page_size = min(limit or settings.preview_max_rows, settings.preview_max_rows)
    found = quality.finding_rows(session, store, settings, report_id, code, column, page_size)
    return FindingRowsOut(
        report_id=found.report.id,
        code=found.code,
        column=found.column,
        total=found.total,
        limit=found.limit,
        columns=[PreviewColumnOut(name=name, type=kind) for name, kind in found.columns],
        row_numbers=found.row_numbers,
        rows=found.rows,
    )
