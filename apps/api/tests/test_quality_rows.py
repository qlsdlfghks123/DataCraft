"""Rows behind a quality finding (T31): exactly the rows the report counted."""

from __future__ import annotations

import io
from typing import Any

import polars as pl
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.db.analytics_store import AnalyticsStore, QueryInterrupted

# Row 12 repeats row 11; "N/A" keeps qty as text; amount 100 is an IQR outlier;
# memo has blank text (a space) and an empty value.
REFERENCE_CSV = (
    "order_id,region,amount,qty,price,memo\n"
    "1,서울,1,1,1.5,a\n"
    "2,부산,2,2,2.5, \n"
    "3,서울,3,3,,a\n"
    "4,대구,4,N/A,4.0,a\n"
    "5,부산,5,5,2.0,\n"
    "6,서울,6,6,3.0,a\n"
    "7,부산,7,7,3.0,a\n"
    "8,대구,8,8,1.0,a\n"
    "9,서울,9,9,2.0,a\n"
    "10,부산,100,10,2.0,a\n"
    "11,,,11,,b\n"
    "11,,,11,,b\n"
).encode()


def import_reference(client: TestClient) -> dict[str, Any]:
    response = client.post(
        "/api/v1/datasets/import",
        files={"file": ("reference.csv", REFERENCE_CSV, "text/csv")},
        data={"duplicate": "allow"},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def run_report(client: TestClient) -> dict[str, Any]:
    version_id = import_reference(client)["version"]["id"]
    response = client.post("/api/v1/quality-reports", json={"dataset_version_id": version_id})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def rows_of(
    client: TestClient, report_id: str, code: str, column: str | None = None, **query: Any
) -> dict[str, Any]:
    params = {"code": code, **query}
    if column is not None:
        params["column"] = column
    response = client.get(f"/api/v1/quality-reports/{report_id}/rows", params=params)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def finding(report: dict[str, Any], code: str, column: str | None) -> dict[str, Any]:
    found: list[dict[str, Any]] = [
        f for f in report["findings"] if f["code"] == code and f["column"] == column
    ]
    assert len(found) == 1
    return found[0]


@pytest.mark.parametrize(
    ("code", "column", "rows", "values"),
    [
        # 3 of 12 prices are empty (rows 3, 11 and 12).
        ("MISSING_VALUES", "price", [3, 11, 12], [None, None, None]),
        # "N/A" keeps qty as text.
        ("MIXED_TYPES", "qty", [4], ["N/A"]),
        # 100 is outside the IQR fences -3.5 ~ 14.5.
        ("OUTLIERS", "amount", [10], [100]),
        # Row 12 repeats row 11.
        ("DUPLICATE_ROWS", None, [12], None),
        # A single space is blank text, an empty cell is an empty value.
        ("BLANK_TEXT", "memo", [2], [" "]),
    ],
)
def test_rows_behind_a_finding_are_exactly_the_counted_rows(
    client: TestClient,
    code: str,
    column: str | None,
    rows: list[int],
    values: list[Any] | None,
) -> None:
    report = run_report(client)
    counted = finding(report, code, column)

    body = rows_of(client, report["id"], code, column)

    assert (body["report_id"], body["code"], body["column"]) == (report["id"], code, column)
    assert body["total"] == counted["count"] == len(rows)
    assert body["row_numbers"] == rows
    names = [item["name"] for item in body["columns"]]
    assert names == ["order_id", "region", "amount", "qty", "price", "memo"]
    assert [row[0] for row in body["rows"]] == [
        number if number != 12 else 11 for number in rows
    ]  # order_id: 1-based like the row number, and row 12 repeats order 11
    if values is not None and column is not None:
        assert [row[names.index(column)] for row in body["rows"]] == values


def test_rows_are_limited_and_counted(client: TestClient, app: FastAPI) -> None:
    report = run_report(client)

    first = rows_of(client, report["id"], "MISSING_VALUES", "price", limit=2)
    assert (first["total"], first["limit"], first["row_numbers"]) == (3, 2, [3, 11])

    app.state.settings.preview_max_rows = 1
    capped = rows_of(client, report["id"], "MISSING_VALUES", "price", limit=50)
    assert (capped["limit"], capped["row_numbers"]) == (1, [3])


def test_only_findings_of_the_report_can_be_asked_for(client: TestClient) -> None:
    report = run_report(client)
    path = f"/api/v1/quality-reports/{report['id']}/rows"

    # amount has empty values but region has a finding of another kind.
    assert client.get(path, params={"code": "OUTLIERS", "column": "price"}).status_code == 404
    assert client.get(path, params={"code": "MISSING_VALUES", "column": "nope"}).status_code == 404
    assert client.get(path, params={"code": "DUPLICATE_ROWS", "column": "price"}).status_code == 404
    assert client.get(path, params={"code": "NOT_A_CODE"}).status_code == 422
    assert client.get(path).status_code == 422
    unknown = "/api/v1/quality-reports/00000000-0000-0000-0000-000000000000/rows"
    assert client.get(unknown, params={"code": "DUPLICATE_ROWS"}).status_code == 404


def test_a_column_of_one_value_has_no_rows_to_pick(client: TestClient) -> None:
    content = b"kind,amount\na,1\na,2\na,3\na,4\n"
    response = client.post(
        "/api/v1/datasets/import", files={"file": ("same.csv", content, "text/csv")}
    )
    assert response.status_code == 201, response.text
    version_id = response.json()["version"]["id"]
    report = client.post("/api/v1/quality-reports", json={"dataset_version_id": version_id}).json()
    assert finding(report, "CONSTANT_COLUMN", "kind")["count"] == 4

    refused = client.get(
        f"/api/v1/quality-reports/{report['id']}/rows",
        params={"code": "CONSTANT_COLUMN", "column": "kind"},
    )

    assert refused.status_code == 422
    assert "값이 모두 같은 열" in refused.json()["error"]["message"]


def test_rows_of_an_archived_dataset_are_not_shown(client: TestClient) -> None:
    report = run_report(client)
    assert client.post(f"/api/v1/datasets/{report['dataset_id']}/archive").status_code == 204

    response = client.get(
        f"/api/v1/quality-reports/{report['id']}/rows", params={"code": "DUPLICATE_ROWS"}
    )

    assert response.status_code == 404


def test_finding_rows_stop_at_the_time_limit(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = run_report(client)
    seen: dict[str, float] = {}

    def too_slow(
        self: AnalyticsStore, *args: object, timeout_seconds: float, **kwargs: object
    ) -> None:
        seen["timeout"] = timeout_seconds
        raise QueryInterrupted(timed_out=True)

    monkeypatch.setattr(AnalyticsStore, "finding_rows", too_slow)
    response = client.get(
        f"/api/v1/quality-reports/{report['id']}/rows", params={"code": "DUPLICATE_ROWS"}
    )

    assert response.status_code == 408
    assert response.json()["error"]["code"] == "RESOURCE_LIMIT"
    # The SQL Studio time limit, like other answers the user waits for.
    assert seen["timeout"] == 15.0


def test_quoted_column_names_and_markup_are_plain_values(client: TestClient) -> None:
    content = b'id,"a ""b"" <c>"\n1,\n2,x\n3,\n'
    response = client.post(
        "/api/v1/datasets/import", files={"file": ("odd.csv", content, "text/csv")}
    )
    assert response.status_code == 201, response.text
    body = response.json()
    report = client.post(
        "/api/v1/quality-reports", json={"dataset_version_id": body["version"]["id"]}
    ).json()
    column = body["version"]["columns"][1]["name"]

    rows = rows_of(client, report["id"], "MISSING_VALUES", column)

    assert rows["row_numbers"] == [1, 3]
    assert [row[0] for row in rows["rows"]] == [1, 3]


def test_showing_rows_stores_and_logs_nothing(
    client: TestClient, app: FastAPI, caplog: pytest.LogCaptureFixture
) -> None:
    report = run_report(client)
    tables = app.state.analytics_store.list_tables()
    caplog.clear()

    rows_of(client, report["id"], "MIXED_TYPES", "qty")

    assert app.state.analytics_store.list_tables() == tables
    assert "N/A" not in caplog.text


def test_rows_with_nan_and_infinity(client: TestClient) -> None:
    buffer = io.BytesIO()
    pl.DataFrame(
        {"id": [1, 2, 3, 4, 5], "ratio": [0.5, float("nan"), 1.5, float("inf"), None]}
    ).write_parquet(buffer)
    response = client.post(
        "/api/v1/datasets/import",
        files={"file": ("ratios.parquet", buffer.getvalue(), "application/octet-stream")},
    )
    assert response.status_code == 201, response.text
    version_id = response.json()["version"]["id"]
    report = client.post("/api/v1/quality-reports", json={"dataset_version_id": version_id}).json()
    assert finding(report, "NON_FINITE", "ratio")["count"] == 2

    body = rows_of(client, report["id"], "NON_FINITE", "ratio")

    assert body["row_numbers"] == [2, 4]
    assert [row[1] for row in body["rows"]] == ["NaN", "Infinity"]
