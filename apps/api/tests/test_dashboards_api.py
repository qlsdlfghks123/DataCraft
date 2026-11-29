"""Dashboards over HTTP, and the references that keep saved work intact.

A dashboard shows saved charts; a chart reads one dataset version; a pipeline
reads dataset versions. Nothing that is still shown or read can be removed
from under what uses it.
"""

from __future__ import annotations

import re
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.config import Settings
from app.db.models import AuditEvent, Dataset, DatasetVersion, Pipeline
from app.db.types import new_id
from app.services.dashboards import GRID_COLUMNS, MAX_WIDGETS, WidgetSpec, layout_problems
from tests.test_charts_api import BAR, HISTOGRAM, LINE, SCATTER, SHOP_CSV, saved
from tests.test_pipeline_runs import Gate
from tests.test_pipelines import (
    boot,
    cleaning_graph,
    create_pipeline,
    import_sales,
    run,
    session_of,
    start,
    wait_for_run,
)

DASHBOARDS = "/api/v1/dashboards"
CHARTS = "/api/v1/charts"
PHYSICAL_NAME = re.compile(r"ds_[0-9a-f]{32}")


def error_of(response: Response) -> dict[str, Any]:
    error: dict[str, Any] = response.json()["error"]
    return error


def widget(chart_id: str, x: int, y: int, w: int = 6, h: int = 4) -> dict[str, Any]:
    return {"chart_id": chart_id, "x": x, "y": y, "w": w, "h": h}


def create(client: TestClient, widgets: list[dict[str, Any]], name: str = "매출 현황") -> Response:
    return client.post(DASHBOARDS, json={"name": name, "widgets": widgets})


def placed(body: dict[str, Any]) -> list[tuple[str, int, int, int, int]]:
    return [(w["chart"]["id"], w["x"], w["y"], w["w"], w["h"]) for w in body["widgets"]]


@pytest.fixture
def shop(client: TestClient) -> dict[str, Any]:
    """An imported dataset and four saved charts on it."""
    body = import_sales(client, SHOP_CSV, "shop.csv")
    version_id = body["version"]["id"]
    charts = [
        saved(client, version_id, config, name)
        for name, config in (
            ("지역별 매출", BAR),
            ("월별 매출", LINE),
            ("금액과 단가", SCATTER),
            ("단가 분포", HISTOGRAM),
        )
    ]
    return {
        "dataset_id": body["dataset"]["id"],
        "version_id": version_id,
        "charts": [chart["id"] for chart in charts],
    }


# --- saving and reopening ---------------------------------------------------


def test_several_charts_are_saved_and_come_back_in_the_same_places(
    client: TestClient, shop: dict[str, Any]
) -> None:
    bar, line, scatter, histogram = shop["charts"]
    layout = [
        widget(histogram, 0, 4, 12, 3),
        widget(line, 6, 0, 6, 4),
        widget(bar, 0, 0, 6, 4),
        widget(scatter, 0, 7, 4, 5),
    ]

    response = create(client, layout)

    assert response.status_code == 201, response.text
    dashboard = response.json()
    assert set(dashboard) == {
        "id",
        "name",
        "grid_columns",
        "widgets",
        "filters",
        "created_at",
        "updated_at",
    }
    assert dashboard["filters"] == []
    assert (dashboard["name"], dashboard["grid_columns"]) == ("매출 현황", 12)
    # Widgets come back in reading order with their exact rectangles.
    assert placed(dashboard) == [
        (bar, 0, 0, 6, 4),
        (line, 6, 0, 6, 4),
        (histogram, 0, 4, 12, 3),
        (scatter, 0, 7, 4, 5),
    ]
    first = dashboard["widgets"][0]
    assert set(first) == {"id", "chart", "x", "y", "w", "h", "display"}
    assert first["display"] == "chart"
    # Each widget carries the chart it shows, so the screen can draw it.
    assert (first["chart"]["name"], first["chart"]["chart_type"]) == ("지역별 매출", "bar")
    assert first["chart"]["source"]["dataset_name"] == "shop"
    assert client.get(f"{DASHBOARDS}/{dashboard['id']}").json() == dashboard
    assert not PHYSICAL_NAME.search(response.text)


