"""cast, clean_text, parse_date and compute (T32): rules, results and golden values."""

from __future__ import annotations

import datetime as dt
import itertools
from decimal import Decimal
from typing import Any

import polars as pl
import pytest

from app.domain.nodes import (
    INPUT_PORT,
    NodeExecutionError,
    NodeValidationError,
    check_conversion,
    collect,
    infer_schema,
)
from app.domain.pipeline import CastNode, GraphSettings, ParseDateNode
from tests.test_nodes import PEOPLE, fails, node, run, schema_of

TEXT = pl.DataFrame(
    {
        "raw": [" 12", "+7", "1.5", "abc", None, "9223372036854775808", "  "],
        "flag": ["true", "FALSE", " True ", "yes", None, "1", ""],
        "day": ["2026-01-31", "2026-02-30", " 2026-03-01 ", "31/01/2026", None, "2026-1-5", ""],
        "at": [
            "2026-01-31 09:30",
            "2026-01-31T09:30:05",
            "2026-01-31 09:30:05.25",
            "x",
            None,
            "2026-01-31 24:00",
            "",
        ],
    }
)
NUMBERS = pl.DataFrame(
    {
        "i": [3, -2, 9_007_199_254_740_993, None],
        "f": [1.0, 1.015, -2.5, None],
        "d": pl.Series(
            [Decimal("12.00"), Decimal("12345678901234567.89"), Decimal("-0.50"), None],
            dtype=pl.Decimal(38, 2),
        ),
        "s": ["a", None, "c", "d"],
    }
)


def incomplete(node_type: str, field: str, frame: pl.DataFrame = PEOPLE, **params: Any) -> str:
    with pytest.raises(NodeValidationError) as error:
        infer_schema(node(node_type, **params), {INPUT_PORT: schema_of(frame)}, GraphSettings())
    assert error.value.field == field
    assert error.value.incomplete is True
    return error.value.message


# --- cast ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("column", "to", "expected"),
    [
        ("raw", "integer", [12, 7, None, None, None, None, None]),
        ("raw", "float", [12.0, 7.0, 1.5, None, None, 9.223372036854776e18, None]),
        (
            "raw",
            "decimal",
            [
                Decimal("12.00"),
                Decimal("7.00"),
                Decimal("1.50"),
                None,
                None,
                Decimal("9223372036854775808.00"),
                None,
            ],
        ),
        ("flag", "boolean", [True, False, True, None, None, None, None]),
        ("day", "date", [dt.date(2026, 1, 31), None, dt.date(2026, 3, 1), None, None, None, None]),
        (
            "at",
            "datetime",
            [
                dt.datetime(2026, 1, 31, 9, 30),
                dt.datetime(2026, 1, 31, 9, 30, 5),
                dt.datetime(2026, 1, 31, 9, 30, 5, 250000),
                None,
                None,
                None,
                None,
            ],
        ),
    ],
)
def test_text_is_read_like_on_import(column: str, to: str, expected: list[Any]) -> None:
    result = run("cast", TEXT, column=column, to=to)

    assert result.columns == TEXT.columns
    assert result[column].to_list() == expected
    # The other columns are untouched.
    assert result.drop(column).equals(TEXT.drop(column))


@pytest.mark.parametrize(
    ("column", "to", "params", "expected"),
    [
        # Integers: exactly to decimal; to float as near as a float gets.
        (
            "i",
            "decimal",
            {"scale": 1},
            [Decimal("3.0"), Decimal("-2.0"), Decimal("9007199254740993.0"), None],
        ),
        ("i", "float", {}, [3.0, -2.0, 9007199254740992.0, None]),
        # A fraction is never cut off: only whole numbers become integers.
        ("f", "integer", {}, [1, None, None, None]),
        # Floats go through their shortest text, then round half to even.
        ("f", "decimal", {"scale": 2}, [Decimal("1.00"), Decimal("1.02"), Decimal("-2.50"), None]),
        ("d", "integer", {}, [12, None, None, None]),
        ("d", "float", {}, [12.0, 12345678901234568.0, -0.5, None]),
        ("d", "string", {}, ["12.00", "12345678901234567.89", "-0.50", None]),
        ("i", "string", {}, ["3", "-2", "9007199254740993", None]),
    ],
)
def test_numbers_convert_without_silent_loss(
    column: str, to: str, params: dict[str, Any], expected: list[Any]
) -> None:
    assert run("cast", NUMBERS, column=column, to=to, **params)[column].to_list() == expected


