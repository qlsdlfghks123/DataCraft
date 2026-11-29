"""Dashboards: named layouts of saved charts on a 12-column grid.

A dashboard owns its widgets; a widget is a rectangle that shows one saved
chart. The layout is stored as rows (not as a JSON blob) so the catalog itself
keeps a chart that a dashboard shows: the foreign key refuses to delete it.
A saved layout never has overlapping widgets or one outside the grid.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.db.analytics_store import AnalyticsStore, QueryInterrupted
from app.db.models import AuditEvent, Chart, Dashboard, DashboardWidget
from app.db.types import new_id, utcnow
from app.domain.dashboard_filters import (
    FILTER_TYPES,
    MAX_FILTER_VALUES,
    DashboardFilter,
    FilterSelection,
    FilterStatus,
    check_filters,
    conditions_for_chart,
)
from app.schemas.common import ErrorDetail
from app.services import charts
from app.services.charts import ChartData
from app.services.datasets import to_json_cell

GRID_COLUMNS = 12
MIN_WIDTH = 2
MIN_HEIGHT = 2
MAX_HEIGHT = 12
#: Rows a layout may reach down to; far more than a screen of widgets needs.
MAX_ROW = 1000
MAX_WIDGETS = 24
#: Version of the stored filters document.
FILTERS_SCHEMA_VERSION = 1

WidgetDisplay = Literal["chart", "table"]


@dataclass(frozen=True)
class WidgetSpec:
    """A widget as a client describes it: which chart, where, and drawn or as a table."""

    chart_id: str
    x: int
    y: int
    w: int
    h: int
    display: WidgetDisplay = "chart"


def _not_found() -> AppError:
    return AppError(ErrorCode.NOT_FOUND, "대시보드를 찾을 수 없습니다.", status_code=404)


def _invalid(details: list[ErrorDetail]) -> AppError:
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        "대시보드 배치가 올바르지 않습니다.",
        status_code=422,
        details=details,
    )


def _clean_name(raw: str) -> str:
    name = unicodedata.normalize("NFC", raw).strip()
    if (
        not name
        or len(name) > 200
        or any(unicodedata.category(ch) in {"Cc", "Cf", "Cs", "Co", "Cn"} for ch in name)
    ):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "입력값이 올바르지 않습니다.",
            status_code=422,
            details=[
                ErrorDetail(field="name", message="대시보드 이름은 1자 이상 200자 이하여야 합니다.")
            ],
        )
    return name


def _overlap(a: WidgetSpec, b: WidgetSpec) -> bool:
    return a.x < b.x + b.w and b.x < a.x + a.w and a.y < b.y + b.h and b.y < a.y + a.h


def layout_problems(widgets: Sequence[WidgetSpec]) -> list[ErrorDetail]:
    """Why ``widgets`` is not a layout: off the grid, wrong size, or overlapping."""
    problems: list[ErrorDetail] = []
    if len(widgets) > MAX_WIDGETS:
        problems.append(
            ErrorDetail(
                field="widgets",
                message=f"대시보드 하나에 차트를 {MAX_WIDGETS}개까지 배치할 수 있습니다.",
            )
        )
    for index, widget in enumerate(widgets):
        in_grid = (
            widget.x >= 0
            and 0 <= widget.y <= MAX_ROW
            and MIN_WIDTH <= widget.w <= GRID_COLUMNS
            and MIN_HEIGHT <= widget.h <= MAX_HEIGHT
            and widget.x + widget.w <= GRID_COLUMNS
        )
        if not in_grid:
            problems.append(
                ErrorDetail(
                    field=f"widgets.{index}",
                    message=(
                        f"위젯은 {GRID_COLUMNS}칸 격자 안에 있어야 하고, 너비는 {MIN_WIDTH}칸 "
                        f"이상, 높이는 {MIN_HEIGHT}~{MAX_HEIGHT}칸이어야 합니다."
                    ),
                )
            )
    for index, widget in enumerate(widgets):
        for other_index in range(index + 1, len(widgets)):
            if _overlap(widget, widgets[other_index]):
                problems.append(
                    ErrorDetail(
                        field=f"widgets.{other_index}",
                        message=f"{index + 1}번째 위젯과 겹칩니다.",
                    )
                )
    return problems


def _check(session: Session, widgets: Sequence[WidgetSpec]) -> None:
    problems = layout_problems(widgets)
    wanted = {widget.chart_id for widget in widgets}
    known = (
        set(session.execute(select(Chart.id).where(Chart.id.in_(wanted))).scalars())
        if wanted
        else set()
    )
    problems.extend(
        ErrorDetail(field=f"widgets.{index}.chart_id", message="차트를 찾을 수 없습니다.")
        for index, widget in enumerate(widgets)
        if widget.chart_id not in known
    )
    if problems:
        raise _invalid(problems)


def _rows(dashboard_id: str, widgets: Sequence[WidgetSpec]) -> list[DashboardWidget]:
    return [
        DashboardWidget(
            id=new_id(),
            dashboard_id=dashboard_id,
            chart_id=widget.chart_id,
            x=widget.x,
            y=widget.y,
            w=widget.w,
            h=widget.h,
            display=widget.display,
        )
        for widget in widgets
    ]


def filters_of(dashboard: Dashboard) -> list[DashboardFilter]:
    """The shared filters a dashboard offers, in its order (T43)."""
    document = dashboard.filters_json or {}
    return [DashboardFilter.model_validate(item) for item in document.get("filters", [])]


def _filters_document(filters: Sequence[DashboardFilter]) -> dict[str, object]:
    problems = check_filters(filters)
    if problems:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "대시보드 필터가 올바르지 않습니다.",
            status_code=422,
            details=[ErrorDetail(field=field, message=message) for field, message in problems],
        )
    return {
        "schema_version": FILTERS_SCHEMA_VERSION,
        "filters": [item.model_dump(mode="json") for item in filters],
    }


def get_dashboard(session: Session, dashboard_id: str) -> Dashboard:
    dashboard = session.get(Dashboard, dashboard_id)
    if dashboard is None:
        raise _not_found()
    return dashboard


def widgets_of(session: Session, dashboard: Dashboard) -> list[DashboardWidget]:
    """The widgets of a dashboard in reading order (top to bottom, left to right)."""
    return list(
        session.execute(
            select(DashboardWidget)
            .where(DashboardWidget.dashboard_id == dashboard.id)
            .order_by(DashboardWidget.y, DashboardWidget.x, DashboardWidget.id)
        ).scalars()
    )


def list_dashboards(
    session: Session, *, offset: int, limit: int
) -> tuple[list[tuple[Dashboard, int]], int]:
    """Dashboards with their widget count, most recently changed first."""
    total = session.execute(select(func.count()).select_from(Dashboard)).scalar_one()
    counts = (
        select(DashboardWidget.dashboard_id, func.count().label("widgets"))
        .group_by(DashboardWidget.dashboard_id)
        .subquery()
    )
    rows = session.execute(
        select(Dashboard, func.coalesce(counts.c.widgets, 0))
        .outerjoin(counts, counts.c.dashboard_id == Dashboard.id)
        .order_by(Dashboard.updated_at.desc(), Dashboard.id)
        .offset(offset)
        .limit(limit)
    ).all()
    return [(dashboard, int(count)) for dashboard, count in rows], total


def create_dashboard(
    session: Session,
    *,
    name: str,
    widgets: Sequence[WidgetSpec],
    filters: Sequence[DashboardFilter] = (),
) -> Dashboard:
    _check(session, widgets)
    dashboard = Dashboard(
        id=new_id(), name=_clean_name(name), filters_json=_filters_document(filters)
    )
    session.add(dashboard)
    session.flush()
    session.add_all(_rows(dashboard.id, widgets))
    session.add(AuditEvent(event_type="dashboard.created", target_id=dashboard.id))
    session.commit()
    return dashboard


def update_dashboard(
    session: Session,
    dashboard: Dashboard,
    *,
    name: str | None,
    widgets: Sequence[WidgetSpec] | None,
    filters: Sequence[DashboardFilter] | None = None,
) -> Dashboard:
    """Rename, replace the whole layout and/or the filters. Either all of it is saved or none."""
    if name is not None:
        dashboard.name = _clean_name(name)
    if filters is not None:
        dashboard.filters_json = _filters_document(filters)
    if widgets is not None:
        _check(session, widgets)
        for existing in widgets_of(session, dashboard):
            session.delete(existing)
        session.flush()
        session.add_all(_rows(dashboard.id, widgets))
    dashboard.updated_at = utcnow()
    session.add(AuditEvent(event_type="dashboard.updated", target_id=dashboard.id))
    session.commit()
    return dashboard


def delete_dashboard(session: Session, dashboard: Dashboard) -> None:
    """Remove a dashboard and its layout. The charts it showed are kept."""
    dashboard_id = dashboard.id
    for widget in widgets_of(session, dashboard):
        session.delete(widget)
    session.flush()
    session.delete(dashboard)
    session.add(AuditEvent(event_type="dashboard.deleted", target_id=dashboard_id))
    session.commit()


def dashboards_showing(session: Session, chart_id: str) -> list[Dashboard]:
    """Dashboards that have a widget for this chart, by name."""
    return list(
        session.execute(
            select(Dashboard)
            .where(
                Dashboard.id.in_(
                    select(DashboardWidget.dashboard_id).where(DashboardWidget.chart_id == chart_id)
                )
            )
            .order_by(Dashboard.name, Dashboard.id)
        ).scalars()
    )


# --- shared filters (T43) ---------------------------------------------------


@dataclass(frozen=True)
class FilteredData:
    data: ChartData
    statuses: list[FilterStatus]


def chart_on(session: Session, dashboard: Dashboard, chart_id: str) -> Chart:
    """A chart this dashboard shows, or a 404."""
    shown = session.execute(
        select(DashboardWidget.id).where(
            DashboardWidget.dashboard_id == dashboard.id, DashboardWidget.chart_id == chart_id
        )
    ).first()
    chart = session.get(Chart, chart_id) if shown is not None else None
    if chart is None:
        raise AppError(ErrorCode.NOT_FOUND, "이 대시보드에 그 차트가 없습니다.", status_code=404)
    return chart


def filtered_chart_data(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    dashboard: Dashboard,
    chart: Chart,
    selections: Sequence[FilterSelection],
) -> FilteredData:
    """The chart's data with every chosen filter that fits its columns applied."""
    source = charts.chart_source(session, chart)
    conditions, statuses = conditions_for_chart(
        filters_of(dashboard), selections, charts.column_types(source.version)
    )
    data = charts.compute_chart(
        store, settings, source.version, charts.load_config(chart), conditions
    )
    return FilteredData(data=data, statuses=statuses)