def test_list_shows_dashboards_with_their_widget_count(
    client: TestClient, shop: dict[str, Any]
) -> None:
    empty = create(client, [], "빈 대시보드").json()
    full = create(client, [widget(shop["charts"][0], 0, 0), widget(shop["charts"][1], 6, 0)]).json()

    listing = client.get(DASHBOARDS).json()

    assert (listing["total"], listing["offset"]) == (2, 0)
    assert {(item["id"], item["widget_count"]) for item in listing["items"]} == {
        (empty["id"], 0),
        (full["id"], 2),
    }
    assert set(listing["items"][0]) == {"id", "name", "widget_count", "created_at", "updated_at"}
    assert len(client.get(DASHBOARDS, params={"limit": 1}).json()["items"]) == 1


def test_update_replaces_the_layout_and_keeps_what_is_not_sent(
    client: TestClient, shop: dict[str, Any]
) -> None:
    bar, line, scatter, _histogram = shop["charts"]
    dashboard = create(client, [widget(bar, 0, 0), widget(line, 6, 0)]).json()
    url = f"{DASHBOARDS}/{dashboard['id']}"

    renamed = client.put(url, json={"name": "새 이름"}).json()
    assert renamed["name"] == "새 이름"
    assert placed(renamed) == placed(dashboard)

    moved = client.put(
        url, json={"widgets": [widget(line, 0, 0, 12, 3), widget(scatter, 0, 3, 8, 6)]}
    ).json()
    assert moved["name"] == "새 이름"
    assert placed(moved) == [(line, 0, 0, 12, 3), (scatter, 0, 3, 8, 6)]
    assert moved["updated_at"] >= dashboard["updated_at"]

    emptied = client.put(url, json={"widgets": []}).json()
    assert emptied["widgets"] == []
    assert client.get(url).json() == emptied


def test_the_same_chart_may_appear_twice(client: TestClient, shop: dict[str, Any]) -> None:
    bar = shop["charts"][0]

    dashboard = create(client, [widget(bar, 0, 0), widget(bar, 6, 0)]).json()

    assert placed(dashboard) == [(bar, 0, 0, 6, 4), (bar, 6, 0, 6, 4)]
    assert dashboard["widgets"][0]["id"] != dashboard["widgets"][1]["id"]


# --- what a layout may be ---------------------------------------------------


@pytest.mark.parametrize(
    ("layout", "field"),
    [
        ([(0, 0, 6, 4), (5, 3, 6, 4)], "widgets.1"),
        ([(0, 0, 12, 4), (0, 0, 12, 4)], "widgets.1"),
        ([(0, 0, 6, 4), (6, 0, 6, 4), (4, 2, 4, 4)], "widgets.2"),
        ([(8, 0, 6, 4)], "widgets.0"),
    ],
)
def test_overlapping_or_overflowing_layouts_are_refused(
    client: TestClient, shop: dict[str, Any], layout: list[tuple[int, int, int, int]], field: str
) -> None:
    chart_id = shop["charts"][0]

    response = create(client, [widget(chart_id, *rect) for rect in layout])

    assert response.status_code == 422
    error = error_of(response)
    assert error["code"] == "VALIDATION_ERROR"
    assert field in [detail["field"] for detail in error["details"]]
    assert client.get(DASHBOARDS).json()["total"] == 0


@pytest.mark.parametrize(
    "rect",
    [
        {"x": -1},
        {"x": 11},
        {"y": -1},
        {"y": 100_000},
        {"w": 1},
        {"w": 13},
        {"h": 1},
        {"h": 13},
        {"x": 1.5},
        {"w": "wide"},
        {"color": "red"},
    ],
)
def test_widgets_outside_the_grid_are_rejected(
    client: TestClient, shop: dict[str, Any], rect: dict[str, Any]
) -> None:
    response = create(client, [{**widget(shop["charts"][0], 0, 0), **rect}])

    assert response.status_code == 422
    assert error_of(response)["code"] == "VALIDATION_ERROR"