def test_dates_and_times_convert_and_print() -> None:
    frame = PEOPLE.select("joined", "seen", "at")

    assert run("cast", frame, column="joined", to="datetime")["joined"].to_list()[0] == dt.datetime(
        2026, 1, 1
    )
    seen = PEOPLE["seen"][0]
    assert run("cast", frame, column="seen", to="date")["seen"].to_list()[0] == seen.date()
    printed = run("cast", frame, column="seen", to="string")["seen"].to_list()
    assert printed[0] == seen.strftime("%Y-%m-%d %H:%M:%S")
    assert run("cast", frame, column="at", to="string")["at"].to_list()[:2] == [
        "09:00:00",
        "12:30:00",
    ]
    assert run("cast", frame, column="joined", to="string")["joined"][0] == "2026-01-01"
    assert run("cast", PEOPLE, column="active", to="string")["active"].to_list()[:3] == [
        "true",
        "false",
        None,
    ]


def test_cast_changes_only_the_type_of_its_column() -> None:
    schema = infer_schema(
        node("cast", column="age", to="decimal", scale=3),
        {INPUT_PORT: schema_of(PEOPLE)},
        GraphSettings(),
    )

    assert [(column.name, column.type) for column in schema.columns][:3] == [
        ("id", "integer"),
        ("name", "string"),
        ("age", "decimal"),
    ]
    result = run("cast", column="age", to="decimal", scale=3)
    assert result.schema["age"] == pl.Decimal(38, 3)


@pytest.mark.parametrize(
    ("params", "field", "message"),
    [
        ({"column": "nope", "to": "string"}, "column", "‘nope’ 열이 입력 데이터에 없습니다."),
        ({"column": "age", "to": "integer"}, "to", "이미 정수 열입니다."),
        ({"column": "active", "to": "integer"}, "to", "참/거짓 열은 정수(으)로 바꿀 수 없습니다."),
        ({"column": "joined", "to": "float"}, "to", "날짜 열은 실수(으)로 바꿀 수 없습니다."),
    ],
)
def test_cast_refuses_what_it_cannot_do(params: dict[str, Any], field: str, message: str) -> None:
    assert fails("cast", field, **params) == message


def test_a_new_cast_node_is_still_being_set_up() -> None:
    assert incomplete("cast", "column") == "열을 선택해 주세요."
    assert incomplete("cast", "to", column="age") == "바꿀 자료형을 선택해 주세요."


def test_the_scale_is_bounded() -> None:
    with pytest.raises(ValueError, match="scale"):
        node("cast", column="age", to="decimal", scale=19)


# --- conversion check -----------------------------------------------------------


def test_a_strict_conversion_names_the_values_it_cannot_convert() -> None:
    cast = node("cast", column="raw", to="integer", on_error="fail")
    assert isinstance(cast, CastNode)

    with pytest.raises(NodeExecutionError) as error:
        check_conversion(cast, TEXT, schema_of(TEXT))

    message = error.value.message
    assert "‘raw’ 열의 값 4개를 바꿀 수 없어" in message
    assert "예: ‘1.5’, ‘abc’, ‘9223372036854775808’" in message
    # Empty values are not failures.
    check_conversion(
        node("cast", column="raw", to="integer", on_error="fail"),  # type: ignore[arg-type]
        TEXT.filter(pl.col("raw").is_null() | pl.col("raw").is_in([" 12", "+7"])),
        schema_of(TEXT),
    )


