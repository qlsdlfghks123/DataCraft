"""Dashboard API contracts."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from pydantic import Field

from app.db.models import Dashboard, DashboardWidget
from app.domain.dashboard_filters import (
    DashboardFilter,
    FilterList,
    FilterSelection,
    FilterState,
    FilterStatus,
)
from app.schemas.charts import ChartDataOut, ChartOut
from app.schemas.common import UUID_PATTERN, ApiModel, ErrorDetail
from app.services.dashboards import (
    GRID_COLUMNS,
    MAX_HEIGHT,
    MAX_ROW,
    MAX_WIDGETS,
    MIN_HEIGHT,
    MIN_WIDTH,
    WidgetDisplay,
    WidgetSpec,
    filters_of,
)

DashboardName = Annotated[str, Field(min_length=1, max_length=200)]
ChartId = Annotated[str, Field(pattern=UUID_PATTERN, min_length=36, max_length=36)]


class WidgetIn(ApiModel):
    """One chart on the grid. ``x`` and ``w`` count columns, ``y`` and ``h`` rows."""

    chart_id: ChartId
    x: int = Field(ge=0, le=GRID_COLUMNS - MIN_WIDTH)
    y: int = Field(ge=0, le=MAX_ROW)
    w: int = Field(ge=MIN_WIDTH, le=GRID_COLUMNS)
    h: int = Field(ge=MIN_HEIGHT, le=MAX_HEIGHT)
    #: ``chart`` draws the chart; ``table`` shows its numbers as a table.
    display: WidgetDisplay = "chart"


WidgetList = Annotated[list[WidgetIn], Field(max_length=MAX_WIDGETS)]


class DashboardCreate(ApiModel):
    name: DashboardName
    widgets: WidgetList = Field(default_factory=list)
    filters: FilterList = Field(default_factory=list)


class DashboardUpdate(ApiModel):
    """Fields left out are not changed. ``widgets`` and ``filters`` replace the whole list."""

    name: DashboardName | None = None
    widgets: WidgetList | None = None
    filters: FilterList | None = None


class WidgetOut(ApiModel):
    id: str
    chart: ChartOut
    x: int
    y: int
    w: int
    h: int
    display: WidgetDisplay


class DashboardOut(ApiModel):
    """A dashboard with its widgets in reading order."""

    id: str
    name: str
    #: Columns of the grid the widget positions refer to.
    grid_columns: int
    widgets: list[WidgetOut]
    #: Shared filters, applied to every chart whose data has the column (T43).
    filters: list[DashboardFilter]
    created_at: datetime
    updated_at: datetime


class SkippedChartOut(ApiModel):
    """A chart that stayed on its version, with the reason."""

    chart_id: str
    chart_name: str
    message: str
    details: list[ErrorDetail]


class LatestVersionsOut(ApiModel):
    """Charts moved to the latest version of their dataset, and those that could not be."""

    updated_chart_ids: list[str]
    skipped: list[SkippedChartOut]
    dashboard: DashboardOut


class DashboardSummaryOut(ApiModel):
    id: str
    name: str
    widget_count: int
    created_at: datetime
    updated_at: datetime


class DashboardListOut(ApiModel):
    items: list[DashboardSummaryOut]
    total: int
    offset: int
    limit: int


class WidgetDataRequest(ApiModel):
    """What the viewer chose for the dashboard's filters; nothing chosen draws everything."""

    selections: Annotated[list[FilterSelection], Field(max_length=20)] = Field(default_factory=list)


class FilterStatusOut(ApiModel):
    filter_id: str
    #: ``applied``, ``not_set`` (nothing chosen), or why it was not applied:
    #: ``no_column``, ``wrong_type``, ``invalid``.
    state: FilterState
    message: str | None


class WidgetDataOut(ApiModel):
    """A chart's data on a dashboard, narrowed by the filters that fit it."""

    data: ChartDataOut
    filters: list[FilterStatusOut]


class FilterValuesOut(ApiModel):
    """Distinct values of a filter's column across the dashboard's charts, smallest first."""

    filter_id: str
    values: list[Any]
    #: True when there were more values than returned.
    truncated: bool


def filter_status_out(status: FilterStatus) -> FilterStatusOut:
    return FilterStatusOut(filter_id=status.filter_id, state=status.state, message=status.message)


def widget_specs(widgets: list[WidgetIn]) -> list[WidgetSpec]:
    return [
        WidgetSpec(
            chart_id=item.chart_id, x=item.x, y=item.y, w=item.w, h=item.h, display=item.display
        )
        for item in widgets
    ]


def widget_out(widget: DashboardWidget, chart: ChartOut) -> WidgetOut:
    return WidgetOut(
        id=widget.id,
        chart=chart,
        x=widget.x,
        y=widget.y,
        w=widget.w,
        h=widget.h,
        display="table" if widget.display == "table" else "chart",
    )


def dashboard_out(dashboard: Dashboard, widgets: list[WidgetOut]) -> DashboardOut:
    return DashboardOut(
        id=dashboard.id,
        name=dashboard.name,
        grid_columns=GRID_COLUMNS,
        widgets=widgets,
        filters=filters_of(dashboard),
        created_at=dashboard.created_at,
        updated_at=dashboard.updated_at,
    )


def summary_out(dashboard: Dashboard, widget_count: int) -> DashboardSummaryOut:
    return DashboardSummaryOut(
        id=dashboard.id,
        name=dashboard.name,
        widget_count=widget_count,
        created_at=dashboard.created_at,
        updated_at=dashboard.updated_at,
    )
