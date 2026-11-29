"""Reporting nodes (T45): pivot and window calculations."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

import polars as pl
import pytest
from fastapi.testclient import TestClient

from app.domain.nodes import (
    INPUT_PORT,
    NodeExecutionError,
    NodeValidationError,
    build,
    collect,
    infer_schema,
)
from app.domain.pipeline import GraphSettings
from tests.test_datasets_api import import_csv
from tests.test_nodes import node, schema_of
from tests.test_pipeline_guidance import edge, graph, source
from tests.test_pipelines import create_pipeline, start, wait_for_run

SETTINGS = GraphSettings()

SALES = pl.DataFrame(
    {
        "region": ["서울", "서울", "부산", "서울", "부산", "대구"],
        "month": ["1월", "2월", "1월", "1월", "2월", "1월"],
        "amount": [10, 20, 5, 7, None, 3],
    }
)


def apply(node_type: str, frame: pl.DataFrame, **params: Any) -> pl.DataFrame:
    parsed = node(node_type, **params)
    schemas = {INPUT_PORT: schema_of(frame)}
    expected = infer_schema(parsed, schemas, SETTINGS)
    return collect(build(parsed, {INPUT_PORT: frame.lazy()}, schemas, SETTINGS), expected)


def fails(node_type: str, frame: pl.DataFrame, field: str, **params: Any) -> NodeValidationError:
    with pytest.raises(NodeValidationError) as error:
        infer_schema(node(node_type, **params), {INPUT_PORT: schema_of(frame)}, SETTINGS)
    assert error.value.field == field, error.value.message
    return error.value


MONTHS = [{"value": "1월", "name": "m1"}, {"value": "2월", "name": "m2"}]


# --- pivot ---------------------------------------------------------------------


def test_pivot_spreads_the_listed_values_into_columns() -> None:
    result = apply(
        "pivot",
        SALES,
        index=["region"],
        pivot_column="month",
        values=MONTHS,
        function="sum",
        value_column="amount",
    )

    assert result.columns == ["region", "m1", "m2"]
    # Rows in order of first appearance; a combination without values is empty.
    assert result.rows() == [("서울", 17, 20), ("부산", 5, None), ("대구", 3, None)]


def test_pivot_counts_rows_and_a_missing_combination_counts_zero() -> None:
    result = apply(
        "pivot", SALES, index=["region"], pivot_column="month", values=MONTHS, function="count"
    )

    assert result.schema["m1"] == pl.Int64
    assert result.rows() == [("서울", 2, 1), ("부산", 1, 1), ("대구", 1, 0)]


def test_pivot_leaves_out_values_not_listed_and_keeps_decimal_digits() -> None:
    frame = pl.DataFrame(
        {
            "shop": ["a", "a", "b"],
            "day": [date(2026, 1, 1), date(2026, 1, 2), date(2026, 1, 1)],
            "price": [Decimal("1.25"), Decimal("2.50"), Decimal("0.10")],
        },
        schema={"shop": pl.String, "day": pl.Date, "price": pl.Decimal(38, 2)},
    )
    result = apply(
        "pivot",
        frame,
        index=["shop"],
        pivot_column="day",
        values=[{"value": "2026-01-01", "name": "first_day"}],
        function="max",
        value_column="price",
    )

    assert result.rows() == [("a", Decimal("1.25")), ("b", Decimal("0.10"))]


def test_pivot_mean_is_a_float() -> None:
    result = apply(
        "pivot",
        SALES,
        index=["month"],
        pivot_column="region",
        values=[{"value": "서울", "name": "seoul"}],
        function="mean",
        value_column="amount",
    )

    assert result.rows() == [("1월", 8.5), ("2월", 20.0)]


@pytest.mark.parametrize(
    ("params", "field", "incomplete"),
    [
        ({}, "index", True),
        ({"index": ["region"]}, "pivot_column", True),
        ({"index": ["region"], "pivot_column": "region"}, "pivot_column", False),
        ({"index": ["region"], "pivot_column": "month", "function": "sum"}, "value_column", True),
        (
            {
                "index": ["region"],
                "pivot_column": "month",
                "function": "sum",
                "value_column": "region",
            },
            "function",
            False,
        ),
        ({"index": ["region"], "pivot_column": "month", "function": "count"}, "values", True),
        (
            {
                "index": ["region"],
                "pivot_column": "month",
                "function": "count",
                "values": [{"value": "1월", "name": ""}],
            },
            "values.0.name",
            True,
        ),
        (
            {
                "index": ["region"],
                "pivot_column": "month",
                "function": "count",
                "values": [{"value": None, "name": "m1"}],
            },
            "values.0.value",
            True,
        ),
        (
            {
                "index": ["region"],
                "pivot_column": "month",
                "function": "count",
                "values": [{"value": "1월", "name": "m1"}, {"value": "1월", "name": "m2"}],
            },
            "values.1.value",
            False,
        ),
        (
            {
                "index": ["region"],
                "pivot_column": "month",
                "function": "count",
                "values": [{"value": "1월", "name": "region"}],
            },
            "values.0.name",
            False,
        ),
        (
            {
                "index": ["region"],
                "pivot_column": "month",
                "function": "count",
                "values": [{"value": "1월", "name": "1월"}],
            },
            "values.0.name",
            False,
        ),
    ],
)
def test_pivot_settings(params: dict[str, Any], field: str, incomplete: bool) -> None:
    assert fails("pivot", SALES, field, **params).incomplete is incomplete


def test_float_columns_cannot_be_spread() -> None:
    frame = pl.DataFrame({"k": ["a"], "ratio": [0.5]})
    error = fails("pivot", frame, "pivot_column", index=["k"], pivot_column="ratio")
    assert "실수" in error.message


def test_pivot_values_must_fit_the_column_type() -> None:
    frame = pl.DataFrame({"k": ["a"], "year": [2026], "n": [1]})
    fails(
        "pivot",
        frame,
        "values.0.value",
        index=["k"],
        pivot_column="year",
        function="count",
        values=[{"value": "작년", "name": "y"}],
    )
    result = apply(
        "pivot",
        frame,
        index=["k"],
        pivot_column="year",
        function="sum",
        value_column="n",
        values=[{"value": 2026, "name": "y2026"}],
    )
    assert result.rows() == [("a", 1)]


# --- window --------------------------------------------------------------------

MONTHLY = pl.DataFrame(
    {
        "region": ["서울", "부산", "서울", "부산", "서울"],
        "month": [3, 1, 1, 2, 2],
        "amount": [30, 5, 10, 0, 20],
    }
)


def test_running_totals_and_changes_follow_the_order_and_keep_the_input_rows() -> None:
    result = apply(
        "window",
        MONTHLY,
        partition_by=["region"],
        order_by=[{"column": "month"}],
        calculations=[
            {"function": "cumulative_sum", "column": "amount", "new_column": "running"},
            {"function": "previous", "column": "amount", "new_column": "before"},
            {"function": "difference", "column": "amount", "new_column": "change"},
            {"function": "percent_change", "column": "amount", "new_column": "change_pct"},
        ],
    )

    assert result.columns == [
        "region",
        "month",
        "amount",
        "running",
        "before",
        "change",
        "change_pct",
    ]
    assert result.schema["running"] == pl.Int64
    assert result.schema["change_pct"] == pl.Float64
    # Rows stay in input order; each region is counted on its own, by month.
    assert result.rows() == [
        ("서울", 3, 30, 60, 20, 10, 50.0),
        ("부산", 1, 5, 5, None, None, None),
        ("서울", 1, 10, 10, None, None, None),
        # From 5 to 0; the change from 0 has no percentage.
        ("부산", 2, 0, 5, 5, -5, -100.0),
        ("서울", 2, 20, 30, 10, 10, 100.0),
    ]


def test_rank_and_share_need_no_order() -> None:
    result = apply(
        "window",
        MONTHLY,
        calculations=[
            {"function": "rank", "column": "amount", "new_column": "place"},
            {
                "function": "rank",
                "column": "amount",
                "new_column": "low_place",
                "descending": False,
            },
            {"function": "percent_of_total", "column": "amount", "new_column": "share"},
        ],
    )

    assert result.get_column("place").to_list() == [1, 4, 3, 5, 2]
    assert result.get_column("low_place").to_list() == [5, 2, 3, 1, 4]
    assert result.get_column("share").to_list() == pytest.approx(
        [46.15, 7.69, 15.38, 0, 30.77], abs=0.01
    )


def test_ties_share_a_rank_and_empty_values_have_none() -> None:
    frame = pl.DataFrame({"score": [7, 9, 7, None, 3]})
    result = apply(
        "window", frame, calculations=[{"function": "rank", "column": "score", "new_column": "r"}]
    )

    assert result.get_column("r").to_list() == [2, 1, 2, None, 4]


def test_decimal_running_totals_stay_exact() -> None:
    frame = pl.DataFrame(
        {"day": [2, 1, 3], "price": [Decimal("0.10"), Decimal("0.20"), Decimal("0.30")]},
        schema={"day": pl.Int64, "price": pl.Decimal(38, 2)},
    )
    result = apply(
        "window",
        frame,
        order_by=[{"column": "day", "descending": True}],
        calculations=[
            {"function": "cumulative_sum", "column": "price", "new_column": "total"},
            {"function": "difference", "column": "price", "new_column": "step"},
        ],
    )

    assert result.rows() == [
        (2, Decimal("0.10"), Decimal("0.40"), Decimal("-0.20")),
        (1, Decimal("0.20"), Decimal("0.60"), Decimal("0.10")),
        (3, Decimal("0.30"), Decimal("0.30"), None),
    ]


def test_a_running_total_that_overflows_fails_instead_of_wrapping() -> None:
    frame = pl.DataFrame({"n": [2**62, 2**62, 2**62]})
    parsed = node(
        "window",
        order_by=[{"column": "n"}],
        calculations=[{"function": "cumulative_sum", "column": "n", "new_column": "t"}],
    )
    schemas = {INPUT_PORT: schema_of(frame)}
    expected = infer_schema(parsed, schemas, SETTINGS)
    with pytest.raises(NodeExecutionError):
        collect(build(parsed, {INPUT_PORT: frame.lazy()}, schemas, SETTINGS), expected)


@pytest.mark.parametrize(
    ("params", "field", "incomplete"),
    [
        ({}, "calculations", True),
        ({"calculations": [{"function": "rank", "column": ""}]}, "calculations.0.column", True),
        (
            {
                "calculations": [
                    {"function": "cumulative_sum", "column": "amount", "new_column": "t"}
                ]
            },
            "order_by",
            True,
        ),
        (
            {
                "calculations": [
                    {"function": "percent_of_total", "column": "region", "new_column": "t"}
                ]
            },
            "calculations.0.column",
            False,
        ),
        (
            {"calculations": [{"function": "rank", "column": "amount", "new_column": ""}]},
            "calculations.0.new_column",
            True,
        ),
        (
            {"calculations": [{"function": "rank", "column": "amount", "new_column": "amount"}]},
            "calculations.0.new_column",
            False,
        ),
        (
            {
                "calculations": [
                    {"function": "rank", "column": "amount", "new_column": "r"},
                    {"function": "rank", "column": "month", "new_column": "R"},
                ]
            },
            "calculations.1.new_column",
            False,
        ),
        (
            {
                "partition_by": ["nope"],
                "calculations": [{"function": "rank", "column": "amount", "new_column": "r"}],
            },
            "partition_by",
            False,
        ),
        (
            {
                "order_by": [{"column": "month"}, {"column": "month"}],
                "calculations": [{"function": "rank", "column": "amount", "new_column": "r"}],
            },
            "order_by.1.column",
            False,
        ),
    ],
)
def test_window_settings(params: dict[str, Any], field: str, incomplete: bool) -> None:
    assert fails("window", MONTHLY, field, **params).incomplete is incomplete


def test_previous_works_on_any_column_and_rank_not_on_booleans() -> None:
    frame = pl.DataFrame({"i": [1, 2], "flag": [True, False], "name": ["a", "b"]})
    result = apply(
        "window",
        frame,
        order_by=[{"column": "i"}],
        calculations=[{"function": "previous", "column": "name", "new_column": "p"}],
    )
    assert result.get_column("p").to_list() == [None, "a"]
    fails(
        "window",
        frame,
        "calculations.0.column",
        calculations=[{"function": "rank", "column": "flag", "new_column": "r"}],
    )


# --- in a pipeline -------------------------------------------------------------


def test_a_pipeline_pivots_and_ranks_and_publishes_the_rows(client: TestClient) -> None:
    sales = import_csv(
        client,
        "region,month,amount\n서울,1월,10\n부산,1월,5\n서울,2월,20\n부산,2월,8\n대구,1월,3\n".encode(),
        "sales.csv",
    )
    document = graph(
        [
            source("sales", sales["version"]["id"]),
            {
                "id": "wide",
                "type": "pivot",
                "params": {
                    "index": ["region"],
                    "pivot_column": "month",
                    "values": [{"value": "1월", "name": "jan"}, {"value": "2월", "name": "feb"}],
                    "function": "sum",
                    "value_column": "amount",
                },
            },
            {
                "id": "rank",
                "type": "window",
                "params": {
                    "calculations": [
                        {"function": "rank", "column": "jan", "new_column": "jan_rank"}
                    ]
                },
            },
            {"id": "out", "type": "output", "params": {"dataset_name": "월별 매출표"}},
        ],
        [edge("sales", "wide"), edge("wide", "rank"), edge("rank", "out")],
    )
    pipeline = create_pipeline(client, document)

    run = wait_for_run(client, start(client, pipeline["id"]).json()["id"])

    assert run["status"] == "succeeded", run
    assert run["row_count"] == 3
    preview = client.get(
        f"/api/v1/datasets/{run['output_dataset_id']}/versions/{run['output_version_id']}/preview"
    ).json()
    assert [column["name"] for column in preview["columns"]] == [
        "region",
        "jan",
        "feb",
        "jan_rank",
    ]
    assert preview["rows"] == [["서울", 10, 20, 1], ["부산", 5, 8, 2], ["대구", 3, None, 3]]
