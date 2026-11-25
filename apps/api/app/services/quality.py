"""Data quality reports: measure a dataset version, judge it by fixed rules, keep the result.

A report covers every row of one published version (no sampling). The
analytics store measures in a few bounded statements per batch of columns;
``app.domain.quality`` turns the measurements into findings. A version never
changes, so a report is stored and the same version under the same rules is
never measured twice (ADR-013).

Limits: one report is computed at a time, all its statements share one time
budget (``DATACRAFT_QUALITY_TIMEOUT_SECONDS``), and the analytics memory limit
applies. A report that is stopped stores nothing.
"""

from __future__ import annotations

import math
import threading
import time
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

import duckdb
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.db.analytics_store import (
    AnalyticsStore,
    ColumnCounts,
    NumericMeasure,
    QueryInterrupted,
    RowFilter,
)
from app.db.models import AuditEvent, DatasetVersion, QualityReport, VersionStatus
from app.db.types import new_id
from app.domain.quality import (
    MAX_EXAMPLES,
    TEXT_TYPE_CLASSES,
    ColumnProfile,
    DuplicateSummary,
    FindingCode,
    MixedType,
    NumericSummary,
    OutlierResult,
    QualityRules,
    build_findings,
    dominant_text_type,
    outlier_fences,
    shorten_example,
    text_values_outside,
)
from app.services.datasets import to_json_cell

logger = get_logger("quality")

#: Version of the stored results document.
RESULTS_SCHEMA_VERSION = 1
#: Columns per statement for counts and for outlier counting (cheap, streaming aggregates).
COUNT_BATCH = 100
#: Text columns per statement for the typing patterns (regular expressions are costly).
TEXT_BATCH = 25
#: Most numeric columns per statement. Quartiles hold every value of a column
#: in memory, so fewer fit when the table is long (see ``numeric_batch_size``).
NUMERIC_BATCH = 20
#: Memory one numeric statement may plan for its quartiles.
QUANTILE_BUDGET_BYTES = 128 * 1024 * 1024
#: Bytes per value assumed for the quartile state (a double plus overhead).
QUANTILE_BYTES_PER_VALUE = 16


def batches[T](items: Sequence[T], size: int) -> list[list[T]]:
    return [list(items[start : start + size]) for start in range(0, len(items), size)]