def test_long_example_values_are_shortened() -> None:
    frame = pl.DataFrame({"day": ["x" * 100]})
    parse = node("parse_date", column="day", format="YYYYMMDD", on_error="fail")
    assert isinstance(parse, ParseDateNode)

    with pytest.raises(NodeExecutionError) as error:
        check_conversion(parse, frame, schema_of(frame))

    assert f"‘{'x' * 40}…’" in error.value.message
    assert error.value.message.startswith("날짜 해석 노드 ‘n1’")


# --- clean_text -----------------------------------------------------------------

DIRTY = pl.DataFrame(
    {
        "name": ["  Kim　 Min ", "a\t\tB", "1,000원", " ", None, "x.y*z"],
        "code": ["  ab ", "c", "d", "e", "f", "g"],
        "n": [1, 2, 3, 4, 5, 6],
    }
)


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({}, ["Kim　 Min", "a\t\tB", "1,000원", "", None, "x.y*z"]),
        ({"collapse_spaces": True}, ["Kim Min", "a B", "1,000원", "", None, "x.y*z"]),
        (
            {"case": "upper", "collapse_spaces": True},
            ["KIM MIN", "A B", "1,000원", "", None, "X.Y*Z"],
        ),
        (
            {"case": "lower", "trim": False},
            ["  kim　 min ", "a\t\tb", "1,000원", " ", None, "x.y*z"],
        ),
        # Characters are taken literally: "." and "*" are not patterns.
        ({"remove_characters": ",원.*"}, ["Kim　 Min", "a\t\tB", "1000", "", None, "xyz"]),
        ({"blank_to_null": True}, ["Kim　 Min", "a\t\tB", "1,000원", None, None, "x.y*z"]),
    ],
)
def test_text_is_cleaned_in_a_fixed_order(params: dict[str, Any], expected: list[Any]) -> None:
    result = run("clean_text", DIRTY, columns=["name"], **params)

    assert result["name"].to_list() == expected
    assert result.drop("name").equals(DIRTY.drop("name"))


def test_several_columns_are_cleaned_the_same_way() -> None:
    result = run("clean_text", DIRTY, columns=["name", "code"], case="upper")

    assert result["code"].to_list()[:2] == ["AB", "C"]


def test_clean_text_rules() -> None:
    assert (
        incomplete("clean_text", "columns", DIRTY) == "정리할 문자열 열을 하나 이상 선택해 주세요."
    )
    assert (
        incomplete("clean_text", "trim", DIRTY, columns=["name"], trim=False)
        == "할 정리를 하나 이상 골라 주세요."
    )
    assert "문자열 열만 정리할 수 있습니다" in fails("clean_text", "columns", DIRTY, columns=["n"])
    assert fails("clean_text", "columns", DIRTY, columns=["name", "name"]) == (
        "‘name’ 열을 두 번 지정했습니다."
    )


