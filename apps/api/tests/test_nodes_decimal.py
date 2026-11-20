"""Decimal columns through every node: no digit is lost or rounded (ADR-017)."""

from __future__ import annotations

from decimal import Decimal
from typing import Any

import polars as pl
import pytest

from app.domain.nodes import (
    NodeExecutionError,
    NodeValidationError,
    TableSchema,
    build,
    coerce_literal,
    collect,
    dtype_matches,
    infer_schema,
)
from app.domain.pipeline import GraphSettings
from tests.test_nodes import fails, node, run
from tests.test_nodes_advanced import join

INPUT = "input"
BIG = "12345678901234567.89"


def decimals(values: list[str | None], scale: int = 2) -> pl.Series:
    return pl.Series(values, dtype=pl.String).cast(pl.Decimal(38, scale))


AMOUNTS = pl.DataFrame(
    {
        "g": ["a", "a", "b", "b", "c"],
        "amount": decimals([BIG, "0.11", "-1.50", None, "2.00"]),
    }
)


def values(frame: pl.DataFrame, column: str = "amount") -> list[Any]:
    return frame[column].to_list()


# --- literals ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("literal", "expected"),
    [
        (BIG, Decimal(BIG)),
        ("  -0.5 ", Decimal("-0.5")),
        (".25", Decimal("0.25")),
        (7, Decimal(7)),
        # A float is taken as its shortest text, not its binary expansion.
        (0.1, Decimal("0.1")),
        ("1" * 38, Decimal("1" * 38)),
    ],
)
def test_decimal_literals_keep_every_digit(literal: Any, expected: Decimal) -> None:
    value = coerce_literal(literal, "decimal", "n1", "value")

    assert value == expected
    assert isinstance(value, Decimal)


@pytest.mark.parametrize(
    "literal", ["1e5", "abc", "", "1" * 39, "0." + "1" * 39, True, float("nan"), "１２"]
)
def test_decimal_literals_refuse_what_is_not_fixed_point(literal: Any) -> None:
    with pytest.raises(NodeValidationError) as error:
        coerce_literal(literal, "decimal", "n1", "value")
    assert error.value.message == "정밀 소수 열에 맞는 값이 아닙니다."


# --- nodes ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("operator", "value", "expected"),
    [
        ("eq", BIG, [Decimal(BIG)]),
        ("gt", "2", [Decimal(BIG)]),
        ("gte", "2", [Decimal(BIG), Decimal("2.00")]),
        # A literal with more digits after the point still compares exactly.
        ("lt", "0.111", [Decimal("0.11"), Decimal("-1.50")]),
        ("ne", "0.110", [Decimal(BIG), Decimal("-1.50"), Decimal("2.00")]),
        ("in", [BIG, "2"], [Decimal(BIG), Decimal("2.00")]),
    ],
)
def test_filter_compares_decimals_exactly(operator: str, value: Any, expected: list[Any]) -> None:
    result = run("filter", AMOUNTS, column="amount", operator=operator, value=value)

    assert values(result) == expected
    assert result.schema["amount"] == pl.Decimal(38, 2)


def test_fill_null_with_a_longer_fraction_widens_the_scale() -> None:
    result = run("fill_null", AMOUNTS, column="amount", value="0.125")

    assert values(result) == [
        Decimal(BIG),
        Decimal("0.11"),
        Decimal("-1.50"),
        Decimal("0.125"),
        Decimal("2.00"),
    ]
    assert result.schema["amount"] == pl.Decimal(38, 3)