def numeric_batch_size(row_count: int) -> int:
    """How many numeric columns one statement may summarize for this many rows."""
    per_column = QUANTILE_BYTES_PER_VALUE * max(row_count, 1)
    return max(1, min(NUMERIC_BATCH, QUANTILE_BUDGET_BYTES // per_column))


class QualityGate:
    """One report is computed at a time; a second request is refused, not queued."""

    def __init__(self) -> None:
        self._lock = threading.Lock()

    @contextmanager
    def slot(self) -> Iterator[None]:
        if not self._lock.acquire(blocking=False):
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                "다른 품질 진단이 진행 중입니다. 끝난 뒤 다시 시도해 주세요.",
                status_code=429,
            )
        try:
            yield
        finally:
            self._lock.release()


class Deadline:
    """One time budget shared by every statement of a report."""

    def __init__(self, seconds: float) -> None:
        self._end = time.monotonic() + seconds

    def remaining(self) -> float:
        left = self._end - time.monotonic()
        if left <= 0:
            raise QueryInterrupted(timed_out=True)
        return left


# --- lookups ----------------------------------------------------------------


def _version_not_found() -> AppError:
    return AppError(ErrorCode.NOT_FOUND, "데이터셋 버전을 찾을 수 없습니다.", status_code=404)


def usable_version(session: Session, version_id: str) -> DatasetVersion:
    """A published version of a dataset that is not archived, or a 404."""
    version = session.get(DatasetVersion, version_id)
    if (
        version is None
        or version.status != VersionStatus.READY.value
        or version.dataset.archived_at is not None
    ):
        raise _version_not_found()
    return version


def list_reports(session: Session, version: DatasetVersion) -> list[QualityReport]:
    """Stored reports of a version, newest first."""
    return list(
        session.execute(
            select(QualityReport)
            .where(QualityReport.dataset_version_id == version.id)
            .order_by(QualityReport.created_at.desc(), QualityReport.id)
        ).scalars()
    )


def get_report(session: Session, report_id: str) -> QualityReport:
    """A stored report whose version is still published and its dataset active."""
    report = session.get(QualityReport, report_id)
    if report is None:
        raise AppError(ErrorCode.NOT_FOUND, "품질 진단 결과를 찾을 수 없습니다.", status_code=404)
    try:
        usable_version(session, report.dataset_version_id)
    except AppError as error:
        raise AppError(
            ErrorCode.NOT_FOUND, "품질 진단 결과를 찾을 수 없습니다.", status_code=404
        ) from error
    return report


def _stored(session: Session, version: DatasetVersion, rules: QualityRules) -> QualityReport | None:
    return session.execute(
        select(QualityReport).where(
            QualityReport.dataset_version_id == version.id,
            QualityReport.rules_key == rules.key(),
        )
    ).scalar_one_or_none()


# --- measuring --------------------------------------------------------------


@dataclass(frozen=True)
class _Column:
    name: str
    type: str
    position: int


def _columns(version: DatasetVersion) -> list[_Column]:
    return [
        _Column(name=column["name"], type=column["type"], position=int(column["position"]))
        for column in (version.schema_json or {}).get("columns", [])
    ]


def _summary(measure: NumericMeasure) -> NumericSummary:
    return NumericSummary(
        count=measure.finite,
        minimum=measure.minimum,
        maximum=measure.maximum,
        mean=measure.mean,
        std=measure.std,
        q1=measure.q1,
        median=measure.median,
        q3=measure.q3,
    )


def measure_version(
    store: AnalyticsStore, version: DatasetVersion, rules: QualityRules, deadline: Deadline
) -> tuple[list[ColumnProfile], DuplicateSummary]:
    """Measure every column and the duplicate rows of a version."""
    table = version.physical_table
    columns = _columns(version)

    counts: dict[str, ColumnCounts] = {}
    for batch in batches(columns, COUNT_BATCH):
        counts.update(
            store.column_counts(
                table,
                [(column.name, column.type) for column in batch],
                timeout_seconds=deadline.remaining(),
            )
        )

    numeric_names = [
        column.name for column in columns if column.type in ("integer", "float", "decimal")
    ]
    measures: dict[str, NumericMeasure] = {}
    for names in batches(numeric_names, numeric_batch_size(version.row_count)):
        measures.update(store.numeric_summaries(table, names, timeout_seconds=deadline.remaining()))
    summaries = {name: _summary(measure) for name, measure in measures.items()}

    judged = {name: outlier_fences(summary, rules) for name, summary in summaries.items()}
    bounds = [
        (name, fences.lower, fences.upper)
        for name, (fences, _reason) in judged.items()
        if fences is not None
    ]
    outside: dict[str, tuple[int, int]] = {}
    for bound_batch in batches(bounds, COUNT_BATCH):
        outside.update(
            store.count_outside(table, bound_batch, timeout_seconds=deadline.remaining())
        )

    text_names = [column.name for column in columns if column.type == "string"]
    classes: dict[str, dict[str, int]] = {}
    for names in batches(text_names, TEXT_BATCH):
        classes.update(store.text_class_counts(table, names, timeout_seconds=deadline.remaining()))
    mixed: dict[str, MixedType] = {}
    for name in text_names:
        dominant = dominant_text_type(
            classes[name], counts[name].non_null, rules.mixed_type_min_ratio
        )
        if dominant is None:
            continue
        type_name, matching = dominant
        examples = store.text_values_outside(
            table,
            name,
            text_values_outside(type_name),
            limit=MAX_EXAMPLES,
            timeout_seconds=deadline.remaining(),
        )
        mixed[name] = MixedType(
            dominant_type=type_name,
            matching=matching,
            non_matching=counts[name].non_null - matching,
            examples=[(shorten_example(value), count) for value, count in examples],
        )

    duplicates = store.duplicate_rows(
        table, max_examples=MAX_EXAMPLES, timeout_seconds=deadline.remaining()
    )

    profiles: list[ColumnProfile] = []
    for column in columns:
        count = counts[column.name]
        measure = measures.get(column.name)
        summary = summaries.get(column.name)
        outliers: OutlierResult | None = None
        if summary is not None:
            fences, reason = judged[column.name]
            below, above = outside.get(column.name, (0, 0))
            outliers = OutlierResult(
                method=rules.outlier_method,
                fences=fences,
                below=below,
                above=above,
                skipped_reason=reason,
            )
        if column.type == "float" and measure is not None:
            minimum, maximum = measure.minimum, measure.maximum
        else:
            minimum, maximum = count.minimum, count.maximum
        profiles.append(
            ColumnProfile(
                name=column.name,
                type=column.type,
                position=column.position,
                row_count=version.row_count,
                non_null=count.non_null,
                nan=measure.nan if measure is not None else 0,
                infinite=measure.infinite if measure is not None else 0,
                blank=count.blank,
                constant=count.constant,
                minimum=to_json_cell(minimum),
                maximum=to_json_cell(maximum),
                numeric=summary,
                outliers=outliers,
                mixed=mixed.get(column.name),
            )
        )
    return profiles, DuplicateSummary(
        duplicate_rows=duplicates.duplicate_rows,
        duplicate_groups=duplicates.duplicate_groups,
        examples=[(first + 1, size) for first, size in duplicates.examples],
    )


# --- documents --------------------------------------------------------------


def _finite(value: float | None) -> float | None:
    if value is None:
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _column_document(profile: ColumnProfile) -> dict[str, Any]:
    numeric = profile.numeric
    outliers = profile.outliers
    mixed = profile.mixed
    return {
        "name": profile.name,
        "type": profile.type,
        "position": profile.position,
        "non_null_count": profile.non_null,
        "null_count": profile.null_count,
        "null_ratio": profile.null_count / profile.row_count if profile.row_count else 0.0,
        "nan_count": profile.nan,
        "infinite_count": profile.infinite,
        "blank_count": profile.blank,
        "constant": profile.constant and profile.non_null >= 2,
        "minimum": profile.minimum,
        "maximum": profile.maximum,
        "numeric": None
        if numeric is None
        else {
            "count": numeric.count,
            "mean": _finite(numeric.mean),
            "std": _finite(numeric.std),
            "q1": _finite(numeric.q1),
            "median": _finite(numeric.median),
            "q3": _finite(numeric.q3),
            "iqr": _finite(numeric.iqr),
        },
        "outliers": None
        if outliers is None
        else {
            "method": outliers.method,
            "evaluated": outliers.fences is not None,
            "skipped_reason": outliers.skipped_reason,
            "lower_bound": _finite(outliers.fences.lower) if outliers.fences else None,
            "upper_bound": _finite(outliers.fences.upper) if outliers.fences else None,
            "below": outliers.below,
            "above": outliers.above,
            "count": outliers.count,
        },
        "mixed_type": None
        if mixed is None
        else {
            "dominant_type": mixed.dominant_type,
            "matching": mixed.matching,
            "non_matching": mixed.non_matching,
            "examples": [{"value": value, "count": count} for value, count in mixed.examples],
        },
    }


def results_document(
    version: DatasetVersion,
    profiles: list[ColumnProfile],
    duplicates: DuplicateSummary,
    rules: QualityRules,
) -> dict[str, Any]:
    findings = build_findings(version.row_count, profiles, duplicates, rules)
    return {
        "schema_version": RESULTS_SCHEMA_VERSION,
        "row_count": version.row_count,
        "column_count": len(profiles),
        "duplicates": {
            "duplicate_rows": duplicates.duplicate_rows,
            "duplicate_groups": duplicates.duplicate_groups,
            "ratio": duplicates.duplicate_rows / version.row_count if version.row_count else 0.0,
            "examples": [
                {"first_row": first, "count": size} for first, size in duplicates.examples
            ],
        },
        "columns": [_column_document(profile) for profile in profiles],
        "findings": [
            {
                "code": finding.code,
                "level": finding.level,
                "column": finding.column,
                "message": finding.message,
                "count": finding.count,
            }
            for finding in findings
        ],
        "warning_count": sum(1 for finding in findings if finding.level == "warning"),
        "info_count": sum(1 for finding in findings if finding.level == "info"),
    }


# --- reports ----------------------------------------------------------------


def create_report(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    gate: QualityGate,
    version: DatasetVersion,
    rules: QualityRules,
) -> QualityReport:
    """The report of ``version`` under ``rules``: the stored one, or a new one."""
    existing = _stored(session, version, rules)
    if existing is not None:
        return existing

    timeout = settings.quality_timeout_seconds
    with gate.slot():
        started = time.monotonic()
        try:
            profiles, duplicates = measure_version(store, version, rules, Deadline(timeout))
        except QueryInterrupted as interrupted:
            logger.info(
                "quality report stopped at the time limit",
                extra={"version_id": version.id, "rows": version.row_count},
            )
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                f"품질 진단을 {timeout:g}초 안에 끝내지 못해 중단했습니다. "
                "결과는 저장하지 않았습니다.",
                status_code=408,
            ) from interrupted
        except duckdb.OutOfMemoryException as error:
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                "품질 진단 중 메모리 한도를 넘어 중단했습니다. 결과는 저장하지 않았습니다.",
                status_code=413,
            ) from error
        duration_ms = int((time.monotonic() - started) * 1000)

    report = QualityReport(
        id=new_id(),
        dataset_version_id=version.id,
        rules_key=rules.key(),
        rules_json=rules.document(),
        results_json=results_document(version, profiles, duplicates, rules),
        duration_ms=duration_ms,
    )
    session.add(report)
    session.add(
        AuditEvent(
            event_type="quality_report.created",
            target_id=report.id,
            metadata_json={"dataset_version_id": version.id, "duration_ms": duration_ms},
        )
    )
    try:
        session.commit()
    except IntegrityError:
        # The same report was stored meanwhile; it is identical by construction.
        session.rollback()
        existing = _stored(session, version, rules)
        if existing is None:  # pragma: no cover - only a unique violation lands here
            raise
        return existing
    logger.info(
        "quality report computed",
        extra={
            "version_id": version.id,
            "columns": len(profiles),
            "rows": version.row_count,
            "duration_ms": duration_ms,
        },
    )
    return report