def test_touching_widgets_do_not_overlap() -> None:
    row = [WidgetSpec("c", x, 0, 2, 2) for x in range(0, GRID_COLUMNS, 2)]
    stacked = [WidgetSpec("c", 0, y, 12, 2) for y in range(0, 8, 2)]

    assert layout_problems(row) == []
    assert layout_problems(stacked) == []
    assert layout_problems([*row, WidgetSpec("c", 0, 1, 2, 2)]) != []


def test_a_dashboard_holds_a_limited_number_of_widgets(
    client: TestClient, shop: dict[str, Any]
) -> None:
    chart_id = shop["charts"][0]
    full = [widget(chart_id, (i % 6) * 2, (i // 6) * 2, 2, 2) for i in range(MAX_WIDGETS)]

    assert create(client, full).status_code == 201
    one_more = create(client, [*full, widget(chart_id, 0, 100, 2, 2)], "넘침")
    assert one_more.status_code == 422


def test_a_widget_needs_a_saved_chart(client: TestClient, shop: dict[str, Any]) -> None:
    response = create(client, [widget(shop["charts"][0], 0, 0), widget(new_id(), 6, 0)])

    assert response.status_code == 422
    assert error_of(response)["details"] == [
        {"field": "widgets.1.chart_id", "message": "차트를 찾을 수 없습니다."}
    ]
    assert create(client, [widget("not-a-uuid", 0, 0)]).status_code == 422


def test_a_refused_update_changes_nothing(client: TestClient, shop: dict[str, Any]) -> None:
    bar, line = shop["charts"][:2]
    dashboard = create(client, [widget(bar, 0, 0), widget(line, 6, 0)]).json()
    url = f"{DASHBOARDS}/{dashboard['id']}"

    refused = client.put(
        url, json={"name": "바뀐 이름", "widgets": [widget(bar, 0, 0), widget(line, 3, 0)]}
    )

    assert refused.status_code == 422
    assert client.get(url).json() == dashboard


def test_names_are_validated(client: TestClient) -> None:
    for name in ("", "   ", "a" * 201, "탭\t문자"):
        assert create(client, [], name).status_code == 422, name
    assert create(client, [], "  앞뒤 공백  ").json()["name"] == "앞뒤 공백"
    # Unlike datasets, two dashboards may share a name.
    assert create(client, [], "앞뒤 공백").status_code == 201


def test_unknown_and_malformed_ids(client: TestClient) -> None:
    missing = f"{DASHBOARDS}/{new_id()}"
    assert client.get(missing).status_code == 404
    assert error_of(client.get(missing))["code"] == "NOT_FOUND"
    assert client.put(missing, json={"name": "x"}).status_code == 404
    assert client.delete(missing).status_code == 404
    assert client.get(f"{DASHBOARDS}/nope").status_code == 422
    assert client.put(missing, json={"layout_json": "{}"}).status_code == 422


def test_changes_need_the_apps_own_origin(client: TestClient, shop: dict[str, Any]) -> None:
    dashboard = create(client, [widget(shop["charts"][0], 0, 0)]).json()
    foreign = {"Origin": "http://evil.example"}
    url = f"{DASHBOARDS}/{dashboard['id']}"

    assert client.post(DASHBOARDS, json={"name": "x"}, headers=foreign).status_code == 403
    assert client.put(url, json={"widgets": []}, headers=foreign).status_code == 403
    assert client.delete(url, headers=foreign).status_code == 403
    assert (
        client.post(f"/api/v1/datasets/{shop['dataset_id']}/archive", headers=foreign).status_code
        == 403
    )
    assert client.get(url).json() == dashboard


# --- a dashboard keeps its charts -------------------------------------------


def test_a_chart_on_a_dashboard_cannot_be_deleted(
    client: TestClient, app: FastAPI, shop: dict[str, Any]
) -> None:
    bar, line = shop["charts"][:2]
    first = create(client, [widget(bar, 0, 0)], "가 대시보드").json()
    create(client, [widget(bar, 0, 0), widget(line, 6, 0)], "나 대시보드")

    refused = client.delete(f"{CHARTS}/{bar}")

    assert refused.status_code == 409
    error = error_of(refused)
    assert error["code"] == "CONFLICT"
    assert error["details"] == [
        {"field": "dashboard", "message": "대시보드 ‘가 대시보드’"},
        {"field": "dashboard", "message": "대시보드 ‘나 대시보드’"},
    ]
    assert client.get(f"{CHARTS}/{bar}").status_code == 200
    # The catalog refuses too, whatever the service decides.
    with session_of(app) as session, pytest.raises(IntegrityError):
        session.execute(text("DELETE FROM chart WHERE id = :id"), {"id": bar})

    # A chart that no dashboard shows is deleted as before.
    assert client.delete(f"{CHARTS}/{shop['charts'][2]}").status_code == 204
    assert client.get(f"{DASHBOARDS}/{first['id']}").status_code == 200


def test_a_chart_can_be_deleted_once_it_is_off_every_dashboard(
    client: TestClient, shop: dict[str, Any]
) -> None:
    bar, line = shop["charts"][:2]
    dashboard = create(client, [widget(bar, 0, 0), widget(line, 6, 0)]).json()
    url = f"{DASHBOARDS}/{dashboard['id']}"

    client.put(url, json={"widgets": [widget(line, 0, 0)]})

    assert client.delete(f"{CHARTS}/{bar}").status_code == 204
    assert placed(client.get(url).json()) == [(line, 0, 0, 6, 4)]


def test_deleting_a_dashboard_keeps_its_charts(
    client: TestClient, app: FastAPI, shop: dict[str, Any]
) -> None:
    bar, line = shop["charts"][:2]
    dashboard = create(client, [widget(bar, 0, 0), widget(line, 6, 0)]).json()
    url = f"{DASHBOARDS}/{dashboard['id']}"

    assert client.delete(url).status_code == 204

    assert client.get(url).status_code == 404
    assert client.get(DASHBOARDS).json()["total"] == 0
    assert client.get(CHARTS).json()["total"] == 4
    assert client.delete(f"{CHARTS}/{bar}").status_code == 204
    with session_of(app) as session:
        assert session.execute(text("SELECT count(*) FROM dashboard_widget")).scalar_one() == 0
        events = [
            row.event_type
            for row in session.query(AuditEvent).filter_by(target_id=dashboard["id"]).all()
        ]
    assert sorted(events) == ["dashboard.created", "dashboard.deleted"]


def test_the_catalog_enforces_the_grid(
    client: TestClient, app: FastAPI, shop: dict[str, Any]
) -> None:
    create(client, [widget(shop["charts"][0], 0, 0)])

    with session_of(app) as session:
        for statement in (
            "UPDATE dashboard_widget SET x = 9",
            "UPDATE dashboard_widget SET w = 0",
            "UPDATE dashboard_widget SET y = -1",
            "UPDATE dashboard SET name = ' '",
            "UPDATE dashboard_widget SET chart_id = 'missing'",
        ):
            with pytest.raises(IntegrityError):
                session.execute(text(statement))
            session.rollback()


# --- a dataset in use cannot be archived ------------------------------------


def archive(client: TestClient, dataset_id: str) -> Response:
    return client.post(f"/api/v1/datasets/{dataset_id}/archive")


def test_a_dataset_shown_by_charts_cannot_be_archived(
    client: TestClient, shop: dict[str, Any]
) -> None:
    refused = archive(client, shop["dataset_id"])

    assert refused.status_code == 409
    error = error_of(refused)
    assert error["code"] == "CONFLICT"
    assert error["details"] == [
        {"field": "chart", "message": "차트 ‘금액과 단가’"},
        {"field": "chart", "message": "차트 ‘단가 분포’"},
        {"field": "chart", "message": "차트 ‘월별 매출’"},
        {"field": "chart", "message": "차트 ‘지역별 매출’"},
    ]
    # Nothing changed: the dataset, its charts and their data are all there.
    assert client.get(f"/api/v1/datasets/{shop['dataset_id']}").status_code == 200
    assert client.get(f"{CHARTS}/{shop['charts'][0]}/data").status_code == 200


def test_a_chart_on_an_older_version_also_holds_the_dataset(client: TestClient) -> None:
    first = import_sales(client, SHOP_CSV, "shop.csv")
    saved(client, first["version"]["id"], BAR, "옛 버전 차트")
    newer = client.post(
        "/api/v1/datasets/import",
        files={"file": ("shop.csv", b"region,amount\n\xec\x9a\xb8\xec\x82\xb0,10\n", "text/csv")},
        data={"dataset_id": first["dataset"]["id"]},
    )
    assert newer.status_code == 201, newer.text

    refused = archive(client, first["dataset"]["id"])

    assert refused.status_code == 409
    assert error_of(refused)["details"] == [{"field": "chart", "message": "차트 ‘옛 버전 차트’"}]


def test_a_dataset_read_by_a_pipeline_cannot_be_archived(client: TestClient) -> None:
    source = import_sales(client)
    pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]), "매출 정리")

    refused = archive(client, source["dataset"]["id"])

    assert refused.status_code == 409
    assert error_of(refused)["details"] == [
        {"field": "pipeline", "message": "파이프라인 ‘매출 정리’"}
    ]

    # Once the pipeline no longer reads it (or is archived), the dataset can go.
    assert client.post(f"/api/v1/pipelines/{pipeline['id']}/archive").status_code == 204
    assert archive(client, source["dataset"]["id"]).status_code == 204


