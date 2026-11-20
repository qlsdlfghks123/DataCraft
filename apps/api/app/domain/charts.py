"""Chart configurations: a closed set of typed settings, never a query.

A chart says *which columns* and *which aggregation*; the server turns that
into SQL it builds itself (``AnalyticsStore``). There is no expression, no
free-form filter and no user SQL anywhere in a chart.

Every chart has exactly one series and one value axis.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Annotated, Literal

from pydantic import Field

from app.schemas.common import ApiModel

ColumnName = Annotated[str, Field(min_length=1, max_length=128)]
ChartType = Literal["bar", "line", "scatter", "histogram"]
AggregateFunction = Literal["count", "sum", "mean", "min", "max"]
#: Groups a date or date-time column by calendar period.
TimeBucket = Literal["none", "year", "month", "day"]
BarSort = Literal["value_desc", "value_asc", "x_asc", "x_desc"]

CHART_TYPES: tuple[ChartType, ...] = ("bar", "line", "scatter", "histogram")
CONFIG_SCHEMA_VERSION = 1

MAX_BAR_CATEGORIES = 200
MAX_LINE_POINTS = 2000
MAX_SCATTER_POINTS = 5000
MAX_HISTOGRAM_BINS = 100

NUMERIC_TYPES = frozenset({"integer", "float", "decimal"})
TEMPORAL_TYPES = frozenset({"date", "datetime"})
#: Column types with a natural order, which a line needs on its x axis.
ORDERED_TYPES = NUMERIC_TYPES | TEMPORAL_TYPES | {"time"}


class Aggregate(ApiModel):
    """The value of each group. ``count`` without a column counts rows."""

    function: AggregateFunction
    column: ColumnName | None = None


class BarConfig(ApiModel):
    chart_type: Literal["bar"]
    x: ColumnName
    y: Aggregate
    time_bucket: TimeBucket = "none"
    sort: BarSort = "value_desc"
    #: Groups shown at most; the rest are cut off after sorting and reported.
    limit: int = Field(default=20, ge=1, le=MAX_BAR_CATEGORIES)


class LineConfig(ApiModel):
    chart_type: Literal["line"]
    x: ColumnName
    y: Aggregate
    time_bucket: TimeBucket = "none"
    #: Points shown at most, counted from the smallest x.
    limit: int = Field(default=500, ge=2, le=MAX_LINE_POINTS)


class ScatterConfig(ApiModel):
    chart_type: Literal["scatter"]
    x: ColumnName
    y: ColumnName
    #: A larger dataset is thinned to evenly spaced rows.
    max_points: int = Field(default=1000, ge=10, le=MAX_SCATTER_POINTS)


class HistogramConfig(ApiModel):
    chart_type: Literal["histogram"]
    column: ColumnName
    #: Equal-width bins between the smallest and the largest value.
    bins: int = Field(default=20, ge=2, le=MAX_HISTOGRAM_BINS)


ChartConfig = Annotated[
    BarConfig | LineConfig | ScatterConfig | HistogramConfig,
    Field(discriminator="chart_type"),
]


@dataclass(frozen=True)
class ConfigProblem:
    """One reason a configuration does not fit a dataset. ``field`` is a JSON path."""

    field: str
    message: str


def _missing(field: str, column: str) -> ConfigProblem:
    return ConfigProblem(field, f"‘{column}’ 열이 데이터셋에 없습니다.")


def _check_numeric(
    field: str, column: str, columns: Mapping[str, str], problems: list[ConfigProblem]
) -> None:
    if column not in columns:
        problems.append(_missing(field, column))
    elif columns[column] not in NUMERIC_TYPES:
        problems.append(
            ConfigProblem(
                field, f"‘{column}’ 열은 숫자가 아닙니다. 정수나 실수 열을 선택해 주세요."
            )
        )


def _check_aggregate(
    aggregate: Aggregate, columns: Mapping[str, str], problems: list[ConfigProblem]
) -> None:
    if aggregate.function == "count":
        if aggregate.column is not None and aggregate.column not in columns:
            problems.append(_missing("config.y.column", aggregate.column))
        return
    if aggregate.column is None:
        problems.append(ConfigProblem("config.y.column", "집계할 숫자 열을 선택해 주세요."))
        return
    _check_numeric("config.y.column", aggregate.column, columns, problems)


def _check_grouping(
    config: BarConfig | LineConfig, columns: Mapping[str, str], problems: list[ConfigProblem]
) -> None:
    if config.x not in columns:
        problems.append(_missing("config.x", config.x))
        return
    kind = columns[config.x]
    if config.time_bucket != "none" and kind not in TEMPORAL_TYPES:
        problems.append(
            ConfigProblem(
                "config.time_bucket",
                "기간 단위는 날짜 또는 날짜·시간 열에만 쓸 수 있습니다.",
            )
        )
    if isinstance(config, LineConfig) and kind not in ORDERED_TYPES:
        problems.append(
            ConfigProblem(
                "config.x",
                f"‘{config.x}’ 열은 순서가 없어 선 차트의 가로축으로 쓸 수 없습니다. "
                "숫자나 날짜 열을 선택해 주세요.",
            )
        )


def check_config(config: ChartConfig, columns: Mapping[str, str]) -> list[ConfigProblem]:
    """Every way ``config`` does not fit a table with these ``{column: type}``."""
    problems: list[ConfigProblem] = []
    if isinstance(config, BarConfig | LineConfig):
        _check_grouping(config, columns, problems)
        _check_aggregate(config.y, columns, problems)
    elif isinstance(config, ScatterConfig):
        _check_numeric("config.x", config.x, columns, problems)
        _check_numeric("config.y", config.y, columns, problems)
    else:
        _check_numeric("config.column", config.column, columns, problems)
    return problems