def stored_rules(report: QualityReport) -> tuple[QualityRules, int]:
    """The rules a stored report used, and the algorithm version it was computed with."""
    document = dict(report.rules_json or {})
    algorithm_version = int(document.pop("algorithm_version", 0))
    return QualityRules.model_validate(document), algorithm_version


# --- rows a finding is about (T31) --------------------------------------------


@dataclass(frozen=True)
class FindingRows:
    """Rows of the report's version that one finding counted, in original order."""

    report: QualityReport
    code: FindingCode
    column: str | None
    #: Every matching row, also the ones not returned.
    total: int
    limit: int
    #: ``(name, logical type)`` of every column, in order.
    columns: list[tuple[str, str]]
    #: 1-based row numbers of the returned rows.
    row_numbers: list[int]
    rows: list[list[Any]]


def _not_listable(message: str) -> AppError:
    return AppError(ErrorCode.VALIDATION_ERROR, message, status_code=422)


def _row_filter(code: FindingCode, column: str | None, profile: dict[str, Any] | None) -> RowFilter:
    """How the rows of a finding are picked: the same rule its count used."""
    if code == "DUPLICATE_ROWS":
        return RowFilter("duplicate")
    if column is None or profile is None:  # pragma: no cover - a column finding names its column
        raise _not_listable("열을 알 수 없는 항목입니다.")
    if code in ("MISSING_VALUES", "ALL_MISSING"):
        return RowFilter("null", column)
    if code == "BLANK_TEXT":
        return RowFilter("blank", column)
    if code == "NON_FINITE":
        return RowFilter("non_finite", column)
    if code == "OUTLIERS":
        outliers = profile.get("outliers") or {}
        low, high = outliers.get("lower_bound"), outliers.get("upper_bound")
        if low is None or high is None:
            raise _not_listable("이상치 범위가 없는 항목입니다.")
        return RowFilter("outside", column, low=float(low), high=float(high))
    if code == "MIXED_TYPES":
        mixed = profile.get("mixed_type") or {}
        dominant = mixed.get("dominant_type")
        if dominant not in TEXT_TYPE_CLASSES:
            raise _not_listable("기준 형식이 없는 항목입니다.")
        return RowFilter("text_outside", column, classes=TEXT_TYPE_CLASSES[dominant])
    raise _not_listable("값이 모두 같은 열은 고를 행이 없습니다. 열별 통계를 확인해 주세요.")