# --- parse_date -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("date_format", "texts", "expected"),
    [
        (
            "YYYY-MM-DD",
            ["2026-01-31", "2026-1-5", "2026-02-30", "26-01-31"],
            [dt.date(2026, 1, 31), dt.date(2026, 1, 5), None, None],
        ),
        ("YYYY/MM/DD", ["2026/01/31", "2026-01-31"], [dt.date(2026, 1, 31), None]),
        ("YYYY.MM.DD", ["2026.01.31", "2026.13.01"], [dt.date(2026, 1, 31), None]),
        ("YYYYMMDD", ["20260131", "2026013"], [dt.date(2026, 1, 31), None]),
        ("DD/MM/YYYY", ["31/01/2026", "1/2/2026"], [dt.date(2026, 1, 31), dt.date(2026, 2, 1)]),
        ("MM/DD/YYYY", ["01/31/2026", "1/2/2026"], [dt.date(2026, 1, 31), dt.date(2026, 1, 2)]),
        (
            "YYYY년 MM월 DD일",
            ["2026년 1월 31일", " 2026년 01월 05일 "],
            [dt.date(2026, 1, 31), dt.date(2026, 1, 5)],
        ),
        (
            "YYYY-MM-DD HH:mm",
            ["2026-01-31 9:05", "2026-01-31 24:00"],
            [dt.datetime(2026, 1, 31, 9, 5), None],
        ),
        (
            "YYYY-MM-DD HH:mm:ss",
            ["2026-01-31 09:05:07", "2026-01-31 09:05"],
            [dt.datetime(2026, 1, 31, 9, 5, 7), None],
        ),
        (
            "YYYY/MM/DD HH:mm:ss",
            ["2026/01/31 23:59:59"],
            [dt.datetime(2026, 1, 31, 23, 59, 59)],
        ),
    ],
)
def test_dates_are_read_in_the_chosen_format(
    date_format: str, texts: list[str], expected: list[Any]
) -> None:
    frame = pl.DataFrame({"t": texts})

    assert run("parse_date", frame, column="t", format=date_format)["t"].to_list() == expected


def test_a_parsed_date_may_go_to_a_new_column() -> None:
    frame = pl.DataFrame({"t": ["2026-01-31", None], "n": [1, 2]})

    result = run("parse_date", frame, column="t", format="YYYY-MM-DD", new_column="day")

    assert result.columns == ["t", "n", "day"]
    assert result["t"].to_list() == ["2026-01-31", None]
    assert result["day"].to_list() == [dt.date(2026, 1, 31), None]


def test_parse_date_rules() -> None:
    frame = pl.DataFrame({"t": ["2026-01-31"], "when": [dt.date(2026, 1, 1)]})

    assert incomplete("parse_date", "column", frame) == "열을 선택해 주세요."
    assert incomplete("parse_date", "format", frame, column="t") == "날짜 형식을 선택해 주세요."
    assert "이미 날짜 열입니다" in fails(
        "parse_date", "column", frame, column="when", format="YYYYMMDD"
    )
    assert fails(
        "parse_date", "new_column", frame, column="t", format="YYYYMMDD", new_column="WHEN"
    ) == ("‘WHEN’ 열이 이미 있습니다.")
    assert "열 이름으로 쓸 수 없습니다" in fails(
        "parse_date", "new_column", frame, column="t", format="YYYYMMDD", new_column="1day"
    )
    with pytest.raises(ValueError, match="format"):
        node("parse_date", column="t", format="%Y")


# --- compute --------------------------------------------------------------------


def compute(frame: pl.DataFrame = NUMBERS, **params: Any) -> pl.Series:
    return run("compute", frame, new_column="out", **params)["out"]


def test_integer_arithmetic_is_exact() -> None:
    assert compute(operation="add", left="i", right_value=1).to_list() == [
        4,
        -1,
        9_007_199_254_740_994,
        None,
    ]
    assert compute(NUMBERS.head(2), operation="multiply", left="i", right_column="i").to_list() == [
        9,
        4,
    ]
    assert compute(operation="subtract", left="i", right_value=3).dtype == pl.Int64


def test_an_integer_overflow_fails_instead_of_wrapping_around() -> None:
    frame = pl.DataFrame({"i": [2**62]})

    with pytest.raises(NodeExecutionError):
        compute(frame, operation="multiply", left="i", right_value=4)


def test_floats_and_division() -> None:
    assert compute(operation="add", left="i", right_column="f").to_list()[:2] == [
        4.0,
        pytest.approx(-0.985),
    ]
    assert compute(operation="divide", left="i", right_value=2).to_list()[:2] == [1.5, -1.0]
    # Dividing by zero gives an empty value, not infinity.
    frame = pl.DataFrame({"a": [1, 2], "b": [0, 4]})
    assert compute(frame, operation="divide", left="a", right_column="b").to_list() == [None, 0.5]


