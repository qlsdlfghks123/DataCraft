"""Exact numbers from import to export (ADR-017, review of 2026-11-16).

The review found three values that changed on the way through the app:
``12345678901234567.89`` from a CSV file and from a Parquet decimal became
``12345678901234568``, and a chart sum of integers that reaches
``9007199254740993`` became ``9007199254740992.0``. Each value is followed
here through every place a user can see it.
"""

from __future__ import annotations

import io
from decimal import Decimal
from typing import Any

import polars as pl
from fastapi.testclient import TestClient

from app.db.types import new_id
from tests.test_exports import download, made
from tests.test_pipelines import create_pipeline, import_sales, preview, run

BIG_DECIMAL = "12345678901234567.89"
BIG_INTEGER = 9007199254740993  # 2**53 + 1: the first integer a float cannot hold

CSV = (
    f"region,amount,units\n서울,{BIG_DECIMAL},{BIG_INTEGER - 1}\n서울,0.11,1\n부산,-1.50,7\n"
).encode()


def import_parquet(client: TestClient) -> dict[str, Any]:
    frame = pl.DataFrame(
        {
            "region": ["서울", "부산"],
            "amount": pl.Series([BIG_DECIMAL, "-1.50"]).cast(pl.Decimal(20, 2)),
        }
    )
    buffer = io.BytesIO()
    frame.write_parquet(buffer)
    response = client.post(
        "/api/v1/datasets/import",
        files={"file": ("ledger.parquet", buffer.getvalue(), "application/octet-stream")},
        data={"duplicate": "allow"},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def column_types(body: dict[str, Any]) -> dict[str, str]:
    return {column["name"]: column["type"] for column in body["version"]["columns"]}


def chart(client: TestClient, version_id: str, config: dict[str, Any]) -> dict[str, Any]:
    response = client.post(
        "/api/v1/charts/preview", json={"dataset_version_id": version_id, "config": config}
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def sql(client: TestClient, text: str) -> dict[str, Any]:
    response = client.post("/api/v1/sql/query", json={"sql": text, "query_id": new_id()})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def test_a_csv_decimal_is_the_same_everywhere(client: TestClient) -> None:
    imported = import_sales(client, CSV, "ledger.csv")
    dataset_id, version_id = imported["dataset"]["id"], imported["version"]["id"]

    # Import: typed as decimal, with a warning that says why.
    assert column_types(imported) == {"region": "string", "amount": "decimal", "units": "integer"}
    assert [w["code"] for w in imported["version"]["warnings"]] == ["DECIMAL_KEPT"]

    # Preview: the exact digits, as text.
    assert [row[1] for row in preview(client, dataset_id, version_id)] == [
        BIG_DECIMAL,
        "0.11",
        "-1.50",
    ]

    # SQL: the exact digits and the exact sum.
    result = sql(client, "SELECT amount, sum(amount) OVER () AS total FROM ledger ORDER BY amount")
    assert [column["type"] for column in result["columns"]] == ["decimal", "decimal"]
    assert result["rows"] == [
        ["-1.50", "12345678901234566.50"],
        ["0.11", "12345678901234566.50"],
        [BIG_DECIMAL, "12345678901234566.50"],
    ]

    # Chart: drawn as floats, shown exactly, and marked as approximate when
    # a drawn value differs from the exact one.
    total = chart(
        client,
        version_id,
        {"chart_type": "bar", "x": "region", "y": {"function": "sum", "column": "amount"}},
    )
    assert total["categories"] == ["서울", "부산"]
    assert total["exact_values"] == ["12345678901234568.00", "-1.50"]
    assert total["values"] == [12345678901234568.0, -1.5]
    # This sum happens to be a float exactly.
    assert total["approximate"] is False
    largest = chart(
        client,
        version_id,
        {"chart_type": "bar", "x": "region", "y": {"function": "max", "column": "amount"}},
    )
    assert largest["exact_values"] == [BIG_DECIMAL, "-1.50"]
    assert largest["values"] == [12345678901234568.0, -1.5]
    assert largest["approximate"] is True

    # Export: CSV keeps the text, Parquet keeps the decimal type.
    csv_export = made(client, {"dataset_id": dataset_id, "version_id": version_id}, "csv")
    csv_text = download(client, csv_export["id"]).content.decode("utf-8-sig")
    assert f"서울,{BIG_DECIMAL}," in csv_text
    parquet_export = made(client, {"dataset_id": dataset_id, "version_id": version_id}, "parquet")
    exported = pl.read_parquet(io.BytesIO(download(client, parquet_export["id"]).content))
    assert exported.schema["amount"] == pl.Decimal(38, 2)
    assert exported["amount"].to_list()[0] == Decimal(BIG_DECIMAL)

    # Re-importing the CSV export gives the same decimal column again.
    again = import_sales(client, csv_text.encode("utf-8"), "ledger-again.csv")
    assert column_types(again)["amount"] == "decimal"
    assert again["version"]["content_sha256"] == imported["version"]["content_sha256"]


def test_a_parquet_decimal_is_kept_and_survives_a_pipeline(client: TestClient) -> None:
    imported = import_parquet(client)
    version_id = imported["version"]["id"]
    assert column_types(imported)["amount"] == "decimal"
    assert imported["version"]["warnings"] == []

    graph = {
        "schema_version": 1,
        "nodes": [
            {"id": "src", "type": "source", "params": {"dataset_version_id": version_id}},
            {
                "id": "big",
                "type": "filter",
                # Sent as text, so no digit is lost in JSON.
                "params": {"column": "amount", "operator": "gte", "value": BIG_DECIMAL},
            },
            {
                "id": "sum",
                "type": "group_by",
                "params": {
                    "keys": ["region"],
                    "aggregations": [{"function": "sum", "column": "amount", "alias": "total"}],
                },
            },
            {"id": "out", "type": "output", "params": {"dataset_name": "큰 금액"}},
        ],
        "edges": [
            {"source": "src", "target": "big", "target_handle": "input"},
            {"source": "big", "target": "sum", "target_handle": "input"},
            {"source": "sum", "target": "out", "target_handle": "input"},
        ],
        "settings": {},
    }
    pipeline = create_pipeline(client, graph, name="정밀 소수")

    result = run(client, pipeline["id"])

    assert result["status"] == "succeeded", result
    rows = preview(client, result["output_dataset_id"], result["output_version_id"])
    assert rows == [["서울", BIG_DECIMAL]]
    detail = client.get(f"/api/v1/datasets/{result['output_dataset_id']}").json()
    assert {column["name"]: column["type"] for column in detail["versions"][0]["columns"]} == {
        "region": "string",
        "total": "decimal",
    }


def test_an_integer_chart_sum_beyond_float_precision_is_exact(client: TestClient) -> None:
    imported = import_sales(client, CSV, "ledger.csv")
    version_id = imported["version"]["id"]

    bar = chart(
        client,
        version_id,
        {
            "chart_type": "bar",
            "x": "region",
            "y": {"function": "sum", "column": "units"},
            "sort": "x_asc",
        },
    )

    # Review case: this sum used to come back as 9007199254740992.0.
    assert bar["categories"] == ["부산", "서울"]
    assert bar["exact_values"] == ["7", str(BIG_INTEGER)]
    assert bar["approximate"] is True


def test_charts_of_small_numbers_are_not_marked_approximate(client: TestClient) -> None:
    imported = import_sales(client, CSV, "ledger.csv")
    version_id = imported["version"]["id"]

    bar = chart(
        client,
        version_id,
        {"chart_type": "bar", "x": "region", "y": {"function": "count", "column": None}},
    )
    scatter = chart(client, version_id, {"chart_type": "scatter", "x": "units", "y": "amount"})
    histogram = chart(client, version_id, {"chart_type": "histogram", "column": "amount"})

    assert bar["approximate"] is False
    assert bar["exact_values"] == ["2", "1"]
    # The scatter and histogram include the large values, so they say so.
    assert scatter["approximate"] is True
    assert scatter["exact_points"][0] == [str(BIG_INTEGER - 1), BIG_DECIMAL]
    assert histogram["approximate"] is True


def test_a_quality_report_profiles_a_decimal_column(client: TestClient) -> None:
    imported = import_sales(client, CSV, "ledger.csv")
    response = client.post(
        "/api/v1/quality-reports", json={"dataset_version_id": imported["version"]["id"]}
    )

    assert response.status_code == 200, response.text
    amount = next(c for c in response.json()["columns"] if c["name"] == "amount")
    assert amount["type"] == "decimal"
    # The extremes are exact; the statistics are computed in floating point.
    assert (amount["minimum"], amount["maximum"]) == ("-1.50", BIG_DECIMAL)
    assert amount["numeric"] is not None