def test_only_the_current_revision_of_a_pipeline_counts(client: TestClient) -> None:
    old = import_sales(client)
    new = import_sales(client, b"order_id,region,amount,channel\n1,a,1,web\n", "other.csv")
    pipeline = create_pipeline(client, cleaning_graph(old["version"]["id"]))
    finished = run(client, pipeline["id"])
    assert finished["status"] == "succeeded"

    updated = client.put(
        f"/api/v1/pipelines/{pipeline['id']}",
        json={"graph": cleaning_graph(new["version"]["id"])},
    )
    assert updated.status_code == 200, updated.text

    # The old revision and its finished run still name the dataset: that is history.
    assert archive(client, old["dataset"]["id"]).status_code == 204
    assert client.get(f"/api/v1/pipeline-runs/{finished['id']}").json()["status"] == "succeeded"
    assert archive(client, new["dataset"]["id"]).status_code == 409


def test_a_dataset_being_read_by_a_run_cannot_be_archived(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = import_sales(client)
    new = import_sales(client, b"order_id,region,amount,channel\n1,a,1,web\n", "other.csv")
    pipeline = create_pipeline(client, cleaning_graph(old["version"]["id"]), "느린 정리")
    gate = Gate(monkeypatch)
    queued = start(client, pipeline["id"]).json()
    assert gate.entered.wait(30)
    try:
        # The pipeline now points elsewhere, but its run is still reading the old dataset.
        client.put(
            f"/api/v1/pipelines/{pipeline['id']}",
            json={"graph": cleaning_graph(new["version"]["id"])},
        )

        refused = archive(client, old["dataset"]["id"])

        assert refused.status_code == 409
        assert error_of(refused)["details"] == [
            {"field": "run", "message": "실행 중인 파이프라인 ‘느린 정리’"}
        ]
        busy = client.post(f"/api/v1/pipelines/{pipeline['id']}/archive")
        assert busy.status_code == 409
        assert error_of(busy)["code"] == "CONFLICT"
    finally:
        gate.release.set()
    assert wait_for_run(client, queued["id"])["status"] == "succeeded"

    assert archive(client, old["dataset"]["id"]).status_code == 204


def test_archiving_takes_a_dataset_out_of_use_and_deletes_nothing(
    client: TestClient, app: FastAPI
) -> None:
    body = import_sales(client, SHOP_CSV, "shop.csv")
    dataset_id, version_id = body["dataset"]["id"], body["version"]["id"]
    chart = saved(client, version_id, BAR)
    assert archive(client, dataset_id).status_code == 409
    assert client.delete(f"{CHARTS}/{chart['id']}").status_code == 204

    assert archive(client, dataset_id).status_code == 204

    # Gone from every place it could be used ...
    assert client.get(f"/api/v1/datasets/{dataset_id}").status_code == 404
    assert client.get("/api/v1/datasets").json()["total"] == 0
    assert client.get("/api/v1/sql/tables").json() == {"tables": []}
    denied = client.post(
        "/api/v1/sql/query", json={"sql": "SELECT * FROM shop", "query_id": new_id()}
    )
    assert denied.status_code == 422
    assert saved_status(client, version_id) == 422
    assert archive(client, dataset_id).status_code == 404
    # ... but nothing was deleted: the version, its table and the file remain.
    with session_of(app) as session:
        dataset = session.get(Dataset, dataset_id)
        version = session.get(DatasetVersion, version_id)
        assert dataset is not None
        assert dataset.archived_at is not None
        assert version is not None
        assert version.status == "ready"
        table = version.physical_table
        events = [
            row.event_type for row in session.query(AuditEvent).filter_by(target_id=dataset_id)
        ]
    assert app.state.analytics_store.count_rows(table) == 6
    assert "dataset.archived" in events
    assert client.get("/api/v1/health").json()["status"] == "ok"
    # The name is free again.
    again = import_sales(client, SHOP_CSV, "shop.csv")
    assert again["dataset"]["name"] == "shop"
    assert again["dataset"]["id"] != dataset_id


def saved_status(client: TestClient, version_id: str) -> int:
    return client.post(
        CHARTS, json={"name": "x", "dataset_version_id": version_id, "config": BAR}
    ).status_code


def test_archiving_a_pipeline_keeps_its_runs_and_results(client: TestClient, app: FastAPI) -> None:
    source = import_sales(client)
    pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]), "보관할 정리")
    finished = run(client, pipeline["id"])
    url = f"/api/v1/pipelines/{pipeline['id']}"

    assert client.post(f"{url}/archive").status_code == 204

    assert client.get(url).status_code == 404
    assert client.get("/api/v1/pipelines").json()["total"] == 0
    assert client.post(f"{url}/archive").status_code == 404
    assert client.post(f"{url}/run").status_code == 404
    # The run record and the dataset it produced are kept.
    assert client.get(f"/api/v1/pipeline-runs/{finished['id']}").json()["status"] == "succeeded"
    assert client.get(f"/api/v1/datasets/{finished['output_dataset_id']}").status_code == 200
    with session_of(app) as session:
        row = session.get(Pipeline, pipeline["id"])
        assert row is not None
        assert row.archived_at is not None
    # The name is free again.
    assert create_pipeline(client, cleaning_graph(source["version"]["id"]), "보관할 정리")["id"]


