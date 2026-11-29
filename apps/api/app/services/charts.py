"""Charts: saved configurations and the bounded data behind them.

A chart is a name, one published dataset version and a typed configuration
(``app.domain.charts``). Its data is computed by the analytics store from that
configuration alone: grouped and aggregated for bar and line charts, thinned
to evenly spaced rows for a scatter plot, counted into equal-width bins for a
histogram. The number of values returned is always capped, and the response
says when something was cut off or left out.
"""

from __future__ import annotations

import math
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

import duckdb
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.db.analytics_store import AnalyticsStore, QueryInterrupted
from app.db.models import AuditEvent, Chart, Dataset, DatasetVersion, VersionStatus
from app.db.types import new_id, utcnow
from app.domain.charts import (
    CONFIG_SCHEMA_VERSION,
    BarConfig,
    ChartConfig,
    HistogramConfig,
    LineConfig,
    ScatterConfig,
    check_config,
)
from app.domain.dashboard_filters import ColumnCondition
from app.schemas.common import ErrorDetail
from app.services.datasets import to_json_cell

logger = get_logger("charts")

_CONFIG_ADAPTER: TypeAdapter[ChartConfig] = TypeAdapter(ChartConfig)


# --- data shapes ------------------------------------------------------------


@dataclass(frozen=True)
class SeriesData:
    """One value per group (bar, line)."""

    categories: list[Any]
    #: Values to draw (floating point).
    values: list[float | None]
    #: Exact decimal text of integer and decimal values; None for floats.
    exact_values: list[str | None]
    #: A drawn value differs from its exact value.
    approximate: bool
    #: Groups the data has; more than ``len(categories)`` when cut off.
    total_groups: int
    truncated: bool
    #: Rows left out because their x value is empty (line charts only).
    excluded_rows: int
    row_count: int


@dataclass(frozen=True)
class PointsData:
    """Pairs of numbers (scatter)."""

    points: list[tuple[float, float]]
    #: Exact decimal text of the same pairs; None for floats.
    exact_points: list[tuple[str | None, str | None]]
    #: A drawn position differs from its exact value.
    approximate: bool
    #: Rows with a finite number in both columns.
    valid_rows: int
    #: True when ``points`` is an evenly spaced sample of the valid rows.
    sampled: bool
    row_count: int


@dataclass(frozen=True)
class BinsData:
    """Counts per value range (histogram)."""

    bins: list[tuple[float, float, int]]
    #: Rows with a finite number in the column.
    valid_rows: int
    row_count: int
    #: The range ends come from values a float does not hold exactly.
    approximate: bool


ChartData = SeriesData | PointsData | BinsData


@dataclass(frozen=True)
class ChartSource:
    """Where a chart's data comes from, for display."""

    dataset: Dataset
    version: DatasetVersion
    #: The newest published version of the same dataset.
    latest_version: DatasetVersion


# --- errors -----------------------------------------------------------------


def _not_found() -> AppError:
    return AppError(ErrorCode.NOT_FOUND, "차트를 찾을 수 없습니다.", status_code=404)


def _invalid(field: str, message: str) -> AppError:
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        "입력값이 올바르지 않습니다.",
        status_code=422,
        details=[ErrorDetail(field=field, message=message)],
    )


def _clean_name(raw: str) -> str:
    name = unicodedata.normalize("NFC", raw).strip()
    if (
        not name
        or len(name) > 200
        or any(unicodedata.category(ch) in {"Cc", "Cf", "Cs", "Co", "Cn"} for ch in name)
    ):
        raise _invalid("name", "차트 이름은 1자 이상 200자 이하여야 합니다.")
    return name


# --- sources ----------------------------------------------------------------


def usable_version(session: Session, version_id: str) -> DatasetVersion:
    """A published version of a dataset that is not archived, or a 422."""
    version = session.get(DatasetVersion, version_id)
    if (
        version is None
        or version.status != VersionStatus.READY.value
        or version.dataset.archived_at is not None
    ):
        raise _invalid("dataset_version_id", "데이터셋 버전을 찾을 수 없습니다.")
    return version