def finding_rows(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    report_id: str,
    code: FindingCode,
    column: str | None,
    limit: int,
) -> FindingRows:
    """The rows behind one finding of a stored report (at most ``limit`` of them).

    Only a finding the report has can be asked for, and its rows are picked
    with the rule and thresholds the report counted with, so ``total`` is the
    finding's count. Computed within the SQL Studio time limit.
    """
    report = get_report(session, report_id)
    version = usable_version(session, report.dataset_version_id)
    results = report.results_json or {}
    if not any(
        item.get("code") == code and item.get("column") == column
        for item in results.get("findings", [])
    ):
        raise AppError(ErrorCode.NOT_FOUND, "이 진단 결과에 없는 항목입니다.", status_code=404)
    profile = next(
        (item for item in results.get("columns", []) if item.get("name") == column), None
    )
    row_filter = _row_filter(code, column, profile)
    columns = [
        (item["name"], item["type"]) for item in (version.schema_json or {}).get("columns", [])
    ]
    timeout = settings.sql_timeout_seconds
    try:
        matching = store.finding_rows(
            version.physical_table,
            row_filter,
            [name for name, _type in columns],
            limit=limit,
            timeout_seconds=timeout,
        )
    except QueryInterrupted as interrupted:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            f"해당 행을 {timeout:g}초 안에 찾지 못해 중단했습니다.",
            status_code=408,
        ) from interrupted
    return FindingRows(
        report=report,
        code=code,
        column=column,
        total=matching.total,
        limit=limit,
        columns=columns,
        row_numbers=[index + 1 for index, _values in matching.rows],
        rows=[[to_json_cell(value) for value in values] for _index, values in matching.rows],
    )