def test_decimal_arithmetic_keeps_every_digit() -> None:
    added = compute(operation="add", left="d", right_value="0.125")
    assert added.to_list()[:2] == [Decimal("12.125"), Decimal("12345678901234568.015")]
    product = compute(operation="multiply", left="d", right_value="1.5")
    assert product.dtype == pl.Decimal(38, 3)
    assert product.to_list()[:3] == [
        Decimal("18.000"),
        Decimal("18518518351851851.835"),
        Decimal("-0.750"),
    ]
    assert compute(operation="subtract", left="d", right_column="i").to_list()[0] == Decimal("9.00")
    # With a float the result is a float.
    assert compute(operation="add", left="d", right_column="f").dtype == pl.Float64


def test_concat_joins_any_two_values() -> None:
    joined = compute(operation="concat", left="s", right_column="i", separator="-")
    assert joined.to_list() == ["a-3", None, "c-9007199254740993", None]
    assert compute(operation="concat", left="d", right_value="원").to_list()[0] == "12.00원"


def test_compute_rules() -> None:
    assert incomplete("compute", "left", NUMBERS) == "열을 선택해 주세요."
    assert incomplete("compute", "right_value", NUMBERS, left="i") == (
        "오른쪽 열을 고르거나 값을 입력해 주세요."
    )
    assert incomplete("compute", "new_column", NUMBERS, left="i", right_value=1) == (
        "새 열 이름을 입력해 주세요."
    )
    assert "숫자 열을 골라 주세요" in fails(
        "compute", "left", NUMBERS, left="s", right_value=1, new_column="x"
    )
    assert "숫자 열을 골라 주세요" in fails(
        "compute", "right_column", NUMBERS, left="i", right_column="s", new_column="x"
    )
    assert fails("compute", "right_value", NUMBERS, left="i", right_value="1", new_column="x") == (
        "계산할 숫자를 입력해 주세요."
    )
    assert fails("compute", "right_value", NUMBERS, left="i", right_value=True, new_column="x") == (
        "계산할 숫자를 입력해 주세요."
    )
    assert fails(
        "compute",
        "right_value",
        NUMBERS,
        operation="concat",
        left="s",
        right_value=1,
        new_column="x",
    ) == ("이어 붙일 글자를 입력해 주세요.")
    assert fails("compute", "new_column", NUMBERS, left="i", right_value=1, new_column="I") == (
        "‘I’ 열이 이미 있습니다."
    )


def test_compute_output_types() -> None:
    schema = schema_of(NUMBERS)

    def result_type(**params: Any) -> str:
        output = infer_schema(
            node("compute", new_column="out", **params), {INPUT_PORT: schema}, GraphSettings()
        )
        return output.columns[-1].type

    assert result_type(left="i", right_value=1) == "integer"
    assert result_type(left="i", right_value=1.5) == "float"
    assert result_type(left="d", right_column="i") == "decimal"
    assert result_type(left="i", operation="divide", right_value=2) == "float"
    assert result_type(left="s", operation="concat", right_column="i") == "string"


def test_results_have_exactly_the_inferred_schema() -> None:
    cases: list[tuple[str, pl.DataFrame, dict[str, Any]]] = [
        ("cast", TEXT, {"column": "raw", "to": "decimal", "scale": 4}),
        ("clean_text", DIRTY, {"columns": ["name"], "blank_to_null": True}),
        ("parse_date", TEXT, {"column": "at", "format": "YYYY-MM-DD HH:mm"}),
        (
            "compute",
            NUMBERS,
            {"left": "d", "right_column": "d", "operation": "multiply", "new_column": "x"},
        ),
    ]
    for node_type, frame, params in cases:
        parsed = node(node_type, **params)
        schemas = {INPUT_PORT: schema_of(frame)}
        expected = infer_schema(parsed, schemas, GraphSettings())
        from app.domain.nodes import build

        # ``collect`` checks the frame against the inferred schema.
        collect(build(parsed, {INPUT_PORT: frame.lazy()}, schemas, GraphSettings()), expected)


