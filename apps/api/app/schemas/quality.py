"""Data quality report API contracts (ADR-013)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import ConfigDict, Field

from app.db.models import DatasetVersion, QualityReport
from app.domain.quality import FindingCode, Level, OutlierMethod, QualityRules, TextType
from app.schemas.common import UUID_PATTERN, ApiModel
from app.schemas.datasets import ColumnType, PreviewColumnOut

#: A reported extreme: a number, or ISO 8601 text for dates and times.
RangeValue = int | float | str | None


class QualityReportRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")

    dataset_version_id: str = Field(pattern=UUID_PATTERN, min_length=36, max_length=36)
    rules: QualityRules = Field(default_factory=QualityRules)


class NumericSummaryOut(ApiModel):
    """Statistics of the finite values (NaN and infinity left out)."""

    count: int
    mean: float | None
    #: Population standard deviation.
    std: float | None
    q1: float | None
    median: float | None
    q3: float | None
    iqr: float | None


class OutliersOut(ApiModel):
    method: OutlierMethod
    #: False when the column has too few values or only one value.
    evaluated: bool
    skipped_reason: str | None
    lower_bound: float | None
    upper_bound: float | None
    below: int
    above: int
    count: int


class ValueCountOut(ApiModel):
    value: str
    count: int


class MixedTypeOut(ApiModel):
    """A text column whose values mostly follow one type."""

    dominant_type: TextType
    matching: int
    non_matching: int
    #: The most frequent values that do not follow the type.
    examples: list[ValueCountOut]


class ColumnProfileOut(ApiModel):
    name: str
    type: ColumnType
    position: int
    non_null_count: int
    null_count: int
    null_ratio: float
    nan_count: int
    infinite_count: int
    blank_count: int
    constant: bool
    #: Smallest and largest value: finite numbers, dates and times; None otherwise.
    minimum: RangeValue
    maximum: RangeValue
    numeric: NumericSummaryOut | None
    outliers: OutliersOut | None
    mixed_type: MixedTypeOut | None


class DuplicateGroupOut(ApiModel):
    #: 1-based row number of the first occurrence.
    first_row: int
    #: Rows in the group, the first occurrence included.
    count: int


class DuplicatesOut(ApiModel):
    #: Rows equal to an earlier row in every column.
    duplicate_rows: int
    duplicate_groups: int
    ratio: float
    examples: list[DuplicateGroupOut]


class FindingOut(ApiModel):
    code: FindingCode
    #: ``warning`` deserves attention; ``info`` is for reference. Never "error".
    level: Level
    column: str | None
    message: str
    count: int | None


class QualityResultsOut(ApiModel):
    """The stored results document (read back and checked before it is served)."""

    schema_version: Literal[1]
    row_count: int
    column_count: int
    duplicates: DuplicatesOut
    columns: list[ColumnProfileOut]
    findings: list[FindingOut]
    warning_count: int
    info_count: int


class QualityReportSummaryOut(ApiModel):
    id: str
    dataset_id: str
    dataset_version_id: str
    version_number: int
    rules: QualityRules
    algorithm_version: int
    warning_count: int
    info_count: int
    duration_ms: int
    created_at: datetime


class QualityReportOut(QualityReportSummaryOut):
    """A full report. Messages are Korean sentences built from the numbers."""

    row_count: int
    column_count: int
    duplicates: DuplicatesOut
    columns: list[ColumnProfileOut]
    findings: list[FindingOut]


class QualityReportListOut(ApiModel):
    items: list[QualityReportSummaryOut]


class FindingRowsOut(ApiModel):
    """Rows of the report's dataset version that one finding counted (T31).

    Picked with the rule and thresholds the report used, in original order.
    ``total`` counts every such row; at most ``limit`` are returned.
    """

    report_id: str
    code: FindingCode
    column: str | None
    total: int
    limit: int
    columns: list[PreviewColumnOut]
    #: 1-based row numbers of the returned rows, as in the dataset preview.
    row_numbers: list[int]
    #: Cells are JSON scalars in column order, as in the dataset preview.
    rows: list[list[Any]]


def summary_out(
    report: QualityReport, version: DatasetVersion, rules: QualityRules, algorithm_version: int
) -> QualityReportSummaryOut:
    results = report.results_json or {}
    return QualityReportSummaryOut(
        id=report.id,
        dataset_id=version.dataset_id,
        dataset_version_id=version.id,
        version_number=version.version_number,
        rules=rules,
        algorithm_version=algorithm_version,
        warning_count=int(results.get("warning_count", 0)),
        info_count=int(results.get("info_count", 0)),
        duration_ms=report.duration_ms,
        created_at=report.created_at,
    )


def report_out(
    report: QualityReport, version: DatasetVersion, rules: QualityRules, algorithm_version: int
) -> QualityReportOut:
    results = QualityResultsOut.model_validate(report.results_json)
    summary = summary_out(report, version, rules, algorithm_version)
    return QualityReportOut(
        **summary.model_dump(),
        row_count=results.row_count,
        column_count=results.column_count,
        duplicates=results.duplicates,
        columns=results.columns,
        findings=results.findings,
    )
