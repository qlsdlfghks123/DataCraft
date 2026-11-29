"""Dashboard API contracts."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated

from pydantic import Field

from app.db.models import Dashboard, DashboardWidget
from app.schemas.charts import ChartOut
from app.schemas.common import UUID_PATTERN, ApiModel, ErrorDetail
from app.services.dashboards import (
    GRID_COLUMNS,
    MAX_HEIGHT,
    MAX_ROW,
    MAX_WIDGETS,
    MIN_HEIGHT,
    MIN_WIDTH,
    WidgetSpec,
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


WidgetList = Annotated[list[WidgetIn], Field(max_length=MAX_WIDGETS)]


class DashboardCreate(ApiModel):
    name: DashboardName
    widgets: WidgetList = Field(default_factory=list)


class DashboardUpdate(ApiModel):
    """Fields left out are not changed. ``widgets`` replaces the whole layout."""

    name: DashboardName | None = None
    widgets: WidgetList | None = None


class WidgetOut(ApiModel):
    id: str
    chart: ChartOut
    x: int
    y: int
    w: int
    h: int


class DashboardOut(ApiModel):
    """A dashboard with its widgets in reading order."""

    id: str
    name: str
    #: Columns of the grid the widget positions refer to.
    grid_columns: int
    widgets: list[WidgetOut]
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


def widget_specs(widgets: list[WidgetIn]) -> list[WidgetSpec]:
    return [
        WidgetSpec(chart_id=item.chart_id, x=item.x, y=item.y, w=item.w, h=item.h)
        for item in widgets
    ]


def widget_out(widget: DashboardWidget, chart: ChartOut) -> WidgetOut:
    return WidgetOut(id=widget.id, chart=chart, x=widget.x, y=widget.y, w=widget.w, h=widget.h)


def dashboard_out(dashboard: Dashboard, widgets: list[WidgetOut]) -> DashboardOut:
    return DashboardOut(
        id=dashboard.id,
        name=dashboard.name,
        grid_columns=GRID_COLUMNS,
        widgets=widgets,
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
