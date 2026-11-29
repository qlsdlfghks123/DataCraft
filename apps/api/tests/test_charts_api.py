"""Charts over HTTP: saving, validating against the dataset, data, and persistence."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.config import Settings
from app.db.models import AuditEvent, Chart
from app.db.types import new_id
from tests.test_pipelines import boot, import_sales, session_of

CHARTS = "/api/v1/charts"
PREVIEW = "/api/v1/charts/preview"
PHYSICAL_NAME = re.compile(r"ds_[0-9a-f]{32}")

SHOP_CSV = (
    "order_id,region,amount,price,sold_on,paid\n"
    "1,서울,1200,1.5,2026-01-03,true\n"
    "2,부산,800,2.5,2026-01-20,false\n"
    "3,,,,2026-02-01,\n"
    "4,서울,300,4.0,,true\n"
    "5,대구,-50,3.0,2027-03-09,true\n"
    "6,부산,450,2.0,2026-02-11,false\n"
).encode()

BAR: dict[str, Any] = {
    "chart_type": "bar",
    "x": "region",
    "y": {"function": "sum", "column": "amount"},
}
LINE: dict[str, Any] = {
    "chart_type": "line",
    "x": "sold_on",
    "y": {"function": "sum", "column": "amount"},
    "time_bucket": "month",
}
SCATTER: dict[str, Any] = {"chart_type": "scatter", "x": "amount", "y": "price"}
HISTOGRAM: dict[str, Any] = {"chart_type": "histogram", "column": "price", "bins": 5}


@pytest.fixture
def shop(client: TestClient) -> dict[str, Any]:
    """The imported dataset: ``{"dataset_id", "version_id"}``."""
    body = import_sales(client, SHOP_CSV, "shop.csv")
    return {"dataset_id": body["dataset"]["id"], "version_id": body["version"]["id"]}


def create(client: TestClient, version_id: str, config: dict[str, Any], name: str = "차트") -> Any:
    return client.post(
        CHARTS, json={"name": name, "dataset_version_id": version_id, "config": config}
    )


def saved(client: TestClient, version_id: str, config: dict[str, Any], name: str = "차트") -> Any:
    response = create(client, version_id, config, name)
    assert response.status_code == 201, response.text
    return response.json()


def preview(client: TestClient, version_id: str, config: dict[str, Any]) -> Response:
    return client.post(PREVIEW, json={"dataset_version_id": version_id, "config": config})


def error_of(response: Response) -> dict[str, Any]:
    error: dict[str, Any] = response.json()["error"]
    return error


# --- saving -----------------------------------------------------------------


def test_create_get_and_list(client: TestClient, shop: dict[str, Any]) -> None:
    response = create(client, shop["version_id"], BAR, "  지역별 매출  ")

    assert response.status_code == 201, response.text
    chart = response.json()
    assert set(chart) == {
        "id",
        "name",
        "chart_type",
        "config",
        "source",
        "created_at",
        "updated_at",
    }
    assert (chart["name"], chart["chart_type"]) == ("지역별 매출", "bar")
    # Defaults are filled in, so a stored chart is fully explicit.
    assert chart["config"] == {**BAR, "time_bucket": "none", "sort": "value_desc", "limit": 20}
    source = {key: value for key, value in chart["source"].items() if key != "columns"}
    assert source == {
        "dataset_id": shop["dataset_id"],
        "dataset_name": "shop",
        "version_id": shop["version_id"],
        "version_number": 1,
        "row_count": 6,
        "latest_version_id": shop["version_id"],
        "latest_version_number": 1,
    }
    assert chart["source"]["columns"][0] == {"name": "order_id", "type": "integer"}
    assert client.get(f"{CHARTS}/{chart['id']}").json() == chart
    listing = client.get(CHARTS).json()
    assert (listing["total"], listing["offset"]) == (1, 0)
    assert listing["items"] == [chart]
    assert not PHYSICAL_NAME.search(response.text)


def test_every_chart_type_can_be_saved(client: TestClient, shop: dict[str, Any]) -> None:
    for index, config in enumerate((BAR, LINE, SCATTER, HISTOGRAM)):
        chart = saved(client, shop["version_id"], config, f"차트 {index}")
        assert chart["chart_type"] == config["chart_type"]

    listing = client.get(CHARTS).json()
    assert listing["total"] == 4
    assert {item["chart_type"] for item in listing["items"]} == {
        "bar",
        "line",
        "scatter",
        "histogram",
    }
    assert client.get(CHARTS, params={"limit": 1, "offset": 3}).json()["total"] == 4
    assert len(client.get(CHARTS, params={"limit": 1, "offset": 3}).json()["items"]) == 1


def test_names_may_repeat_but_not_be_blank(client: TestClient, shop: dict[str, Any]) -> None:
    saved(client, shop["version_id"], BAR, "같은 이름")
    saved(client, shop["version_id"], HISTOGRAM, "같은 이름")

    for name in ("", "   ", "a" * 201, "줄\n바꿈"):
        response = create(client, shop["version_id"], BAR, name)
        assert response.status_code == 422, name
        assert error_of(response)["code"] == "VALIDATION_ERROR"


@pytest.mark.parametrize(
    ("config", "field"),
    [
        ({**BAR, "x": "nope"}, "config.x"),
        ({**BAR, "y": {"function": "sum", "column": "region"}}, "config.y.column"),
        ({**BAR, "y": {"function": "mean"}}, "config.y.column"),
        ({**BAR, "time_bucket": "month"}, "config.time_bucket"),
        ({**LINE, "x": "region", "time_bucket": "none"}, "config.x"),
        ({**SCATTER, "y": "sold_on"}, "config.y"),
        ({**HISTOGRAM, "column": "paid"}, "config.column"),
    ],
)
def test_a_configuration_must_fit_the_dataset(
    client: TestClient, shop: dict[str, Any], config: dict[str, Any], field: str
) -> None:
    for response in (
        create(client, shop["version_id"], config),
        preview(client, shop["version_id"], config),
    ):
        assert response.status_code == 422
        error = error_of(response)
        assert error["code"] == "VALIDATION_ERROR"
        assert [detail["field"] for detail in error["details"]] == [field]
    assert client.get(CHARTS).json()["total"] == 0


@pytest.mark.parametrize(
    "config",
    [
        {"chart_type": "pie", "x": "region"},
        {**BAR, "sql": "SELECT 1"},
        {**BAR, "limit": 100_000},
        {**BAR, "y": {"function": "sum", "column": "amount", "expression": "amount * 2"}},
        {**HISTOGRAM, "bins": 0},
        {**SCATTER, "max_points": 1_000_000},
        {"chart_type": "bar"},
        "SELECT 1",
        None,
    ],
)
def test_configurations_outside_the_schema_are_rejected(
    client: TestClient, shop: dict[str, Any], config: Any
) -> None:
    for response in (
        create(client, shop["version_id"], config),
        preview(client, shop["version_id"], config),
    ):
        assert response.status_code == 422
        assert error_of(response)["code"] == "VALIDATION_ERROR"


def test_a_chart_needs_a_published_version_of_an_active_dataset(
    client: TestClient, app: FastAPI, shop: dict[str, Any]
) -> None:
    unknown = create(client, new_id(), BAR)
    assert unknown.status_code == 422
    assert error_of(unknown)["details"][0]["field"] == "dataset_version_id"
    assert create(client, "not-a-uuid", BAR).status_code == 422

    with session_of(app) as session:
        session.execute(text("UPDATE dataset SET archived_at = '2026-01-01T00:00:00+00:00'"))
        session.commit()

    assert create(client, shop["version_id"], BAR).status_code == 422
    assert preview(client, shop["version_id"], BAR).status_code == 422


# --- data -------------------------------------------------------------------


def test_bar_data(client: TestClient, shop: dict[str, Any]) -> None:
    response = preview(client, shop["version_id"], BAR)

    assert response.status_code == 200, response.text
    assert response.json() == {
        "kind": "series",
        "categories": ["서울", "부산", "대구", None],
        "values": [1500.0, 1250.0, -50.0, None],
        # Integer sums are exact (ADR-017); these fit a float, so nothing is approximate.
        "exact_values": ["1500", "1250", "-50", None],
        "approximate": False,
        "total_groups": 4,
        "truncated": False,
        "excluded_rows": 0,
        "row_count": 6,
    }
    assert not PHYSICAL_NAME.search(response.text)


def test_bar_data_is_cut_at_its_limit_and_says_so(client: TestClient, shop: dict[str, Any]) -> None:
    data = preview(
        client, shop["version_id"], {**BAR, "y": {"function": "count"}, "sort": "x_asc", "limit": 2}
    ).json()

    assert (data["categories"], data["values"]) == (["대구", "부산"], [1.0, 2.0])
    assert (data["total_groups"], data["truncated"]) == (4, True)


def test_line_data_is_ordered_and_leaves_out_rows_without_an_x(
    client: TestClient, shop: dict[str, Any]
) -> None:
    data = preview(client, shop["version_id"], LINE).json()

    assert data == {
        "kind": "series",
        "categories": ["2026-01", "2026-02", "2027-03"],
        "values": [2000.0, 450.0, -50.0],
        "exact_values": ["2000", "450", "-50"],
        "approximate": False,
        "total_groups": 3,
        "truncated": False,
        "excluded_rows": 1,
        "row_count": 6,
    }

    by_day = preview(
        client,
        shop["version_id"],
        {"chart_type": "line", "x": "sold_on", "y": {"function": "count"}, "limit": 2},
    ).json()
    assert by_day["categories"] == ["2026-01-03", "2026-01-20"]
    assert (by_day["total_groups"], by_day["truncated"]) == (5, True)


def test_scatter_data(client: TestClient, shop: dict[str, Any]) -> None:
    data = preview(client, shop["version_id"], SCATTER).json()

    assert data == {
        "kind": "points",
        "points": [[1200.0, 1.5], [800.0, 2.5], [300.0, 4.0], [-50.0, 3.0], [450.0, 2.0]],
        # The integer column has exact text; the float column needs none.
        "exact_points": [
            ["1200", None],
            ["800", None],
            ["300", None],
            ["-50", None],
            ["450", None],
        ],
        "approximate": False,
        "valid_rows": 5,
        "sampled": False,
        "row_count": 6,
    }


def test_scatter_data_is_sampled_above_its_cap(client: TestClient) -> None:
    lines = ["x,y", *(f"{index},{index * 2}" for index in range(500))]
    body = import_sales(client, ("\n".join(lines) + "\n").encode(), "many.csv")

    data = preview(
        client,
        body["version"]["id"],
        {"chart_type": "scatter", "x": "x", "y": "y", "max_points": 50},
    ).json()

    assert data["points"] == [[float(x), float(x * 2)] for x in range(0, 500, 10)]
    assert (data["valid_rows"], data["sampled"], data["row_count"]) == (500, True, 500)


def test_histogram_data(client: TestClient, shop: dict[str, Any]) -> None:
    data = preview(client, shop["version_id"], HISTOGRAM).json()

    assert data["kind"] == "bins"
    assert [bin_["count"] for bin_ in data["bins"]] == [1, 1, 1, 1, 1]
    assert [bin_["start"] for bin_ in data["bins"]] == pytest.approx([1.5, 2.0, 2.5, 3.0, 3.5])
    assert data["bins"][-1]["end"] == 4.0
    assert (data["valid_rows"], data["row_count"]) == (5, 6)


def test_saved_chart_data_matches_its_preview(client: TestClient, shop: dict[str, Any]) -> None:
    for config in (BAR, LINE, SCATTER, HISTOGRAM):
        chart = saved(client, shop["version_id"], config)

        data = client.get(f"{CHARTS}/{chart['id']}/data")

        assert data.status_code == 200, data.text
        assert data.json() == preview(client, shop["version_id"], config).json()


def test_data_is_computed_within_the_query_time_limit(
    client: TestClient, shop: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.db.analytics_store import AnalyticsStore, QueryInterrupted

    def too_slow(*_args: Any, **_kwargs: Any) -> Any:
        raise QueryInterrupted(timed_out=True)

    monkeypatch.setattr(AnalyticsStore, "_run_bounded", too_slow)

    response = preview(client, shop["version_id"], BAR)

    assert response.status_code == 408
    assert error_of(response)["code"] == "RESOURCE_LIMIT"
    assert "15초" in error_of(response)["message"]


# --- changing and deleting --------------------------------------------------


def test_update_changes_only_what_is_sent(client: TestClient, shop: dict[str, Any]) -> None:
    chart = saved(client, shop["version_id"], BAR, "처음 이름")
    url = f"{CHARTS}/{chart['id']}"

    renamed = client.put(url, json={"name": "새 이름"}).json()
    assert (renamed["name"], renamed["config"]) == ("새 이름", chart["config"])

    retyped = client.put(url, json={"config": HISTOGRAM}).json()
    assert (retyped["name"], retyped["chart_type"]) == ("새 이름", "histogram")
    assert retyped["config"] == {"chart_type": "histogram", "column": "price", "bins": 5}
    assert retyped["updated_at"] >= chart["updated_at"]
    assert client.get(f"{url}/data").json()["kind"] == "bins"

    bad = client.put(url, json={"config": {**HISTOGRAM, "column": "region"}})
    assert bad.status_code == 422
    # A refused change leaves the chart as it was.
    assert client.get(url).json() == retyped


def test_a_chart_stays_on_its_version_until_it_is_moved(
    client: TestClient, shop: dict[str, Any]
) -> None:
    chart = saved(client, shop["version_id"], BAR)
    newer = client.post(
        "/api/v1/datasets/import",
        files={"file": ("shop.csv", b"region,amount\n\xec\x9a\xb8\xec\x82\xb0,10\n", "text/csv")},
        data={"dataset_id": shop["dataset_id"]},
    )
    assert newer.status_code == 201, newer.text
    newer_id = newer.json()["version"]["id"]
    url = f"{CHARTS}/{chart['id']}"

    unchanged = client.get(url).json()
    assert unchanged["source"]["version_number"] == 1
    assert unchanged["source"]["latest_version_number"] == 2
    assert unchanged["source"]["latest_version_id"] == newer_id
    assert client.get(f"{url}/data").json()["categories"][0] == "서울"

    moved = client.put(url, json={"dataset_version_id": newer_id}).json()
    assert (moved["source"]["version_number"], moved["source"]["row_count"]) == (2, 1)
    assert client.get(f"{url}/data").json()["categories"] == ["울산"]

    # The stored settings must fit the version the chart is moved to.
    scatter = saved(client, shop["version_id"], SCATTER)
    refused = client.put(f"{CHARTS}/{scatter['id']}", json={"dataset_version_id": newer_id})
    assert refused.status_code == 422
    assert error_of(refused)["details"][0]["field"] == "config.y"
    assert client.get(f"{CHARTS}/{scatter['id']}").json()["source"]["version_number"] == 1


def test_delete(client: TestClient, app: FastAPI, shop: dict[str, Any]) -> None:
    chart = saved(client, shop["version_id"], BAR)
    url = f"{CHARTS}/{chart['id']}"

    assert client.delete(url).status_code == 204

    assert client.get(url).status_code == 404
    assert client.get(f"{url}/data").status_code == 404
    assert client.delete(url).status_code == 404
    assert client.get(CHARTS).json()["total"] == 0
    # The dataset is untouched.
    assert client.get(f"/api/v1/datasets/{shop['dataset_id']}").status_code == 200
    with session_of(app) as session:
        events = [
            row.event_type
            for row in session.query(AuditEvent).filter_by(target_id=chart["id"]).all()
        ]
    assert sorted(events) == ["chart.created", "chart.deleted"]


def test_unknown_and_malformed_ids(client: TestClient) -> None:
    missing = f"{CHARTS}/{new_id()}"
    assert client.get(missing).status_code == 404
    assert error_of(client.get(missing))["code"] == "NOT_FOUND"
    assert client.get(f"{missing}/data").status_code == 404
    assert client.put(missing, json={"name": "x"}).status_code == 404
    assert client.get(f"{CHARTS}/not-a-uuid").status_code == 422
    assert client.put(missing, json={"name": "x", "owner": "me"}).status_code == 422


def test_changes_need_the_apps_own_origin(client: TestClient, shop: dict[str, Any]) -> None:
    chart = saved(client, shop["version_id"], BAR)
    foreign = {"Origin": "http://evil.example"}
    body = {"name": "x", "dataset_version_id": shop["version_id"], "config": BAR}

    assert client.post(CHARTS, json=body, headers=foreign).status_code == 403
    assert client.post(PREVIEW, json=body, headers=foreign).status_code == 403
    assert (
        client.put(f"{CHARTS}/{chart['id']}", json={"name": "x"}, headers=foreign).status_code
        == 403
    )
    assert client.delete(f"{CHARTS}/{chart['id']}", headers=foreign).status_code == 403
    assert client.get(f"{CHARTS}/{chart['id']}").json()["name"] == "차트"


# --- integrity and persistence ----------------------------------------------


def test_the_catalog_keeps_a_charted_version(
    client: TestClient, app: FastAPI, shop: dict[str, Any]
) -> None:
    saved(client, shop["version_id"], BAR)

    with session_of(app) as session, pytest.raises(IntegrityError):
        # Remove the immutability triggers' subject directly: the foreign key still refuses.
        session.execute(text("DELETE FROM dataset_version"))
    with session_of(app) as session:
        for statement in (
            "UPDATE chart SET chart_type = 'pie'",
            "UPDATE chart SET name = '   '",
        ):
            with pytest.raises(IntegrityError):
                session.execute(text(statement))
            session.rollback()


def test_an_unreadable_stored_configuration_is_reported_not_guessed(
    client: TestClient, app: FastAPI, shop: dict[str, Any]
) -> None:
    chart = saved(client, shop["version_id"], BAR)
    with session_of(app) as session:
        row = session.get(Chart, chart["id"])
        assert row is not None
        row.config_json = {"schema_version": 99, "config": {"chart_type": "bar"}}
        session.commit()

    response = client.get(f"{CHARTS}/{chart['id']}")

    assert response.status_code == 500
    assert error_of(response)["code"] == "INTERNAL_ERROR"


def test_charts_survive_a_restart_with_the_same_settings_and_data(settings: Settings) -> None:
    with boot(settings) as first:
        version_id = import_sales(first, SHOP_CSV, "shop.csv")["version"]["id"]
        charts = [
            saved(first, version_id, config, f"차트 {index}")
            for index, config in enumerate((BAR, LINE, SCATTER, HISTOGRAM))
        ]
        data = [first.get(f"{CHARTS}/{chart['id']}/data").json() for chart in charts]

    with boot(settings) as second:
        for chart, expected in zip(charts, data, strict=True):
            assert second.get(f"{CHARTS}/{chart['id']}").json() == chart
            assert second.get(f"{CHARTS}/{chart['id']}/data").json() == expected
        assert second.get(CHARTS).json()["total"] == 4


def test_an_existing_catalog_gains_charts_on_upgrade(tmp_path: Path) -> None:
    """A stack that was running the previous release keeps its data and can save charts."""
    from app.db.sqlite import METADATA_FILENAME, create_sqlite_engine, downgrade

    settings = Settings(storage_dir=tmp_path / "storage")
    with boot(settings) as before:
        version_id = import_sales(before, SHOP_CSV, "shop.csv")["version"]["id"]
    engine = create_sqlite_engine(settings.storage_dir / METADATA_FILENAME)
    try:
        downgrade(engine, "0002")
    finally:
        engine.dispose()

    with boot(settings) as after:
        chart = saved(after, version_id, BAR)

        assert after.get(f"{CHARTS}/{chart['id']}/data").json()["categories"][0] == "서울"
    assert list((settings.storage_dir / "backups").glob("metadata-pre-*.sqlite"))