def filter_values(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    dashboard: Dashboard,
    filter_id: str,
) -> tuple[list[Any], bool]:
    """Distinct values of a ``values`` filter's column over the charts that have it."""
    item = next((f for f in filters_of(dashboard) if f.id == filter_id), None)
    if item is None or item.kind != "values":
        raise AppError(ErrorCode.NOT_FOUND, "대시보드 필터를 찾을 수 없습니다.", status_code=404)
    seen_versions: set[str] = set()
    values: set[Any] = set()
    truncated = False
    timeout = settings.sql_timeout_seconds
    for widget in widgets_of(session, dashboard):
        chart = session.get(Chart, widget.chart_id)
        if chart is None or chart.dataset_version_id in seen_versions:
            continue
        seen_versions.add(chart.dataset_version_id)
        version = charts.chart_source(session, chart).version
        if charts.column_types(version).get(item.column) not in FILTER_TYPES["values"]:
            continue
        try:
            found, more = store.distinct_values(
                version.physical_table,
                column=item.column,
                limit=MAX_FILTER_VALUES,
                timeout_seconds=timeout,
            )
        except QueryInterrupted as interrupted:
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                f"필터 값을 {timeout:g}초 안에 찾지 못해 중단했습니다.",
                status_code=408,
            ) from interrupted
        values.update(found)
        truncated = truncated or more
    ordered = sorted(values, key=lambda value: (type(value).__name__, value))
    if len(ordered) > MAX_FILTER_VALUES:
        ordered, truncated = ordered[:MAX_FILTER_VALUES], True
    return [to_json_cell(value) for value in ordered], truncated
