"""Shared dashboard filters and table widgets (T43)."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient

from app.domain.dashboard_filters import DashboardFilter, FilterSelection, conditions_for_chart
from tests.test_datasets_api import import_csv
from tests.test_source_versions import chart

SALES = (
    b"day,stamp,region,amount\n"
    b"2026-01-05,2026-01-05 09:00:00,A,10\n"
    b"2026-01-20,2026-01-20 18:30:00,B,20\n"
    b"2026-02-03,2026-02-03 08:00:00,A,30\n"
    b"2026-02-14,2026-02-14 23:59:00,C,40\n"
    b"2026-03-01,2026-03-01 00:00:00,B,50\n"
)
# Another dataset with a region column but no dates.
TARGETS = b"region,goal\nA,100\nB,200\nD,300\n"

BY_REGION = {"chart_type": "bar", "x": "region", "y": {"function": "sum", "column": "amount"}}
BY_MONTH = {
    "chart_type": "line",
    "x": "day",
    "time_bucket": "month",
    "y": {"function": "sum", "column": "amount"},
}
HISTOGRAM = {"chart_type": "histogram", "column": "amount", "bins": 5}
SCATTER = {"chart_type": "scatter", "x": "amount", "y": "amount"}
GOALS = {"chart_type": "bar", "x": "region", "y": {"function": "sum", "column": "goal"}}

FILTERS = [
    {"id": "period", "column": "day", "kind": "date_range", "label": "기간"},
    {"id": "region", "column": "region", "kind": "values"},
    {"id": "amount", "column": "amount", "kind": "number_range"},
]


def setup(client: TestClient) -> tuple[dict[str, Any], dict[str, str]]:
    sales = import_csv(client, SALES, "sales.csv")
    targets = import_csv(client, TARGETS, "targets.csv")
    ids = {
        "region": chart(client, sales["version"]["id"], BY_REGION, "지역별")["id"],
        "month": chart(client, sales["version"]["id"], BY_MONTH, "월별")["id"],
        "histogram": chart(client, sales["version"]["id"], HISTOGRAM, "분포")["id"],
        "scatter": chart(client, sales["version"]["id"], SCATTER, "점")["id"],
        "goals": chart(client, targets["version"]["id"], GOALS, "목표")["id"],
    }
    widgets = [
        {"chart_id": chart_id, "x": 0, "y": index * 4, "w": 6, "h": 4}
        for index, chart_id in enumerate(ids.values())
    ]
    widgets[0]["display"] = "table"
    response = client.post(
        "/api/v1/dashboards", json={"name": "월간", "widgets": widgets, "filters": FILTERS}
    )
    assert response.status_code == 201, response.text
    return response.json(), ids


def data(
    client: TestClient, board: dict[str, Any], chart_id: str, selections: list[dict[str, Any]]
) -> Any:
    response = client.post(
        f"/api/v1/dashboards/{board['id']}/charts/{chart_id}/data",
        json={"selections": selections},
    )
    assert response.status_code == 200, response.text
    return response.json()


def states(body: Any) -> dict[str, str]:
    return {item["filter_id"]: item["state"] for item in body["filters"]}


def test_filters_and_table_widgets_are_saved(client: TestClient) -> None:
    board, _ = setup(client)

    assert [item["id"] for item in board["filters"]] == ["period", "region", "amount"]
    assert board["filters"][0]["label"] == "기간"
    assert [widget["display"] for widget in board["widgets"]][:2] == ["table", "chart"]
    # Each chart says which columns its data has, to choose filters from.
    assert {"name": "day", "type": "date"} in board["widgets"][0]["chart"]["source"]["columns"]

    again = client.get(f"/api/v1/dashboards/{board['id']}").json()
    assert again["filters"] == board["filters"]

    cleared = client.put(f"/api/v1/dashboards/{board['id']}", json={"filters": []})
    assert cleared.json()["filters"] == []
    # Leaving widgets out keeps the layout (and its table display).
    assert cleared.json()["widgets"][0]["display"] == "table"


def test_a_filter_id_used_twice_is_refused(client: TestClient) -> None:
    board, _ = setup(client)
    twice = [FILTERS[0], {**FILTERS[1], "id": "period"}]

    response = client.put(f"/api/v1/dashboards/{board['id']}", json={"filters": twice})

    assert response.status_code == 422
    assert response.json()["error"]["details"][0]["field"] == "filters.1.id"


def test_nothing_chosen_draws_everything(client: TestClient) -> None:
    board, ids = setup(client)

    body = data(client, board, ids["region"], [])

    assert body["data"]["categories"] == ["B", "A", "C"]
    assert body["data"]["row_count"] == 5
    assert set(states(body).values()) == {"not_set"}


def test_a_date_range_and_values_narrow_a_chart(client: TestClient) -> None:
    board, ids = setup(client)
    selections: list[dict[str, Any]] = [
        {"filter_id": "period", "min": "2026-01-01", "max": "2026-02-10"},
        {"filter_id": "region", "values": ["A", "C"]},
    ]

    body = data(client, board, ids["region"], selections)

    # Rows on 01-05 (A, 10) and 02-03 (A, 30) remain.
    assert body["data"]["categories"] == ["A"]
    assert body["data"]["values"] == [40]
    assert body["data"]["row_count"] == 2
    assert states(body) == {"period": "applied", "region": "applied", "amount": "not_set"}

    by_month = data(client, board, ids["month"], selections)
    assert by_month["data"]["categories"] == ["2026-01", "2026-02"]
    assert by_month["data"]["values"] == [10, 30]


def test_number_ranges_narrow_histograms_and_scatter_plots(client: TestClient) -> None:
    board, ids = setup(client)
    selections: list[dict[str, Any]] = [{"filter_id": "amount", "min": 20, "max": 40}]

    histogram = data(client, board, ids["histogram"], selections)
    scatter = data(client, board, ids["scatter"], selections)

    assert sum(item["count"] for item in histogram["data"]["bins"]) == 3
    assert histogram["data"]["valid_rows"] == 3
    assert [x for x, _y in scatter["data"]["points"]] == [20, 30, 40]


def test_a_chart_without_the_column_is_drawn_unfiltered_and_says_why(client: TestClient) -> None:
    board, ids = setup(client)
    selections: list[dict[str, Any]] = [
        {"filter_id": "period", "min": "2026-02-01"},
        {"filter_id": "region", "values": ["A"]},
    ]

    body = data(client, board, ids["goals"], selections)

    # The region filter fits the targets data; the date filter has no column there.
    assert body["data"]["categories"] == ["A"]
    period = next(item for item in body["filters"] if item["filter_id"] == "period")
    assert period["state"] == "no_column"
    assert period["message"] == "이 차트의 데이터에는 ‘day’ 열이 없습니다."


def test_wrong_type_and_invalid_choices_are_reported(client: TestClient) -> None:
    board, ids = setup(client)
    client.put(
        f"/api/v1/dashboards/{board['id']}",
        json={"filters": [{"id": "r", "column": "region", "kind": "number_range"}, FILTERS[0]]},
    )

    body = data(
        client,
        board,
        ids["region"],
        [
            {"filter_id": "r", "min": 1},
            {"filter_id": "period", "min": "2026-03-01", "max": "2026-01-01"},
            {"filter_id": "unknown", "min": 1},
        ],
    )

    assert states(body) == {"r": "wrong_type", "period": "invalid"}
    assert body["data"]["row_count"] == 5


def test_a_chart_not_on_the_dashboard_is_not_found(client: TestClient) -> None:
    board, _ = setup(client)
    other = import_csv(client, TARGETS, "other.csv")
    stray = chart(client, other["version"]["id"], GOALS, "다른 차트")

    response = client.post(
        f"/api/v1/dashboards/{board['id']}/charts/{stray['id']}/data", json={"selections": []}
    )

    assert response.status_code == 404


def test_values_to_choose_come_from_every_chart_with_the_column(client: TestClient) -> None:
    board, _ = setup(client)

    response = client.get(f"/api/v1/dashboards/{board['id']}/filters/region/values")

    assert response.status_code == 200, response.text
    assert response.json() == {
        "filter_id": "region",
        "values": ["A", "B", "C", "D"],
        "truncated": False,
    }
    assert client.get(f"/api/v1/dashboards/{board['id']}/filters/period/values").status_code == 404


def test_a_date_range_compares_the_date_of_a_datetime_column() -> None:
    filters = [DashboardFilter(id="p", column="stamp", kind="date_range")]
    selections = [FilterSelection(filter_id="p", min="2026-01-20", max="2026-01-20")]

    conditions, statuses = conditions_for_chart(filters, selections, {"stamp": "datetime"})

    assert statuses[0].state == "applied"
    assert conditions[0].as_date is True
    assert str(conditions[0].low) == "2026-01-20"
