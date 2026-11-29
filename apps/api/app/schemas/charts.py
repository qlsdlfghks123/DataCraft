"""Chart API contracts."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import Field

from app.db.models import Chart
from app.domain.charts import ChartConfig, ChartType
from app.schemas.common import UUID_PATTERN, ApiModel
from app.schemas.datasets import ColumnType
from app.services.charts import BinsData, ChartData, ChartSource, PointsData, SeriesData

ChartName = Annotated[str, Field(min_length=1, max_length=200)]
VersionId = Annotated[str, Field(pattern=UUID_PATTERN, min_length=36, max_length=36)]


class ChartPreviewRequest(ApiModel):
    """A configuration to draw without saving it."""

    dataset_version_id: VersionId
    config: ChartConfig


class ChartCreate(ApiModel):
    name: ChartName
    dataset_version_id: VersionId
    config: ChartConfig


class ChartUpdate(ApiModel):
    """Fields left out are not changed."""

    name: ChartName | None = None
    dataset_version_id: VersionId | None = None
    config: ChartConfig | None = None


class ChartColumnOut(ApiModel):
    name: str
    type: ColumnType


class ChartSourceOut(ApiModel):
    """The dataset version a chart reads. A chart stays on the version it was saved with."""

    dataset_id: str
    dataset_name: str
    version_id: str
    version_number: int
    row_count: int
    #: The newest published version of the dataset, which may be a later one.
    latest_version_id: str
    latest_version_number: int
    #: Columns of the version read, for choosing shared dashboard filters (T43).
    columns: list[ChartColumnOut]


class ChartOut(ApiModel):
    id: str
    name: str
    chart_type: ChartType
    config: ChartConfig
    source: ChartSourceOut
    created_at: datetime
    updated_at: datetime


class ChartListOut(ApiModel):
    items: list[ChartOut]
    total: int
    offset: int
    limit: int


class SeriesDataOut(ApiModel):
    """One value per group, in display order (bar and line charts)."""

    kind: Literal["series"]
    #: Group labels: JSON scalars, null for the group of empty values.
    categories: list[Any]
    #: One number per category to draw; null when the value is empty or not finite.
    values: list[float | None]
    #: The exact value of each category as decimal text when it is an integer
    #: or a decimal (``"9007199254740993"``); null for floating point and empty
    #: values, whose ``values`` entry is already exact.
    exact_values: list[str | None]
    #: True when a drawn value differs from its exact value (ADR-017).
    approximate: bool
    total_groups: int
    #: True when the data has more groups than were returned.
    truncated: bool
    #: Rows left out because their x value is empty (line charts).
    excluded_rows: int
    row_count: int


class PointsDataOut(ApiModel):
    """``[x, y]`` pairs (scatter plots)."""

    kind: Literal["points"]
    #: Positions to draw, as floating point.
    points: list[tuple[float, float]]
    #: The exact stored values of the same pairs as decimal text for integer
    #: and decimal columns; null for floating point values.
    exact_points: list[tuple[str | None, str | None]]
    #: True when a drawn position differs from its exact value (ADR-017).
    approximate: bool
    #: Rows that have a finite number in both columns.
    valid_rows: int
    #: True when ``points`` is an evenly spaced sample of the valid rows.
    sampled: bool
    row_count: int


class BinOut(ApiModel):
    start: float
    end: float
    count: int


class BinsDataOut(ApiModel):
    """Row counts per value range (histograms). The last range includes its end."""

    kind: Literal["bins"]
    bins: list[BinOut]
    #: Rows that have a finite number in the column.
    valid_rows: int
    row_count: int
    #: True when the range ends were computed from values that floating point
    #: does not hold exactly (ADR-017).
    approximate: bool


ChartDataOut = Annotated[
    SeriesDataOut | PointsDataOut | BinsDataOut,
    Field(discriminator="kind"),
]


def source_out(source: ChartSource) -> ChartSourceOut:
    return ChartSourceOut(
        dataset_id=source.dataset.id,
        dataset_name=source.dataset.name,
        version_id=source.version.id,
        version_number=source.version.version_number,
        row_count=source.version.row_count,
        latest_version_id=source.latest_version.id,
        latest_version_number=source.latest_version.version_number,
        columns=[
            ChartColumnOut(name=column["name"], type=column["type"])
            for column in (source.version.schema_json or {}).get("columns", [])
        ],
    )


def chart_out(chart: Chart, config: ChartConfig, source: ChartSource) -> ChartOut:
    return ChartOut(
        id=chart.id,
        name=chart.name,
        chart_type=config.chart_type,
        config=config,
        source=source_out(source),
        created_at=chart.created_at,
        updated_at=chart.updated_at,
    )


def data_out(data: ChartData) -> SeriesDataOut | PointsDataOut | BinsDataOut:
    if isinstance(data, SeriesData):
        return SeriesDataOut(
            kind="series",
            categories=data.categories,
            values=data.values,
            exact_values=data.exact_values,
            approximate=data.approximate,
            total_groups=data.total_groups,
            truncated=data.truncated,
            excluded_rows=data.excluded_rows,
            row_count=data.row_count,
        )
    if isinstance(data, PointsData):
        return PointsDataOut(
            kind="points",
            points=data.points,
            exact_points=data.exact_points,
            approximate=data.approximate,
            valid_rows=data.valid_rows,
            sampled=data.sampled,
            row_count=data.row_count,
        )
    assert isinstance(data, BinsData)  # noqa: S101 - the union has three members
    return BinsDataOut(
        kind="bins",
        bins=[BinOut(start=start, end=end, count=count) for start, end, count in data.bins],
        valid_rows=data.valid_rows,
        row_count=data.row_count,
        approximate=data.approximate,
    )