def column_types(version: DatasetVersion) -> dict[str, str]:
    return {
        column["name"]: column["type"] for column in (version.schema_json or {}).get("columns", [])
    }


def ensure_fits(config: ChartConfig, version: DatasetVersion) -> None:
    """Refuse a configuration that names missing columns or columns of the wrong type."""
    problems = check_config(config, column_types(version))
    if problems:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "차트 설정이 데이터셋과 맞지 않습니다.",
            status_code=422,
            details=[ErrorDetail(field=p.field, message=p.message) for p in problems],
        )


def chart_source(session: Session, chart: Chart) -> ChartSource:
    version = session.get(DatasetVersion, chart.dataset_version_id)
    if version is None:  # pragma: no cover - a foreign key guarantees the row
        raise _not_found()
    latest = session.execute(
        select(DatasetVersion)
        .where(
            DatasetVersion.dataset_id == version.dataset_id,
            DatasetVersion.status == VersionStatus.READY.value,
        )
        .order_by(DatasetVersion.version_number.desc())
        .limit(1)
    ).scalar_one()
    return ChartSource(dataset=version.dataset, version=version, latest_version=latest)


# --- saved charts -----------------------------------------------------------


def _document(config: ChartConfig) -> dict[str, Any]:
    return {"schema_version": CONFIG_SCHEMA_VERSION, "config": config.model_dump(mode="json")}


def load_config(chart: Chart) -> ChartConfig:
    """The stored configuration, validated again on the way out."""
    document = chart.config_json if isinstance(chart.config_json, dict) else {}
    try:
        if document.get("schema_version") != CONFIG_SCHEMA_VERSION:
            raise ValueError("unknown chart schema version")
        return _CONFIG_ADAPTER.validate_python(document.get("config"))
    except (ValidationError, ValueError) as exc:
        logger.error("stored chart configuration is unreadable", extra={"chart_id": chart.id})
        raise AppError(
            ErrorCode.INTERNAL_ERROR,
            "저장된 차트 설정을 읽을 수 없습니다.",
            status_code=500,
        ) from exc


def get_chart(session: Session, chart_id: str) -> Chart:
    chart = session.get(Chart, chart_id)
    if chart is None:
        raise _not_found()
    return chart


def list_charts(session: Session, *, offset: int, limit: int) -> tuple[list[Chart], int]:
    """Saved charts, most recently changed first."""
    total = session.execute(select(func.count()).select_from(Chart)).scalar_one()
    charts = list(
        session.execute(
            select(Chart).order_by(Chart.updated_at.desc(), Chart.id).offset(offset).limit(limit)
        ).scalars()
    )
    return charts, total


def create_chart(
    session: Session, *, name: str, dataset_version_id: str, config: ChartConfig
) -> Chart:
    version = usable_version(session, dataset_version_id)
    ensure_fits(config, version)
    chart = Chart(
        id=new_id(),
        name=_clean_name(name),
        dataset_version_id=version.id,
        chart_type=config.chart_type,
        config_json=_document(config),
    )
    session.add(chart)
    session.add(AuditEvent(event_type="chart.created", target_id=chart.id))
    session.commit()
    return chart


def update_chart(
    session: Session,
    chart: Chart,
    *,
    name: str | None,
    dataset_version_id: str | None,
    config: ChartConfig | None,
) -> Chart:
    """Change the name, the source version and/or the configuration.

    The result must fit: a new source is checked against the configuration
    the chart will have, also when only one of the two changes.
    """
    if name is not None:
        chart.name = _clean_name(name)
    if dataset_version_id is not None or config is not None:
        version = usable_version(session, dataset_version_id or chart.dataset_version_id)
        resulting = config if config is not None else load_config(chart)
        ensure_fits(resulting, version)
        chart.dataset_version_id = version.id
        chart.chart_type = resulting.chart_type
        chart.config_json = _document(resulting)
    chart.updated_at = utcnow()
    session.add(AuditEvent(event_type="chart.updated", target_id=chart.id))
    session.commit()
    return chart


