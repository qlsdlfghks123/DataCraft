"""Newer input versions (T40): source versions of a pipeline and charts of a dashboard."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.db.types import new_id
from tests.test_datasets_api import import_csv
from tests.test_pipeline_guidance import edge, graph, source
from tests.test_pipelines import create_pipeline, session_of, start, wait_for_run

V1 = b"order_id,region,amount\n1,A,10\n2,B,20\n"
# A later month: one column more, same columns otherwise.
V2 = b"order_id,region,amount,channel\n3,A,30,web\n4,C,40,store\n"
# Amount became text: a chart summing it no longer fits.
V3_TEXT_AMOUNT = b"order_id,region,amount\n5,A,many\n"


def output(node_id: str = "out", name: str = "결과") -> dict[str, Any]:
    return {"id": node_id, "type": "output", "params": {"dataset_name": name}}


def versions_of(client: TestClient, pipeline_id: str, document: dict[str, Any]) -> list[Any]:
    response = client.post(
        f"/api/v1/pipelines/{pipeline_id}/source-versions", json={"graph": document}
    )
    assert response.status_code == 200, response.text
    items: list[Any] = response.json()["items"]
    return items


def test_a_source_on_the_latest_version_is_current(client: TestClient) -> None:
    first = import_csv(client, V1, "sales.csv")
    document = graph([source("src", first["version"]["id"]), output()], [edge("src", "out")])
    pipeline = create_pipeline(client, document)

    [item] = versions_of(client, pipeline["id"], document)

    assert item == {
        "node_id": "src",
        "version_id": first["version"]["id"],
        "state": "current",
        "dataset_id": first["dataset"]["id"],
        "dataset_name": first["dataset"]["name"],
        "version_number": 1,
        "latest_version_id": first["version"]["id"],
        "latest_version_number": 1,
        "column_changes": [],
    }


def test_a_newer_version_is_reported_with_its_column_changes(client: TestClient) -> None:
    first = import_csv(client, V1, "sales.csv")
    second = import_csv(client, V2, "sales.csv", dataset_id=first["dataset"]["id"])
    document = graph([source("src", first["version"]["id"]), output()], [edge("src", "out")])
    pipeline = create_pipeline(client, document)

    [item] = versions_of(client, pipeline["id"], document)

    assert item["state"] == "outdated"
    assert item["version_number"] == 1
    assert item["latest_version_id"] == second["version"]["id"]
    assert item["latest_version_number"] == 2
    assert item["column_changes"] == [
        {"name": "channel", "change": "added", "before_type": None, "after_type": "string"}
    ]


def test_removed_and_retyped_columns_come_first(client: TestClient) -> None:
    first = import_csv(client, b"a,b,c\n1,2,3\n", "t.csv")
    import_csv(client, b"a,c,d\nx,3,4\n", "t.csv", dataset_id=first["dataset"]["id"])
    document = graph([source("src", first["version"]["id"]), output()], [edge("src", "out")])
    pipeline = create_pipeline(client, document)

    [item] = versions_of(client, pipeline["id"], document)

    assert [(c["name"], c["change"]) for c in item["column_changes"]] == [
        ("b", "removed"),
        ("a", "type_changed"),
        ("d", "added"),
    ]
    assert item["column_changes"][1]["before_type"] == "integer"
    assert item["column_changes"][1]["after_type"] == "string"


def test_unset_unknown_and_archived_sources(client: TestClient, app: FastAPI) -> None:
    kept = import_csv(client, V1, "kept.csv")
    archived = import_csv(client, V1, "old.csv")
    unknown = new_id()
    document = graph(
        [
            source("empty", None),
            source("gone", unknown),
            source("archived", archived["version"]["id"]),
            source("kept", kept["version"]["id"]),
        ],
        [],
    )
    pipeline = create_pipeline(client, document)
    with session_of(app) as session:
        session.execute(
            text("UPDATE dataset SET archived_at = '2026-01-01T00:00:00+00:00' WHERE id = :id"),
            {"id": archived["dataset"]["id"]},
        )
        session.commit()

    items = {item["node_id"]: item for item in versions_of(client, pipeline["id"], document)}

    assert [item["node_id"] for item in versions_of(client, pipeline["id"], document)] == [
        "empty",
        "gone",
        "archived",
        "kept",
    ]
    assert items["empty"]["state"] == "unset"
    assert items["gone"] == {
        "node_id": "gone",
        "version_id": unknown,
        "state": "unavailable",
        "dataset_id": None,
        "dataset_name": None,
        "version_number": None,
        "latest_version_id": None,
        "latest_version_number": None,
        "column_changes": [],
    }
    # The name still shows which dataset an archived source read.
    assert items["archived"]["state"] == "unavailable"
    assert items["archived"]["dataset_name"] == archived["dataset"]["name"]
    assert items["kept"]["state"] == "current"


def test_source_versions_need_an_existing_pipeline(client: TestClient) -> None:
    response = client.post(
        f"/api/v1/pipelines/{new_id()}/source-versions", json={"graph": graph([], [])}
    )
    assert response.status_code == 404


def test_moving_to_the_latest_version_and_running_publishes_a_new_result_version(
    client: TestClient,
) -> None:
    # The monthly flow: same pipeline, new month uploaded as a new version.
    first = import_csv(client, V1, "sales.csv")
    document = graph([source("src", first["version"]["id"]), output()], [edge("src", "out")])
    pipeline = create_pipeline(client, document)
    first_run = wait_for_run(client, start(client, pipeline["id"]).json()["id"])
    second = import_csv(client, V2, "sales.csv", dataset_id=first["dataset"]["id"])

    [item] = versions_of(client, pipeline["id"], document)
    moved = graph([source("src", item["latest_version_id"]), output()], [edge("src", "out")])
    saved = client.put(f"/api/v1/pipelines/{pipeline['id']}", json={"graph": moved})
    assert saved.status_code == 200, saved.text
    second_run = wait_for_run(client, start(client, pipeline["id"]).json()["id"])

    assert first_run["status"] == second_run["status"] == "succeeded"
    assert second_run["inputs"][0]["dataset_version_id"] == second["version"]["id"]
    assert second_run["output_dataset_id"] == first_run["output_dataset_id"]
    assert second_run["output_version_id"] != first_run["output_version_id"]
    assert versions_of(client, pipeline["id"], moved)[0]["state"] == "current"


# --- charts of a dashboard ---------------------------------------------------

BAR = {"chart_type": "bar", "x": "region", "y": {"function": "sum", "column": "amount"}}
CHANNEL_BAR = {"chart_type": "bar", "x": "channel", "y": {"function": "count"}}


def chart(client: TestClient, version_id: str, config: dict[str, Any], name: str) -> Any:
    response = client.post(
        "/api/v1/charts", json={"name": name, "dataset_version_id": version_id, "config": config}
    )
    assert response.status_code == 201, response.text
    return response.json()


def dashboard(client: TestClient, chart_ids: list[str]) -> Any:
    widgets = [
        {"chart_id": chart_id, "x": 0, "y": index * 4, "w": 6, "h": 4}
        for index, chart_id in enumerate(chart_ids)
    ]
    response = client.post("/api/v1/dashboards", json={"name": "월간", "widgets": widgets})
    assert response.status_code == 201, response.text
    return response.json()


def use_latest(client: TestClient, dashboard_id: str) -> Any:
    response = client.post(f"/api/v1/dashboards/{dashboard_id}/use-latest-versions")
    assert response.status_code == 200, response.text
    return response.json()


def test_charts_that_fit_move_to_the_latest_version(client: TestClient) -> None:
    sales = import_csv(client, V1, "sales.csv")
    other = import_csv(client, V2, "other.csv")
    old = chart(client, sales["version"]["id"], BAR, "지역별")
    current = chart(client, other["version"]["id"], CHANNEL_BAR, "채널별")
    board = dashboard(client, [old["id"], current["id"], old["id"]])
    newer = import_csv(client, V2, "sales.csv", dataset_id=sales["dataset"]["id"])

    body = use_latest(client, board["id"])

    assert body["updated_chart_ids"] == [old["id"]]
    assert body["skipped"] == []
    sources = [widget["chart"]["source"] for widget in body["dashboard"]["widgets"]]
    assert [s["version_id"] for s in sources] == [
        newer["version"]["id"],
        other["version"]["id"],
        newer["version"]["id"],
    ]
    # The chart itself moved: it reads the new version everywhere.
    again = client.get(f"/api/v1/charts/{old['id']}").json()
    assert again["source"]["version_number"] == 2
    # A second call has nothing left to do.
    assert use_latest(client, board["id"])["updated_chart_ids"] == []


def test_a_chart_the_latest_version_does_not_fit_stays_and_says_why(
    client: TestClient,
) -> None:
    sales = import_csv(client, V1, "sales.csv")
    old = chart(client, sales["version"]["id"], BAR, "지역별 합계")
    board = dashboard(client, [old["id"]])
    import_csv(client, V3_TEXT_AMOUNT, "sales.csv", dataset_id=sales["dataset"]["id"])

    body = use_latest(client, board["id"])

    assert body["updated_chart_ids"] == []
    [skipped] = body["skipped"]
    assert skipped["chart_id"] == old["id"]
    assert skipped["chart_name"] == "지역별 합계"
    assert skipped["message"] == "최신 버전의 열이 차트 설정과 맞지 않습니다."
    assert skipped["details"]
    assert skipped["details"][0]["field"]
    assert body["dashboard"]["widgets"][0]["chart"]["source"]["version_number"] == 1


def test_use_latest_versions_needs_an_existing_dashboard(client: TestClient) -> None:
    response = client.post(f"/api/v1/dashboards/{new_id()}/use-latest-versions")
    assert response.status_code == 404