# --- through a pipeline run -----------------------------------------------------------


def _graph(version_id: str, *middle: dict[str, Any]) -> dict[str, Any]:
    nodes = [
        {"id": "src", "type": "source", "params": {"dataset_version_id": version_id}},
        *middle,
        {"id": "out", "type": "output", "params": {"dataset_name": "정리 결과"}},
    ]
    ids = [item["id"] for item in nodes]
    return {
        "schema_version": 1,
        "nodes": nodes,
        "edges": [{"source": a, "target": b} for a, b in itertools.pairwise(ids)],
    }


MESSY_CSV = (
    b"id,price,day,memo\n1, 1;200 ,2026.01.31,  a  b \n2,300,2026.02.01,c\n3,N/A,2026.13.01,\n"
)


def test_a_pipeline_cleans_converts_and_computes(client: Any) -> None:
    from tests.test_pipelines import create_pipeline, import_sales, preview
    from tests.test_pipelines import run as run_pipeline

    version = import_sales(client, MESSY_CSV, "messy.csv")["version"]
    graph = _graph(
        version["id"],
        {
            "id": "clean",
            "type": "clean_text",
            "params": {
                "columns": ["price", "memo"],
                "remove_characters": ";",
                "collapse_spaces": True,
                "blank_to_null": True,
            },
        },
        {"id": "num", "type": "cast", "params": {"column": "price", "to": "integer"}},
        {"id": "day", "type": "parse_date", "params": {"column": "day", "format": "YYYY.MM.DD"}},
        {
            "id": "tax",
            "type": "compute",
            "params": {
                "new_column": "with_tax",
                "operation": "multiply",
                "left": "price",
                "right_value": 1.1,
            },
        },
    )
    pipeline = create_pipeline(client, graph, name="정리")

    validation = client.post(f"/api/v1/pipelines/{pipeline['id']}/validate").json()
    assert validation["valid"] is True, validation["issues"]
    assert [(c["name"], c["type"]) for c in validation["output_columns"]] == [
        ("id", "integer"),
        ("price", "integer"),
        ("day", "date"),
        ("memo", "string"),
        ("with_tax", "float"),
    ]
    finished = run_pipeline(client, pipeline["id"])
    assert finished["status"] == "succeeded", finished
    rows = preview(client, finished["output_dataset_id"], finished["output_version_id"])
    assert [row[:4] for row in rows] == [
        [1, 1200, "2026-01-31", "a b"],
        [2, 300, "2026-02-01", "c"],
        [3, None, None, None],
    ]
    assert rows[0][4] == pytest.approx(1320.0)


def test_a_strict_conversion_stops_the_run_and_publishes_nothing(client: Any, app: Any) -> None:
    from tests.test_pipelines import create_pipeline, import_sales
    from tests.test_pipelines import run as run_pipeline

    version = import_sales(client, MESSY_CSV, "messy.csv")["version"]
    graph = _graph(
        version["id"],
        {
            "id": "num",
            "type": "cast",
            "params": {"column": "price", "to": "integer", "on_error": "fail"},
        },
    )
    pipeline = create_pipeline(client, graph, name="엄격")
    tables = app.state.analytics_store.list_tables()

    finished = run_pipeline(client, pipeline["id"])

    assert finished["status"] == "failed"
    assert finished["error_code"] == "PIPELINE_FAILED"
    assert "‘price’ 열의 값 2개를 바꿀 수 없어" in finished["error_message"]
    assert "예: ‘ 1;200 ’, ‘N/A’" in finished["error_message"]
    assert app.state.analytics_store.list_tables() == tables