@dataclass(frozen=True)
class SkippedChart:
    """A chart left on its version: the latest version does not fit its settings."""

    chart: Chart
    message: str
    details: tuple[ErrorDetail, ...]


@dataclass(frozen=True)
class LatestVersionsOutcome:
    updated: tuple[Chart, ...]
    skipped: tuple[SkippedChart, ...]


def use_latest_versions(session: Session, charts: list[Chart]) -> LatestVersionsOutcome:
    """Move every chart that reads an older version to the latest version of its dataset (T40).

    A chart moves only when its saved settings fit the latest version's
    columns (the same check as saving it); the others stay where they are and
    are reported with the reason. Charts already on the latest version are
    left alone. Everything is written in one transaction.
    """
    updated: list[Chart] = []
    skipped: list[SkippedChart] = []
    seen: set[str] = set()
    for chart in charts:
        if chart.id in seen:
            continue
        seen.add(chart.id)
        source = chart_source(session, chart)
        if source.latest_version.id == source.version.id:
            continue
        if source.dataset.archived_at is not None:
            skipped.append(SkippedChart(chart, "데이터셋이 보관되어 있습니다.", ()))
            continue
        problems = check_config(load_config(chart), column_types(source.latest_version))
        if problems:
            skipped.append(
                SkippedChart(
                    chart,
                    "최신 버전의 열이 차트 설정과 맞지 않습니다.",
                    tuple(ErrorDetail(field=p.field, message=p.message) for p in problems),
                )
            )
            continue
        chart.dataset_version_id = source.latest_version.id
        chart.updated_at = utcnow()
        session.add(
            AuditEvent(
                event_type="chart.updated",
                target_id=chart.id,
                metadata_json={"reason": "latest_version"},
            )
        )
        updated.append(chart)
    session.commit()
    return LatestVersionsOutcome(tuple(updated), tuple(skipped))


def delete_chart(session: Session, chart: Chart) -> None:
    """Remove a saved chart. The dataset it shows is not touched.

    Refused while a dashboard shows the chart: the user removes it from those
    dashboards first, so a dashboard never loses a widget behind their back.
    """
    # Imported here: the dashboard service is built on top of this module's models.
    from app.services.dashboards import dashboards_showing

    showing = dashboards_showing(session, chart.id)
    if showing:
        raise AppError(
            ErrorCode.CONFLICT,
            "이 차트를 쓰는 대시보드가 있어 삭제할 수 없습니다. 대시보드에서 먼저 빼 주세요.",
            status_code=409,
            details=[
                ErrorDetail(field="dashboard", message=f"대시보드 ‘{dashboard.name}’")
                for dashboard in showing
            ],
        )
    chart_id = chart.id
    session.delete(chart)
    session.add(AuditEvent(event_type="chart.deleted", target_id=chart_id))
    session.commit()


# --- data -------------------------------------------------------------------


def _number(value: Any) -> float | None:
    """A plottable number, or None for an empty or non-finite value."""
    if value is None or isinstance(value, bool):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def exact_text(value: Any) -> str | None:
    """Decimal text of an integer or decimal value; None for floats and empty values.

    Floats need no exact text: what is drawn is the stored value itself.
    """
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, int):
        return str(value)
    if isinstance(value, Decimal) and value.is_finite():
        return format(value, "f")
    return None


def loses_precision(value: Any) -> bool:
    """True when drawing ``value`` as a float shows a different number."""
    if isinstance(value, bool) or value is None:
        return False
    if isinstance(value, int):
        return int(float(value)) != value
    if isinstance(value, Decimal) and value.is_finite():
        number = float(value)
        # The shortest text of the float is what a viewer reads.
        return not math.isfinite(number) or Decimal(repr(number)) != value
    return False


