"""The union node (T41): stacking the rows of two inputs."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import polars as pl
import pytest
from fastapi.testclient import TestClient

from app.domain.nodes import (
    FIRST_PORT,
    SECOND_PORT,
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

JAN = pl.DataFrame({"order_id": [1, 2], "region": ["A", "B"], "amount": [10, 20]})
FEB = pl.DataFrame(
    {"region": ["A", "C"], "order_id": [3, 4], "amount": [30, 40], "channel": ["web", "store"]}
)


def union(first: pl.DataFrame, second: pl.DataFrame, **params: Any) -> pl.DataFrame:
    parsed = node("union", **params)
    schemas = {FIRST_PORT: schema_of(first), SECOND_PORT: schema_of(second)}
    expected = infer_schema(parsed, schemas, SETTINGS)
    frames = {FIRST_PORT: first.lazy(), SECOND_PORT: second.lazy()}
    return collect(build(parsed, frames, schemas, SETTINGS), expected)


def union_fails(first: pl.DataFrame, second: pl.DataFrame, field: str, **params: Any) -> str:
    schemas = {FIRST_PORT: schema_of(first), SECOND_PORT: schema_of(second)}
    with pytest.raises(NodeValidationError) as error:
        infer_schema(node("union", **params), schemas, SETTINGS)
    assert error.value.field == field
    return error.value.message


def test_rows_of_the_first_input_come_first_and_columns_match_by_name() -> None:
    result = union(JAN, FEB)

    assert result.columns == ["order_id", "region", "amount", "channel"]
    assert result.rows() == [
        (1, "A", 10, None),
        (2, "B", 20, None),
        (3, "A", 30, "web"),
        (4, "C", 40, "store"),
    ]


def test_common_keeps_only_the_shared_columns() -> None:
    result = union(FEB, JAN, columns="common")

    assert result.columns == ["region", "order_id", "amount"]
    assert result["order_id"].to_list() == [3, 4, 1, 2]


def test_a_source_column_says_where_each_row_came_from() -> None:
    result = union(JAN, FEB, source_column="month", first_label=" 1월 ", second_label="2월")

    assert result.columns[-1] == "month"
    assert result["month"].to_list() == ["1월", "1월", "2월", "2월"]
    assert result.schema["month"] == pl.String


def test_columns_of_different_types_are_refused_not_converted() -> None:
    text_amount = JAN.with_columns(pl.col("amount").cast(pl.String))

    message = union_fails(text_amount, FEB, "columns")

    assert "‘amount’ 열의 자료형이 다릅니다" in message
    assert "문자열" in message
    assert "정수" in message


def test_names_differing_only_in_case_are_refused() -> None:
    upper = JAN.rename({"region": "Region"})

    assert "대소문자만" in union_fails(upper, FEB, "columns")


def test_common_needs_a_shared_column() -> None:
    other = pl.DataFrame({"x": [1]})

    assert (
        union_fails(JAN, other, "columns", columns="common")
        == "두 입력에 같은 이름의 열이 없습니다."
    )


@pytest.mark.parametrize(
    ("params", "field"),
    [
        ({"source_column": "region"}, "source_column"),
        ({"source_column": "Region"}, "source_column"),
        ({"source_column": "1st"}, "source_column"),
        ({"source_column": "month", "first_label": "  "}, "first_label"),
        ({"source_column": "month", "second_label": ""}, "second_label"),
    ],
)
def test_source_column_rules(params: dict[str, Any], field: str) -> None:
    union_fails(JAN, FEB, field, **params)


def test_an_empty_label_is_only_a_setting_to_make() -> None:
    schemas = {FIRST_PORT: schema_of(JAN), SECOND_PORT: schema_of(FEB)}
    with pytest.raises(NodeValidationError) as error:
        infer_schema(node("union", source_column="month", first_label=""), schemas, SETTINGS)
    assert error.value.incomplete is True


def test_decimal_columns_of_different_scales_keep_every_digit() -> None:
    first = pl.DataFrame({"v": [Decimal("1.5")]}, schema={"v": pl.Decimal(38, 1)})
    second = pl.DataFrame(
        {"v": [Decimal("12345678901234567.891")], "w": [Decimal("2.25")]},
        schema={"v": pl.Decimal(38, 3), "w": pl.Decimal(38, 2)},
    )

    result = union(first, second)

    assert result.schema["v"] == pl.Decimal(38, 3)
    assert result["v"].to_list() == [Decimal("1.500"), Decimal("12345678901234567.891")]
    assert result["w"].to_list() == [None, Decimal("2.25")]


def test_a_pipeline_stacks_two_datasets_and_publishes_the_rows(client: TestClient) -> None:
    jan = import_csv(client, b"order_id,region,amount\n1,A,10\n2,B,20\n", "jan.csv")
    feb = import_csv(client, b"order_id,region,amount\n3,A,30\n", "feb.csv")
    document = graph(
        [
            source("jan", jan["version"]["id"]),
            source("feb", feb["version"]["id"]),
            {
                "id": "stack",
                "type": "union",
                "params": {"source_column": "month", "first_label": "1월", "second_label": "2월"},
            },
            {"id": "out", "type": "output", "params": {"dataset_name": "분기 매출"}},
        ],
        [edge("jan", "stack", "first"), edge("feb", "stack", "second"), edge("stack", "out")],
    )
    pipeline = create_pipeline(client, document)

    run = wait_for_run(client, start(client, pipeline["id"]).json()["id"])

    assert run["status"] == "succeeded", run
    assert run["row_count"] == 3
    preview = client.get(
        f"/api/v1/datasets/{run['output_dataset_id']}/versions/{run['output_version_id']}/preview"
    ).json()
    assert [column["name"] for column in preview["columns"]] == [
        "order_id",
        "region",
        "amount",
        "month",
    ]


def test_an_unconnected_second_input_is_a_setting_to_make(client: TestClient) -> None:
    jan = import_csv(client, b"order_id\n1\n", "jan.csv")
    document = graph(
        [
            source("jan", jan["version"]["id"]),
            {"id": "stack", "type": "union", "params": {}},
            {"id": "out", "type": "output", "params": {"dataset_name": "결과"}},
        ],
        [edge("jan", "stack", "first"), edge("stack", "out")],
    )
    pipeline = create_pipeline(client, document)

    body = client.post(
        f"/api/v1/pipelines/{pipeline['id']}/validate", json={"graph": document}
    ).json()

    assert body["valid"] is False
    assert [(i["node_id"], i["kind"]) for i in body["issues"]] == [("stack", "incomplete")]
