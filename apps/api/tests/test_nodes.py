"""Node engine: type rules, null policy and golden results."""

from __future__ import annotations

import datetime as dt
from typing import Any

import duckdb
import polars as pl
import pytest
from pydantic import TypeAdapter, ValidationError

from app.domain.nodes import (
    INPUT_PORT,
    NODE_INPUT_PORTS,
    POLARS_DTYPES,
    NodeExecutionError,
    NodeValidationError,
    TableSchema,
    build,
    collect,
    infer_schema,
)
from app.domain.pipeline import GraphSettings, Node, NullComparisonPolicy, PipelineGraph
from app.services.parsing import LogicalType

NODE_ADAPTER: TypeAdapter[Node] = TypeAdapter(Node)
LOGICAL_BY_DTYPE: dict[Any, LogicalType] = {dtype: name for name, dtype in POLARS_DTYPES.items()}

PEOPLE = pl.DataFrame(
    {
        "id": [1, 2, 3, 4, 5, 6],
        "name": ["kim", "lee", None, "park", "lee", "choi"],
        "age": [30, None, 25, 41, None, 30],
        "score": [1.5, 2.5, None, 4.0, 2.5, 0.0],
        "active": [True, False, None, True, False, True],
        "joined": [
            dt.date(2026, 1, 1),
            dt.date(2026, 1, 15),
            None,
            dt.date(2025, 12, 31),
            dt.date(2026, 1, 15),
            dt.date(2026, 2, 1),
        ],
        "seen": [
            dt.datetime(2026, 1, 1, 9, 0),
            None,
            dt.datetime(2026, 1, 3, 12, 30),
            dt.datetime(2026, 1, 4, 0, 0),
            None,
            dt.datetime(2026, 1, 6, 23, 59, 59),
        ],
        "at": [dt.time(9, 0), dt.time(12, 30), None, dt.time(0, 0), None, dt.time(23, 59)],
    },
    schema_overrides={"seen": pl.Datetime("us")},
)


def schema_of(frame: pl.DataFrame) -> TableSchema:
    return TableSchema.of(
        *(
            (name, "decimal" if isinstance(dtype, pl.Decimal) else LOGICAL_BY_DTYPE[dtype])
            for name, dtype in frame.schema.items()
        )
    )


def node(node_type: str, **params: Any) -> Node:
    return NODE_ADAPTER.validate_python({"id": "n1", "type": node_type, "params": params})


def run(
    node_type: str,
    frame: pl.DataFrame = PEOPLE,
    *,
    on_null: NullComparisonPolicy = "exclude",
    **params: Any,
) -> pl.DataFrame:
    settings = GraphSettings(on_null_comparison=on_null)
    parsed = node(node_type, **params)
    schemas = {INPUT_PORT: schema_of(frame)}
    output_schema = infer_schema(parsed, schemas, settings)
    return collect(build(parsed, {INPUT_PORT: frame.lazy()}, schemas, settings), output_schema)


def fails(node_type: str, field: str, frame: pl.DataFrame = PEOPLE, **params: Any) -> str:
    with pytest.raises(NodeValidationError) as error:
        infer_schema(node(node_type, **params), {INPUT_PORT: schema_of(frame)}, GraphSettings())
    assert error.value.node_id == "n1"
    assert error.value.field == field
    return error.value.message


# --- graph document ---------------------------------------------------------


def test_registry_covers_every_node_type() -> None:
    assert set(NODE_INPUT_PORTS) == {
        "source",
        "select",
        "filter",
        "fill_null",
        "drop_duplicates",
        "group_by",
        "rename",
        "sort",
        "join",
        "drop_null",
        "cast",
        "clean_text",
        "parse_date",
        "compute",
        "union",
        "check",
        "pivot",
        "window",
        "output",
    }
    assert NODE_INPUT_PORTS["join"] == ("left", "right")
    assert NODE_INPUT_PORTS["union"] == ("first", "second")