# --- persistence ------------------------------------------------------------


def test_dashboards_survive_a_restart_with_the_same_layout(settings: Settings) -> None:
    with boot(settings) as first:
        version_id = import_sales(first, SHOP_CSV, "shop.csv")["version"]["id"]
        charts = [saved(first, version_id, config)["id"] for config in (BAR, LINE, SCATTER)]
        dashboard = create(
            first,
            [
                widget(charts[0], 0, 0, 8, 5),
                widget(charts[1], 8, 0, 4, 5),
                widget(charts[2], 0, 5, 12, 6),
            ],
        ).json()
        data = [first.get(f"{CHARTS}/{chart_id}/data").json() for chart_id in charts]

    with boot(settings) as second:
        reopened = second.get(f"{DASHBOARDS}/{dashboard['id']}").json()

        assert reopened == dashboard
        assert placed(reopened) == [
            (charts[0], 0, 0, 8, 5),
            (charts[1], 8, 0, 4, 5),
            (charts[2], 0, 5, 12, 6),
        ]
        for chart_id, expected in zip(charts, data, strict=True):
            assert second.get(f"{CHARTS}/{chart_id}/data").json() == expected
        # The references still hold after the restart.
        assert second.delete(f"{CHARTS}/{charts[0]}").status_code == 409
