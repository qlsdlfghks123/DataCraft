"""Dashboard endpoints: named layouts of saved charts."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response
from sqlalchemy.orm import Session

from app.api.v1.datasets import AnalyticsStoreDep
from app.core.config import SettingsDep
from app.db.models import Chart, Dashboard
from app.db.sqlite import SessionDep
from app.schemas.charts import chart_out, data_out
from app.schemas.common import UUID_PATTERN, ErrorResponse
from app.schemas.dashboards import (
    DashboardCreate,
    DashboardListOut,
    DashboardOut,
    DashboardUpdate,
    FilterValuesOut,
    LatestVersionsOut,
    SkippedChartOut,
    WidgetDataOut,
    WidgetDataRequest,
    dashboard_out,
    filter_status_out,
    summary_out,
    widget_out,
    widget_specs,
)
from app.services import charts, dashboards

router = APIRouter(prefix="/dashboards", tags=["dashboards"])

UuidPath = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]
_NOT_FOUND: dict[int | str, dict[str, object]] = {404: {"model": ErrorResponse}}


def _out(session: Session, dashboard: Dashboard) -> DashboardOut:
    widgets = []
    for widget in dashboards.widgets_of(session, dashboard):
        chart = session.get(Chart, widget.chart_id)
        if chart is None:  # pragma: no cover - a foreign key guarantees the row
            continue
        widgets.append(
            widget_out(
                widget,
                chart_out(chart, charts.load_config(chart), charts.chart_source(session, chart)),
            )
        )
    return dashboard_out(dashboard, widgets)


@router.get("", response_model=DashboardListOut)
def list_all(
    settings: SettingsDep,
    session: SessionDep,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> DashboardListOut:
    """Dashboards, most recently changed first."""
    page_size = min(limit or settings.default_page_size, settings.api_max_rows)
    items, total = dashboards.list_dashboards(session, offset=offset, limit=page_size)
    return DashboardListOut(
        items=[summary_out(dashboard, count) for dashboard, count in items],
        total=total,
        offset=offset,
        limit=page_size,
    )


@router.post("", status_code=201, response_model=DashboardOut)
def create(body: DashboardCreate, session: SessionDep) -> DashboardOut:
    """Save a dashboard. Widgets must lie on the grid, not overlap, and show saved charts."""
    dashboard = dashboards.create_dashboard(
        session, name=body.name, widgets=widget_specs(body.widgets), filters=body.filters
    )
    return _out(session, dashboard)


@router.get("/{dashboard_id}", response_model=DashboardOut, responses=_NOT_FOUND)
def get_one(dashboard_id: UuidPath, session: SessionDep) -> DashboardOut:
    return _out(session, dashboards.get_dashboard(session, dashboard_id))


@router.put("/{dashboard_id}", response_model=DashboardOut, responses=_NOT_FOUND)
def update(dashboard_id: UuidPath, body: DashboardUpdate, session: SessionDep) -> DashboardOut:
    """Rename a dashboard and/or replace its whole layout."""
    dashboard = dashboards.update_dashboard(
        session,
        dashboards.get_dashboard(session, dashboard_id),
        name=body.name,
        widgets=widget_specs(body.widgets) if body.widgets is not None else None,
        filters=body.filters,
    )
    return _out(session, dashboard)


_DATA_ERRORS: dict[int | str, dict[str, object]] = {
    404: {"model": ErrorResponse},
    408: {"model": ErrorResponse},
    413: {"model": ErrorResponse},
}


@router.post(
    "/{dashboard_id}/charts/{chart_id}/data",
    response_model=WidgetDataOut,
    responses=_DATA_ERRORS,
)
def widget_data(
    dashboard_id: UuidPath,
    chart_id: UuidPath,
    body: WidgetDataRequest,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
) -> WidgetDataOut:
    """The data of a chart on this dashboard, narrowed by the chosen shared filters (T43).

    Each filter applies when the chart's data has its column with a fitting
    type; otherwise the chart is drawn without it and ``filters`` says why.
    The filters themselves come from the saved dashboard, never the request.
    """
    dashboard = dashboards.get_dashboard(session, dashboard_id)
    chart = dashboards.chart_on(session, dashboard, chart_id)
    outcome = dashboards.filtered_chart_data(
        session, store, settings, dashboard, chart, body.selections
    )
    return WidgetDataOut(
        data=data_out(outcome.data),
        filters=[filter_status_out(status) for status in outcome.statuses],
    )


@router.get(
    "/{dashboard_id}/filters/{filter_id}/values",
    response_model=FilterValuesOut,
    responses=_DATA_ERRORS,
)
def filter_values(
    dashboard_id: UuidPath,
    filter_id: Annotated[str, Path(pattern=r"^[a-z0-9_-]{1,32}$")],
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
) -> FilterValuesOut:
    """Values to choose from for a ``values`` filter: distinct values of its column
    across the dashboard's charts, smallest first (at most 200)."""
    dashboard = dashboards.get_dashboard(session, dashboard_id)
    values, truncated = dashboards.filter_values(session, store, settings, dashboard, filter_id)
    return FilterValuesOut(filter_id=filter_id, values=values, truncated=truncated)


@router.post(
    "/{dashboard_id}/use-latest-versions",
    response_model=LatestVersionsOut,
    responses=_NOT_FOUND,
)
def use_latest_versions(dashboard_id: UuidPath, session: SessionDep) -> LatestVersionsOut:
    """Move the charts of this dashboard to the latest version of their dataset.

    A chart moves only when its settings fit the latest version; the others
    are listed in ``skipped`` with the reason. A chart is one saved object, so
    other dashboards that show it change too. The layout is not touched.
    """
    dashboard = dashboards.get_dashboard(session, dashboard_id)
    shown: list[Chart] = []
    for widget in dashboards.widgets_of(session, dashboard):
        chart = session.get(Chart, widget.chart_id)
        if chart is not None:
            shown.append(chart)
    outcome = charts.use_latest_versions(session, shown)
    return LatestVersionsOut(
        updated_chart_ids=[chart.id for chart in outcome.updated],
        skipped=[
            SkippedChartOut(
                chart_id=item.chart.id,
                chart_name=item.chart.name,
                message=item.message,
                details=list(item.details),
            )
            for item in outcome.skipped
        ],
        dashboard=_out(session, dashboard),
    )


@router.delete("/{dashboard_id}", status_code=204, responses=_NOT_FOUND)
def delete(dashboard_id: UuidPath, session: SessionDep) -> Response:
    """Delete a dashboard. The charts it showed are kept."""
    dashboards.delete_dashboard(session, dashboards.get_dashboard(session, dashboard_id))
    return Response(status_code=204)