def test_architecture_example_graph_parses() -> None:
    graph = PipelineGraph.model_validate(
        {
            "schema_version": 1,
            "nodes": [
                {
                    "id": "n1",
                    "type": "source",
                    "params": {"dataset_version_id": "11111111-2222-3333-4444-555555555555"},
                },
                {
                    "id": "n2",
                    "type": "filter",
                    "params": {"column": "amount", "operator": "gte", "value": 0},
                },
                {"id": "n3", "type": "output", "params": {"dataset_name": "filtered_sales"}},
            ],
            "edges": [
                {"source": "n1", "target": "n2", "target_handle": "input"},
                {"source": "n2", "target": "n3", "target_handle": "input"},
            ],
            "settings": {"on_null_comparison": "exclude"},
        }
    )

    assert [n.type for n in graph.nodes] == ["source", "filter", "output"]
    assert graph.settings.on_null_comparison == "exclude"


@pytest.mark.parametrize(
    "document",
    [
        {"id": "n1", "type": "python", "params": {"code": "import os"}},
        {"id": "n1", "type": "sql", "params": {"query": "DROP TABLE x"}},
        {"id": "n1", "type": "filter", "params": {"expression": "amount > 0"}},
        {
            "id": "n1",
            "type": "filter",
            "params": {"column": "a", "operator": "eq", "value": 1, "eval": "x"},
        },
        {
            "id": "n1",
            "type": "filter",
            "params": {"column": "a", "operator": "regex", "value": "x"},
        },
        {
            "id": "n1",
            "type": "filter",
            "params": {"column": "a", "operator": "eq", "value": {"$gt": 1}},
        },
        {"id": "n1", "type": "select", "params": {"columns": "id"}},
        {"id": "n1", "type": "select", "params": {"columns": [""]}},
        {"id": "n1", "type": "select", "params": {"columns": ["a"]}, "position": {"x": "left"}},
        {
            "id": "n1",
            "type": "select",
            "params": {"columns": ["a"]},
            "position": {"x": 1e9, "y": 0},
        },
        {
            "id": "n1",
            "type": "group_by",
            "params": {"keys": ["a"], "aggregations": [{"function": "median", "column": "b"}]},
        },
        {"id": "n1", "type": "source", "params": {"dataset_version_id": "ds_table_name"}},
        {"id": "n1", "type": "source", "params": {"dataset_version_id": "../../etc/passwd"}},
        {"id": "bad id!", "type": "select", "params": {"columns": ["a"]}},
        {"id": "n1", "type": "select", "params": {"columns": ["a"]}, "script": "x"},
    ],
)
def test_unknown_or_loosely_typed_nodes_are_rejected(document: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        NODE_ADAPTER.validate_python(document)


@pytest.mark.parametrize(
    ("node_type", "params", "field"),
    [
        ("select", {}, "columns"),
        ("select", {"columns": []}, "columns"),
        ("filter", {}, "column"),
        ("filter", {"column": "age", "operator": "eq"}, "value"),
        ("fill_null", {}, "column"),
        ("fill_null", {"column": "age"}, "value"),
        ("drop_duplicates", {"subset": []}, "subset"),
        ("group_by", {}, "keys"),
        ("group_by", {"keys": ["name"]}, "aggregations"),
        (
            "group_by",
            {"keys": ["name"], "aggregations": [{"function": "sum"}]},
            "aggregations.0.column",
        ),
        ("output", {}, "dataset_name"),
        ("output", {"dataset_name": ""}, "dataset_name"),
    ],
)
def test_unfinished_drafts_can_be_stored_but_never_pass_validation(
    node_type: str, params: dict[str, Any], field: str
) -> None:
    """The editor may save work in progress; it cannot be validated or run."""
    fails(node_type, field, **params)


def test_draft_defaults_and_position_roundtrip() -> None:
    parsed = NODE_ADAPTER.validate_python(
        {"id": "n1", "type": "filter", "params": {}, "position": {"x": 120.5, "y": -40}}
    )

    assert parsed.model_dump(mode="json") == {
        "id": "n1",
        "type": "filter",
        "position": {"x": 120.5, "y": -40.0},
        "params": {"column": "", "operator": "eq", "value": None},
    }


def test_empty_alias_falls_back_to_the_default_name() -> None:
    result = run(
        "group_by",
        keys=["name"],
        aggregations=[
            {"function": "count", "alias": ""},
            {"function": "max", "column": "age", "alias": ""},
        ],
    )

    assert result.columns == ["name", "count", "max_age"]


@pytest.mark.parametrize(
    "settings", [{"on_null_comparison": "error"}, {"on_null_comparison": "exclude", "x": 1}]
)
def test_unknown_graph_settings_are_rejected(settings: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        PipelineGraph.model_validate(
            {"schema_version": 1, "nodes": [], "edges": [], "settings": settings}
        )


def test_unknown_schema_version_is_rejected() -> None:
    with pytest.raises(ValidationError):
        PipelineGraph.model_validate({"schema_version": 2, "nodes": [], "edges": []})


# --- select -----------------------------------------------------------------


def test_select_keeps_columns_in_the_requested_order() -> None:
    result = run("select", columns=["score", "id"])

    assert result.columns == ["score", "id"]
    assert result.equals(PEOPLE.select(["score", "id"]))


def test_select_rejects_missing_and_repeated_columns() -> None:
    assert "missing" in fails("select", "columns", columns=["id", "missing"])
    assert "id" in fails("select", "columns", columns=["id", "id"])


def test_select_does_not_treat_names_as_patterns() -> None:
    # A regular-expression-like name must be an unknown column, never a pattern.
    for pattern in ["^.*$", "*", "^(id|name)$"]:
        fails("select", "columns", columns=[pattern])


# --- filter -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("column", "operator", "value", "expected_ids"),
    [
        ("age", "eq", 30, [1, 6]),
        ("age", "ne", 30, [3, 4]),
        ("age", "gt", 30, [4]),
        ("age", "gte", 30, [1, 4, 6]),
        ("age", "lt", 30, [3]),
        ("age", "lte", 30, [1, 3, 6]),
        ("age", "in", [25, 41, 99], [3, 4]),
        ("score", "gte", 2, [2, 4, 5]),
        ("score", "eq", 0, [6]),
        ("score", "in", [1.5, 4], [1, 4]),
        ("name", "eq", "lee", [2, 5]),
        ("name", "ne", "lee", [1, 4, 6]),
        ("name", "gte", "lee", [2, 4, 5]),
        ("name", "in", ["kim", "choi"], [1, 6]),
        ("active", "eq", True, [1, 4, 6]),
        ("active", "ne", True, [2, 5]),
        ("joined", "eq", "2026-01-15", [2, 5]),
        ("joined", "lt", "2026-01-01", [4]),
        ("joined", "in", ["2026-01-01", "2026-02-01"], [1, 6]),
        ("seen", "gte", "2026-01-04 00:00:00", [4, 6]),
        ("seen", "lt", "2026-01-03T12:30", [1]),
        ("at", "gt", "12:00", [2, 6]),
        ("at", "eq", "00:00:00", [4]),
    ],
)
def test_filter_operators(column: str, operator: str, value: Any, expected_ids: list[int]) -> None:
    result = run("filter", column=column, operator=operator, value=value)

    assert result["id"].to_list() == expected_ids
    assert result.columns == PEOPLE.columns


def test_filter_null_operators() -> None:
    assert run("filter", column="age", operator="is_null")["id"].to_list() == [2, 5]
    assert run("filter", column="age", operator="not_null")["id"].to_list() == [1, 3, 4, 6]


@pytest.mark.parametrize(
    ("operator", "value", "excluded", "included"),
    [
        ("eq", 30, [1, 6], [1, 2, 5, 6]),
        ("ne", 30, [3, 4], [2, 3, 4, 5]),
        ("gt", 100, [], [2, 5]),
        ("lte", 30, [1, 3, 6], [1, 2, 3, 5, 6]),
        ("in", [25], [3], [2, 3, 5]),
    ],
)
def test_null_comparison_policy(
    operator: str, value: Any, excluded: list[int], included: list[int]
) -> None:
    """Rows 2 and 5 have a null age: dropped by 'exclude', kept by 'include'."""
    assert run("filter", column="age", operator=operator, value=value)["id"].to_list() == excluded
    assert (
        run("filter", on_null="include", column="age", operator=operator, value=value)[
            "id"
        ].to_list()
        == included
    )


def test_null_policy_does_not_affect_null_operators() -> None:
    for policy in ("exclude", "include"):
        assert run("filter", on_null=policy, column="age", operator="is_null")["id"].to_list() == [
            2,
            5,
        ]


@pytest.mark.parametrize(
    ("column", "operator", "value", "field"),
    [
        ("missing", "eq", 1, "column"),
        ("age", "eq", "30", "value"),
        ("age", "eq", 30.5, "value"),
        ("age", "eq", True, "value"),
        ("age", "eq", 2**63, "value"),
        ("age", "eq", None, "value"),
        ("age", "eq", [30], "value"),
        ("age", "in", 30, "value"),
        ("age", "in", [], "value"),
        ("age", "in", [30, "x"], "value"),
        ("age", "is_null", 1, "value"),
        ("score", "eq", "1.5", "value"),
        ("score", "eq", True, "value"),
        ("name", "eq", 5, "value"),
        ("name", "eq", "x" * 1001, "value"),
        ("active", "eq", 1, "value"),
        ("active", "eq", "true", "value"),
        ("active", "gt", True, "operator"),
        ("joined", "eq", "2026-02-30", "value"),
        ("joined", "eq", "01/15/2026", "value"),
        ("joined", "eq", "2026-01-15 00:00:00", "value"),
        ("joined", "eq", 20260115, "value"),
        ("seen", "eq", "2026-01-01", "value"),
        ("seen", "eq", "2026-01-01T09:00:00+09:00", "value"),
        ("seen", "eq", "2026-01-01 25:00:00", "value"),
        ("seen", "eq", "2026-01-01 24:00:00", "value"),
        ("seen", "eq", "2026-01-01T24:00", "value"),
        ("at", "eq", "9am", "value"),
        ("at", "eq", "24:00", "value"),
    ],
)
def test_filter_type_rules(column: str, operator: str, value: Any, field: str) -> None:
    fails("filter", field, column=column, operator=operator, value=value)


def test_filter_rejects_non_finite_numbers() -> None:
    for bad in (float("nan"), float("inf")):
        fails("filter", "value", column="score", operator="eq", value=bad)


def test_filter_value_is_data_not_an_expression() -> None:
    frame = pl.DataFrame({"text": ["pl.col('x')", "1; DROP TABLE t", "__import__('os')", "a"]})

    for hostile in frame["text"].to_list()[:3]:
        result = run("filter", frame, column="text", operator="eq", value=hostile)
        assert result["text"].to_list() == [hostile]


# --- fill_null --------------------------------------------------------------


@pytest.mark.parametrize(
    ("column", "value", "expected"),
    [
        ("age", 0, [30, 0, 25, 41, 0, 30]),
        ("score", 9, [1.5, 2.5, 9.0, 4.0, 2.5, 0.0]),
        ("name", "", ["kim", "lee", "", "park", "lee", "choi"]),
        ("active", False, [True, False, False, True, False, True]),
        (
            "joined",
            "2000-01-01",
            [
                dt.date(2026, 1, 1),
                dt.date(2026, 1, 15),
                dt.date(2000, 1, 1),
                dt.date(2025, 12, 31),
                dt.date(2026, 1, 15),
                dt.date(2026, 2, 1),
            ],
        ),
    ],
)
def test_fill_null(column: str, value: Any, expected: list[Any]) -> None:
    result = run("fill_null", column=column, value=value)

    assert result[column].to_list() == expected
    assert result.schema == PEOPLE.schema
    assert result.drop(column).equals(PEOPLE.drop(column))


@pytest.mark.parametrize(
    ("column", "value", "field"),
    [
        ("missing", 0, "column"),
        ("age", "0", "value"),
        ("age", 0.5, "value"),
        ("age", False, "value"),
        ("name", 0, "value"),
        ("active", 0, "value"),
        ("joined", "yesterday", "value"),
    ],
)
def test_fill_null_type_rules(column: str, value: Any, field: str) -> None:
    fails("fill_null", field, column=column, value=value)


# --- drop_duplicates --------------------------------------------------------


def test_drop_duplicates_on_all_columns_keeps_first_occurrence() -> None:
    frame = pl.DataFrame({"a": [1, 1, 2, 1, None, None], "b": ["x", "x", "y", "z", None, None]})

    result = run("drop_duplicates", frame)

    assert result.rows() == [(1, "x"), (2, "y"), (1, "z"), (None, None)]


def test_drop_duplicates_on_subset_preserves_order() -> None:
    result = run("drop_duplicates", subset=["name"])

    assert result["id"].to_list() == [1, 2, 3, 4, 6]
    assert result.columns == PEOPLE.columns


def test_drop_duplicates_rejects_unknown_or_repeated_columns() -> None:
    fails("drop_duplicates", "subset", subset=["name", "missing"])
    fails("drop_duplicates", "subset", subset=["name", "name"])


# --- group_by ---------------------------------------------------------------


def test_group_by_aggregations() -> None:
    result = run(
        "group_by",
        keys=["name"],
        aggregations=[
            {"function": "count"},
            {"function": "count", "column": "age"},
            {"function": "sum", "column": "age"},
            {"function": "mean", "column": "score"},
            {"function": "min", "column": "joined"},
            {"function": "max", "column": "score", "alias": "top_score"},
        ],
    )

    assert result.columns == [
        "name",
        "count",
        "count_age",
        "sum_age",
        "mean_score",
        "min_joined",
        "top_score",
    ]
    assert result.schema == {
        "name": pl.String,
        "count": pl.Int64,
        "count_age": pl.Int64,
        "sum_age": pl.Int64,
        "mean_score": pl.Float64,
        "min_joined": pl.Date,
        "top_score": pl.Float64,
    }
    # Groups in order of first occurrence; the null key forms its own group.
    assert result.rows() == [
        ("kim", 1, 1, 30, 1.5, dt.date(2026, 1, 1), 1.5),
        ("lee", 2, 0, None, 2.5, dt.date(2026, 1, 15), 2.5),
        (None, 1, 1, 25, None, None, None),
        ("park", 1, 1, 41, 4.0, dt.date(2025, 12, 31), 4.0),
        ("choi", 1, 1, 30, 0.0, dt.date(2026, 2, 1), 0.0),
    ]


def test_sum_of_a_group_without_values_is_null_not_zero() -> None:
    frame = pl.DataFrame(
        {"k": ["a", "a", "b"], "i": [None, None, 5], "f": [None, None, 1.5]},
        schema={"k": pl.String, "i": pl.Int64, "f": pl.Float64},
    )

    result = run(
        "group_by",
        frame,
        keys=["k"],
        aggregations=[{"function": "sum", "column": "i"}, {"function": "sum", "column": "f"}],
    )

    assert result.rows() == [("a", None, None), ("b", 5, 1.5)]


def test_integer_sum_overflow_is_an_error_not_a_wrong_number() -> None:
    frame = pl.DataFrame({"k": ["a", "a"], "n": [2**62, 2**62]})

    with pytest.raises(NodeExecutionError):
        run("group_by", frame, keys=["k"], aggregations=[{"function": "sum", "column": "n"}])


def test_group_by_multiple_keys() -> None:
    result = run(
        "group_by", keys=["active", "age"], aggregations=[{"function": "count", "alias": "n"}]
    )

    assert result.rows() == [(True, 30, 2), (False, None, 2), (None, 25, 1), (True, 41, 1)]


@pytest.mark.parametrize(
    ("keys", "aggregations", "field"),
    [
        (["missing"], [{"function": "count"}], "keys"),
        (["name", "name"], [{"function": "count"}], "keys"),
        (["name"], [{"function": "sum", "column": "missing"}], "aggregations.0.column"),
        (["name"], [{"function": "sum", "column": "name"}], "aggregations.0.function"),
        (["name"], [{"function": "mean", "column": "joined"}], "aggregations.0.function"),
        (["name"], [{"function": "sum", "column": "active"}], "aggregations.0.function"),
        (["name"], [{"function": "max", "column": "active"}], "aggregations.0.function"),
        (["name"], [{"function": "count", "alias": "name"}], "aggregations.0.alias"),
        (["name"], [{"function": "count", "alias": "NAME"}], "aggregations.0.alias"),
        (
            ["name"],
            [{"function": "count"}, {"function": "count"}],
            "aggregations.1.alias",
        ),
        (["name"], [{"function": "count", "alias": "bad name"}], "aggregations.0.alias"),
        (["name"], [{"function": "count", "alias": "1st"}], "aggregations.0.alias"),
        (["name"], [{"function": "count", "alias": "__row_index"}], "aggregations.0.alias"),
        (["name"], [{"function": "count", "alias": 'a"; DROP'}], "aggregations.0.alias"),
    ],
)
def test_group_by_rules(keys: list[str], aggregations: list[dict[str, Any]], field: str) -> None:
    fails("group_by", field, keys=keys, aggregations=aggregations)


# --- output -----------------------------------------------------------------


def test_output_passes_data_through() -> None:
    assert run("output", dataset_name="결과 2026").equals(PEOPLE)


@pytest.mark.parametrize("name", ["   ", "bad\x00name", "rtl‮"])
def test_output_name_rules(name: str) -> None:
    fails("output", "dataset_name", dataset_name=name)


def test_output_requires_columns() -> None:
    with pytest.raises(NodeValidationError) as error:
        infer_schema(
            node("output", dataset_name="x"), {INPUT_PORT: TableSchema(())}, GraphSettings()
        )
    assert error.value.field == "input"


# --- engine guarantees ------------------------------------------------------


def test_nodes_never_modify_their_input() -> None:
    original = PEOPLE.clone()

    run("filter", column="age", operator="gt", value=0)
    run("fill_null", column="age", value=0)
    run("drop_duplicates", subset=["name"])
    run("group_by", keys=["name"], aggregations=[{"function": "count"}])

    assert PEOPLE.equals(original)


def test_results_are_deterministic() -> None:
    params: dict[str, Any] = {
        "keys": ["name"],
        "aggregations": [{"function": "sum", "column": "score"}],
    }

    first = run("group_by", **params)
    for _ in range(5):
        assert run("group_by", **params).equals(first)


def test_collect_rejects_a_schema_that_differs_from_the_inferred_one() -> None:
    with pytest.raises(NodeExecutionError):
        collect(PEOPLE.lazy().select("id"), TableSchema.of(("id", "string")))


# --- golden pipeline, cross-checked against DuckDB --------------------------

SALES = pl.DataFrame(
    {
        "order_id": [1, 2, 2, 3, 4, 5, 6, 7, 8],
        "region": ["서울", "부산", "부산", None, "서울", "대구", "부산", "서울", "대구"],
        "amount": [1200, 800, 800, None, 300, -50, 450, None, 700],
        "channel": ["web", "store", "store", "web", "web", "store", None, "web", "store"],
    }
)


def test_golden_cleaning_and_aggregation_chain() -> None:
    """filter -> fill_null -> drop_duplicates -> group_by -> select, as one chain."""
    settings = GraphSettings()
    steps: list[Node] = [
        NODE_ADAPTER.validate_python(step)
        for step in (
            {"id": "f1", "type": "filter", "params": {"column": "region", "operator": "not_null"}},
            {"id": "f2", "type": "fill_null", "params": {"column": "amount", "value": 0}},
            {
                "id": "f3",
                "type": "filter",
                "params": {"column": "amount", "operator": "gte", "value": 0},
            },
            {"id": "f4", "type": "drop_duplicates", "params": {"subset": ["order_id"]}},
            {
                "id": "f5",
                "type": "group_by",
                "params": {
                    "keys": ["region"],
                    "aggregations": [
                        {"function": "sum", "column": "amount", "alias": "total"},
                        {"function": "count", "alias": "orders"},
                        {"function": "mean", "column": "amount", "alias": "average"},
                    ],
                },
            },
            {
                "id": "f6",
                "type": "select",
                "params": {"columns": ["region", "orders", "total", "average"]},
            },
        )
    ]

    frame = SALES.lazy()
    schema = schema_of(SALES)
    for step in steps:
        output_schema = infer_schema(step, {INPUT_PORT: schema}, settings)
        frame = build(step, {INPUT_PORT: frame}, {INPUT_PORT: schema}, settings)
        schema = output_schema
    result = collect(frame, schema)

    # Hand-computed expectation.
    assert result.columns == ["region", "orders", "total", "average"]
    assert result.rows() == [
        ("서울", 3, 1500, 500.0),
        ("부산", 2, 1250, 625.0),
        ("대구", 1, 700, 700.0),
    ]

    # Independent cross-check: the same logic written in SQL and run by DuckDB.
    connection = duckdb.connect()
    connection.register("sales", SALES.with_row_index("__row_index").to_arrow())
    expected = connection.execute(
        """
        WITH cleaned AS (
            SELECT __row_index, order_id, region, coalesce(amount, 0) AS amount
            FROM sales WHERE region IS NOT NULL
        ),
        positive AS (SELECT * FROM cleaned WHERE amount >= 0),
        deduplicated AS (
            SELECT * FROM positive
            QUALIFY row_number() OVER (PARTITION BY order_id ORDER BY __row_index) = 1
        )
        SELECT region, count(*) AS orders, sum(amount) AS total, avg(amount) AS average
        FROM deduplicated GROUP BY region ORDER BY min(__row_index)
        """
    ).fetchall()
    connection.close()
    assert result.rows() == expected