def test_group_by_sums_decimals_exactly_and_averages_as_float() -> None:
    result = run(
        "group_by",
        AMOUNTS,
        keys=["g"],
        aggregations=[
            {"function": "sum", "column": "amount", "alias": "total"},
            {"function": "mean", "column": "amount", "alias": "average"},
            {"function": "min", "column": "amount", "alias": "low"},
            {"function": "max", "column": "amount", "alias": "high"},
        ],
    )

    assert result.rows() == [
        ("a", Decimal("12345678901234568.00"), 6172839450617284.0, Decimal("0.11"), Decimal(BIG)),
        ("b", Decimal("-1.50"), -1.5, Decimal("-1.50"), Decimal("-1.50")),
        ("c", Decimal("2.00"), 2.0, Decimal("2.00"), Decimal("2.00")),
    ]
    assert dict(result.schema) == {
        "g": pl.String,
        "total": pl.Decimal(38, 2),
        "average": pl.Float64,
        "low": pl.Decimal(38, 2),
        "high": pl.Decimal(38, 2),
    }


def test_group_by_decimal_sum_beyond_38_digits_fails_instead_of_wrapping() -> None:
    widest = "9" * 36 + ".99"
    frame = pl.DataFrame({"g": ["a", "a"], "amount": decimals([widest, widest])})

    with pytest.raises(NodeExecutionError, match="합계가 표현 범위를 넘었을 수 있습니다"):
        run(
            "group_by",
            frame,
            keys=["g"],
            aggregations=[{"function": "sum", "column": "amount", "alias": "total"}],
        )


def test_sort_and_drop_duplicates_keep_decimal_values() -> None:
    sorted_rows = run("sort", AMOUNTS, keys=[{"column": "amount", "descending": True}])
    unique = run(
        "drop_duplicates",
        pl.DataFrame({"amount": decimals(["1.10", "1.10", BIG])}),
    )

    assert values(sorted_rows) == [
        Decimal(BIG),
        Decimal("2.00"),
        Decimal("0.11"),
        Decimal("-1.50"),
        None,
    ]
    assert values(unique) == [Decimal("1.10"), Decimal(BIG)]


def test_join_matches_decimal_keys_of_different_scales() -> None:
    left = pl.DataFrame({"code": decimals(["1.5", BIG, "3"], 2), "qty": [1, 2, 3]})
    right = pl.DataFrame({"code": decimals(["1.500", BIG, "9"], 3), "label": ["x", "y", "z"]})

    result = join(left, right, how="inner", keys=[{"left": "code", "right": "code"}])

    assert result.rows() == [(Decimal("1.500"), 1, "x"), (Decimal(BIG), 2, "y")]


@pytest.mark.parametrize("how", ["left", "right", "full"])
def test_outer_joins_on_decimal_keys_of_different_scales(how: str) -> None:
    left = pl.DataFrame({"code": decimals(["1.5", "2"], 1), "qty": [1, 2]})
    right = pl.DataFrame({"code": decimals(["1.50", "3"], 2), "label": ["x", "y"]})

    result = join(left, right, how=how, keys=[{"left": "code", "right": "code"}])

    matched = (Decimal("1.50"), 1, "x")
    assert matched in result.rows()


def test_sum_and_mean_are_offered_for_decimal_columns_but_not_for_text() -> None:
    message = fails(
        "group_by",
        "aggregations.0.function",
        pl.DataFrame({"g": ["a"], "t": ["x"]}),
        keys=["g"],
        aggregations=[{"function": "sum", "column": "t", "alias": "total"}],
    )

    assert "숫자 열" in message


def test_a_decimal_result_must_really_be_decimal() -> None:
    schema = TableSchema.of(("amount", "decimal"))

    assert schema.matches({"amount": pl.Decimal(38, 4)})
    assert not schema.matches({"amount": pl.Float64()})
    assert not schema.matches({"amount": pl.Decimal(10, 2)})
    assert dtype_matches(pl.Decimal(38, 0), "decimal")


def test_collect_refuses_a_float_where_a_decimal_was_inferred() -> None:
    frame = pl.DataFrame({"amount": [1.5]})
    parsed = node("select", columns=["amount"])
    schemas = {INPUT: TableSchema.of(("amount", "decimal"))}
    output = infer_schema(parsed, schemas, GraphSettings())

    with pytest.raises(NodeExecutionError):
        collect(build(parsed, {INPUT: frame.lazy()}, schemas, GraphSettings()), output)
