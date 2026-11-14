"""Chart endpoints: saved chart configurations and their bounded data."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Query, Response
from sqlalchemy.orm import Session

from app.api.v1.datasets import AnalyticsStoreDep
from app.core.config import SettingsDep
from app.db.models import Chart
from app.db.sqlite import SessionDep
from app.schemas.charts import (
    ChartCreate,
    ChartDataOut,
    ChartListOut,
    ChartOut,
    ChartPreviewRequest,
    ChartUpdate,
    chart_out,
    data_out,
)
from app.schemas.common import UUID_PATTERN, ErrorResponse
from app.services import charts

router = APIRouter(prefix="/charts", tags=["charts"])

UuidPath = Annotated[str, Path(pattern=UUID_PATTERN, min_length=36, max_length=36)]
_NOT_FOUND: dict[int | str, dict[str, object]] = {404: {"model": ErrorResponse}}
_DATA_ERRORS: dict[int | str, dict[str, object]] = {
    408: {"model": ErrorResponse},
    413: {"model": ErrorResponse},
}


def _out(session: Session, chart: Chart) -> ChartOut:
    return chart_out(chart, charts.load_config(chart), charts.chart_source(session, chart))


@router.get("", response_model=ChartListOut)
def list_all(
    settings: SettingsDep,
    session: SessionDep,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int | None, Query(ge=1)] = None,
) -> ChartListOut:
    """Saved charts, most recently changed first."""
    page_size = min(limit or settings.default_page_size, settings.api_max_rows)
    items, total = charts.list_charts(session, offset=offset, limit=page_size)
    return ChartListOut(
        items=[_out(session, chart) for chart in items],
        total=total,
        offset=offset,
        limit=page_size,
    )


@router.post("", status_code=201, response_model=ChartOut)
def create(body: ChartCreate, session: SessionDep) -> ChartOut:
    """Save a chart. The configuration must fit the columns of the dataset version."""
    chart = charts.create_chart(
        session,
        name=body.name,
        dataset_version_id=body.dataset_version_id,
        config=body.config,
    )
    return _out(session, chart)


@router.post("/preview", response_model=ChartDataOut, responses=_DATA_ERRORS)
def preview(
    body: ChartPreviewRequest,
    settings: SettingsDep,
    session: SessionDep,
    store: AnalyticsStoreDep,
) -> ChartDataOut:
    """The data a configuration would draw, without saving anything."""
    version = charts.usable_version(session, body.dataset_version_id)
    return data_out(charts.compute_chart(store, settings, version, body.config))


@router.get("/{chart_id}", response_model=ChartOut, responses=_NOT_FOUND)
def get_one(chart_id: UuidPath, session: SessionDep) -> ChartOut:
    return _out(session, charts.get_chart(session, chart_id))


@router.put("/{chart_id}", response_model=ChartOut, responses=_NOT_FOUND)
def update(chart_id: UuidPath, body: ChartUpdate, session: SessionDep) -> ChartOut:
    """Rename a chart, move it to another dataset version, or change its settings."""
    chart = charts.update_chart(
        session,
        charts.get_chart(session, chart_id),
        name=body.name,
        dataset_version_id=body.dataset_version_id,
        config=body.config,
    )
    return _out(session, chart)


@router.delete("/{chart_id}", status_code=204, responses=_NOT_FOUND)
def delete(chart_id: UuidPath, session: SessionDep) -> Response:
    """Delete a saved chart. Its dataset is not affected."""
    charts.delete_chart(session, charts.get_chart(session, chart_id))
    return Response(status_code=204)


@router.get(
    "/{chart_id}/data",
    response_model=ChartDataOut,
    responses={**_NOT_FOUND, **_DATA_ERRORS},
)
def get_data(
    chart_id: UuidPath, settings: SettingsDep, session: SessionDep, store: AnalyticsStoreDep
) -> ChartDataOut:
    """The data of a saved chart, computed from its stored configuration."""
    chart = charts.get_chart(session, chart_id)
    source = charts.chart_source(session, chart)
    return data_out(
        charts.compute_chart(store, settings, source.version, charts.load_config(chart))
    )