def _series(
    store: AnalyticsStore,
    version: DatasetVersion,
    config: BarConfig | LineConfig,
    timeout_seconds: float,
    where: Sequence[ColumnCondition],
    row_count: int,
) -> SeriesData:
    is_line = isinstance(config, LineConfig)
    grouped = store.aggregate_groups(
        version.physical_table,
        group_column=config.x,
        time_bucket=None if config.time_bucket == "none" else config.time_bucket,
        function=config.y.function,
        value_column=config.y.column,
        order="x_asc" if isinstance(config, LineConfig) else config.sort,
        limit=config.limit,
        # A line has no place for a point without an x value.
        skip_empty_groups=is_line,
        timeout_seconds=timeout_seconds,
        where=where,
    )
    raw = [value for _key, value in grouped.rows]
    return SeriesData(
        categories=[to_json_cell(key) for key, _value in grouped.rows],
        values=[_number(value) for value in raw],
        exact_values=[exact_text(value) for value in raw],
        approximate=any(loses_precision(value) for value in raw),
        total_groups=grouped.total_groups,
        truncated=grouped.total_groups > len(grouped.rows),
        excluded_rows=grouped.skipped_rows,
        row_count=row_count,
    )


def _points(
    store: AnalyticsStore,
    version: DatasetVersion,
    config: ScatterConfig,
    timeout_seconds: float,
    where: Sequence[ColumnCondition],
    row_count: int,
) -> PointsData:
    sample = store.sample_points(
        version.physical_table,
        x_column=config.x,
        y_column=config.y,
        max_points=config.max_points,
        timeout_seconds=timeout_seconds,
        where=where,
    )
    return PointsData(
        points=sample.points,
        exact_points=[(exact_text(x), exact_text(y)) for x, y in sample.exact],
        approximate=any(loses_precision(x) or loses_precision(y) for x, y in sample.exact),
        valid_rows=sample.valid_rows,
        sampled=sample.valid_rows > len(sample.points),
        row_count=row_count,
    )


def _bins(
    store: AnalyticsStore,
    version: DatasetVersion,
    config: HistogramConfig,
    timeout_seconds: float,
    where: Sequence[ColumnCondition],
    row_count: int,
) -> BinsData:
    histogram = store.histogram(
        version.physical_table,
        column=config.column,
        bins=config.bins,
        timeout_seconds=timeout_seconds,
        where=where,
    )
    return BinsData(
        bins=histogram.bins,
        valid_rows=histogram.valid_rows,
        row_count=row_count,
        approximate=any(loses_precision(value) for value in histogram.exact_range),
    )


def compute_chart(
    store: AnalyticsStore,
    settings: Settings,
    version: DatasetVersion,
    config: ChartConfig,
    where: Sequence[ColumnCondition] = (),
) -> ChartData:
    """The data ``config`` draws from ``version``, within the query limits.

    ``where`` keeps only the rows that meet every condition (shared dashboard
    filters, T43); ``row_count`` then counts those rows.
    """
    ensure_fits(config, version)
    timeout = settings.sql_timeout_seconds
    try:
        row_count = (
            store.count_matching(version.physical_table, where=where, timeout_seconds=timeout)
            if where
            else version.row_count
        )
        if isinstance(config, BarConfig | LineConfig):
            return _series(store, version, config, timeout, where, row_count)
        if isinstance(config, ScatterConfig):
            return _points(store, version, config, timeout, where, row_count)
        return _bins(store, version, config, timeout, where, row_count)
    except QueryInterrupted as interrupted:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            f"차트 데이터를 {timeout:g}초 안에 계산하지 못해 중단했습니다.",
            status_code=408,
        ) from interrupted
    except duckdb.OutOfMemoryException as error:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            "차트 데이터를 계산하는 중 메모리 한도를 넘었습니다.",
            status_code=413,
        ) from error
    except duckdb.OutOfRangeException as error:
        # Only an exact decimal sum can leave its 38 digits.
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "합계가 정밀 소수로 표현할 수 있는 범위(38자리)를 넘었습니다. "
            "다른 집계를 선택해 주세요.",
            status_code=422,
        ) from error
