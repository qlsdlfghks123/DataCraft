"""rename, sort, drop_null and join: rules, result shape and golden results."""

from __future__ import annotations

import datetime as dt
from typing import Any

import duckdb
import polars as pl
import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from app.domain.nodes import (
    LEFT_PORT,
    RIGHT_PORT,
    NodeExecutionError,
    NodeValidationError,
    TableSchema,
    build,
    collect,
    infer_schema,
    join_row_count,
)
from app.domain.pipeline import GraphSettings, JoinNode
from tests.test_nodes import PEOPLE, fails, node, run, schema_of

SETTINGS = GraphSettings()


# --- rename -----------------------------------------------------------------


def test_rename_changes_names_and_nothing_else() -> None:
    result = run(
        "rename",
        renames=[{"column": "name", "new_name": "이름"}, {"column": "age", "new_name": "나이"}],
    )

    assert result.columns == ["id", "이름", "나이", "score", "active", "joined", "seen", "at"]
    assert result.rename({"이름": "name", "나이": "age"}).equals(PEOPLE)


def test_rename_can_swap_two_names() -> None:
    result = run(
        "rename",
        renames=[{"column": "id", "new_name": "age"}, {"column": "age", "new_name": "id"}],
    )

    assert result.columns[:3] == ["age", "name", "id"]
    assert result["age"].to_list() == PEOPLE["id"].to_list()
    assert result["id"].to_list() == PEOPLE["age"].to_list()


def test_rename_may_change_only_the_letter_case() -> None:
    assert run("rename", renames=[{"column": "name", "new_name": "Name"}]).columns[1] == "Name"


@pytest.mark.parametrize(
    ("renames", "field"),
    [
        ([], "renames"),
        ([{"column": "", "new_name": "x"}], "renames.0.column"),
        ([{"column": "nope", "new_name": "x"}], "renames.0.column"),
        ([{"column": "name", "new_name": ""}], "renames.0.new_name"),
        ([{"column": "name", "new_name": "name"}], "renames.0.new_name"),
        ([{"column": "name", "new_name": "full name"}], "renames.0.new_name"),
        ([{"column": "name", "new_name": "1st"}], "renames.0.new_name"),
        ([{"column": "name", "new_name": "__row_index"}], "renames.0.new_name"),
        # Already used by another column, also when only the case differs.
        ([{"column": "name", "new_name": "age"}], "renames.0.new_name"),
        ([{"column": "name", "new_name": "AGE"}], "renames.0.new_name"),
        (
            [{"column": "id", "new_name": "x"}, {"column": "name", "new_name": "X"}],
            "renames.0.new_name",
        ),
        (
            [{"column": "name", "new_name": "a"}, {"column": "name", "new_name": "b"}],
            "renames.1.column",
        ),
    ],
)
def test_rename_rules(renames: list[dict[str, str]], field: str) -> None:
    fails("rename", field, renames=renames)


# --- sort -------------------------------------------------------------------


def ids(result: pl.DataFrame) -> list[int]:
    return result["id"].to_list()


def test_sort_ascending_puts_empty_values_last_by_default() -> None:
    assert ids(run("sort", keys=[{"column": "age"}])) == [3, 1, 6, 4, 2, 5]


def test_sort_descending_still_follows_the_null_placement() -> None:
    assert ids(run("sort", keys=[{"column": "age", "descending": True}])) == [4, 1, 6, 3, 2, 5]
    assert ids(run("sort", keys=[{"column": "age", "descending": True}], nulls="first")) == [
        2,
        5,
        4,
        1,
        6,
        3,
    ]


def test_sort_by_several_keys_in_order_of_precedence() -> None:
    result = run(
        "sort", keys=[{"column": "name"}, {"column": "score", "descending": True}], nulls="first"
    )

    assert result.select("name", "score").rows() == [
        (None, None),
        ("choi", 0.0),
        ("kim", 1.5),
        ("lee", 2.5),
        ("lee", 2.5),
        ("park", 4.0),
    ]


def test_sort_is_stable() -> None:
    # Rows 2 and 5 have the same name and score: they keep their input order.
    assert ids(run("sort", keys=[{"column": "name"}])) == [6, 1, 2, 5, 4, 3]
    reversed_people = PEOPLE.reverse()
    assert ids(run("sort", reversed_people, keys=[{"column": "name"}])) == [6, 1, 5, 2, 4, 3]


@pytest.mark.parametrize(
    ("column", "expected"),
    [
        ("active", [2, 5, 1, 4, 6, 3]),
        ("joined", [4, 1, 2, 5, 6, 3]),
        ("seen", [1, 3, 4, 6, 2, 5]),
        ("at", [4, 1, 2, 6, 3, 5]),
    ],
)
def test_every_type_can_be_sorted(column: str, expected: list[int]) -> None:
    assert ids(run("sort", keys=[{"column": column}])) == expected


def test_sort_treats_nan_as_a_value_above_every_number() -> None:
    frame = pl.DataFrame({"id": [1, 2, 3, 4], "x": [2.0, float("nan"), None, -1.0]})

    assert ids(run("sort", frame, keys=[{"column": "x"}])) == [4, 1, 2, 3]


@pytest.mark.parametrize(
    ("keys", "field"),
    [
        ([], "keys"),
        ([{"column": ""}], "keys.0.column"),
        ([{"column": "nope"}], "keys.0.column"),
        ([{"column": "age"}, {"column": "age", "descending": True}], "keys.1.column"),
    ],
)
def test_sort_rules(keys: list[dict[str, Any]], field: str) -> None:
    fails("sort", field, keys=keys)


# --- drop_null --------------------------------------------------------------


def test_drop_null_on_chosen_columns_keeps_order() -> None:
    assert ids(run("drop_null", subset=["age"])) == [1, 3, 4, 6]
    assert ids(run("drop_null", subset=["age", "name"])) == [1, 4, 6]


def test_drop_null_on_every_column() -> None:
    assert ids(run("drop_null")) == [1, 4, 6]
    assert ids(run("drop_null", subset=None)) == [1, 4, 6]


def test_drop_null_keeps_nan_because_it_is_a_value() -> None:
    frame = pl.DataFrame({"id": [1, 2, 3], "x": [1.0, float("nan"), None]})

    assert ids(run("drop_null", frame)) == [1, 2]


@pytest.mark.parametrize(
    "subset", [[], ["nope"], ["age", "age"]], ids=["empty", "unknown", "repeated"]
)
def test_drop_null_rules(subset: list[str]) -> None:
    fails("drop_null", "subset", subset=subset)


# --- join -------------------------------------------------------------------

ORDERS = pl.DataFrame(
    {
        "order_id": [1, 2, 3, 4, 5, 6],
        "product_id": [10, 20, 20, None, 40, 10],
        "qty": [1, 2, 3, 4, 5, 6],
        "name": ["a", "b", "c", "d", "e", "f"],
    }
)
PRODUCTS = pl.DataFrame(
    {
        "id": [20, 10, 30, None, 20],
        "name": ["펜", "공책", "자", "이름 없음", "펜(구형)"],
        "price": [500, 1500, 800, 1, 450],
    }
)


def join(
    left: pl.DataFrame = ORDERS, right: pl.DataFrame = PRODUCTS, **params: Any
) -> pl.DataFrame:
    parsed = node("join", **params)
    schemas = {LEFT_PORT: schema_of(left), RIGHT_PORT: schema_of(right)}
    output_schema = infer_schema(parsed, schemas, SETTINGS)
    frames = {LEFT_PORT: left.lazy(), RIGHT_PORT: right.lazy()}
    result = collect(build(parsed, frames, schemas, SETTINGS), output_schema)
    assert isinstance(parsed, JoinNode)
    # The row count predicted before joining is exact.
    assert join_row_count(parsed, left, right) == result.height
    return result


def join_fails(
    field: str, left: pl.DataFrame = ORDERS, right: pl.DataFrame = PRODUCTS, **params: Any
) -> str:
    schemas = {LEFT_PORT: schema_of(left), RIGHT_PORT: schema_of(right)}
    with pytest.raises(NodeValidationError) as error:
        infer_schema(node("join", **params), schemas, SETTINGS)
    assert error.value.field == field
    return error.value.message


KEY = [{"left": "product_id", "right": "id"}]
# (order_id, product_id, qty, name, name_right, price)
MATCHED = [
    (1, 10, 1, "a", "공책", 1500),
    (2, 20, 2, "b", "펜", 500),
    (2, 20, 2, "b", "펜(구형)", 450),
    (3, 20, 3, "c", "펜", 500),
    (3, 20, 3, "c", "펜(구형)", 450),
    (6, 10, 6, "f", "공책", 1500),
]
LEFT_ONLY = {4: (4, None, 4, "d", None, None), 5: (5, 40, 5, "e", None, None)}


def test_inner_join_keeps_matching_rows_in_left_order() -> None:
    result = join(how="inner", keys=KEY)

    assert result.columns == ["order_id", "product_id", "qty", "name", "name_right", "price"]
    assert result.rows() == MATCHED


def test_left_join_keeps_every_left_row() -> None:
    result = join(how="left", keys=KEY)

    assert result.rows() == [*MATCHED[:5], LEFT_ONLY[4], LEFT_ONLY[5], MATCHED[5]]


def test_right_join_keeps_every_right_row_in_right_order() -> None:
    result = join(how="right", keys=KEY)

    # Same columns as every other join type; the key shows the right side's
    # value where no left row matched.
    assert result.columns == ["order_id", "product_id", "qty", "name", "name_right", "price"]
    assert result.rows() == [
        (2, 20, 2, "b", "펜", 500),
        (3, 20, 3, "c", "펜", 500),
        (1, 10, 1, "a", "공책", 1500),
        (6, 10, 6, "f", "공책", 1500),
        (None, 30, None, None, "자", 800),
        (None, None, None, None, "이름 없음", 1),
        (2, 20, 2, "b", "펜(구형)", 450),
        (3, 20, 3, "c", "펜(구형)", 450),
    ]


def test_full_join_appends_unmatched_right_rows() -> None:
    result = join(how="full", keys=KEY)

    assert result.rows() == [
        *MATCHED[:5],
        LEFT_ONLY[4],
        LEFT_ONLY[5],
        MATCHED[5],
        (None, 30, None, None, "자", 800),
        (None, None, None, None, "이름 없음", 1),
    ]


def test_an_empty_key_never_matches() -> None:
    # Both inputs have a row with an empty key; they are not joined to each other.
    inner = join(how="inner", keys=KEY)

    assert 4 not in inner["order_id"].to_list()
    assert "이름 없음" not in inner["name_right"].to_list()


@pytest.mark.parametrize("how", ["inner", "left", "right", "full"])
def test_join_matches_the_same_join_in_duckdb(how: str) -> None:
    result = join(how=how, keys=KEY)

    connection = duckdb.connect()
    connection.register("orders", ORDERS.with_row_index("l").to_arrow())
    connection.register("products", PRODUCTS.with_row_index("r").to_arrow())
    first, second = ("r", "l") if how == "right" else ("l", "r")
    expected = connection.execute(
        f"""
        SELECT o.order_id, coalesce(o.product_id, p.id), o.qty, o.name, p.name, p.price
        FROM orders o {how.upper()} JOIN products p ON o.product_id = p.id
        ORDER BY {first} NULLS LAST, {second} NULLS LAST
        """
    ).fetchall()
    connection.close()

    assert result.rows() == expected


def test_join_on_several_keys_and_same_named_keys() -> None:
    left = pl.DataFrame({"a": [1, 1, 2], "b": ["x", "y", "x"], "v": [1, 2, 3]})
    right = pl.DataFrame({"a": [1, 2, 2], "b": ["y", "x", "z"], "w": [10, 20, 30]})

    result = join(
        left,
        right,
        how="full",
        keys=[{"left": "a", "right": "a"}, {"left": "b", "right": "b"}],
    )

    assert result.columns == ["a", "b", "v", "w"]
    assert result.rows() == [
        (1, "x", 1, None),
        (1, "y", 2, 10),
        (2, "x", 3, 20),
        (2, "z", None, 30),
    ]


def test_a_table_can_be_joined_with_itself() -> None:
    result = join(ORDERS, ORDERS, how="inner", keys=[{"left": "order_id", "right": "order_id"}])

    assert result.columns == [
        "order_id",
        "product_id",
        "qty",
        "name",
        "product_id_right",
        "qty_right",
        "name_right",
    ]
    assert result.height == ORDERS.height


def test_join_keeps_every_column_type() -> None:
    result = join(
        PEOPLE, PEOPLE, how="left", keys=[{"left": "id", "right": "id"}], right_suffix="_2"
    )

    assert (
        result.select(pl.col("^.*_2$"))
        .rename(lambda name: name.removesuffix("_2"))
        .equals(PEOPLE.drop("id"))
    )


@pytest.mark.parametrize("column", ["name", "score", "active", "joined", "seen", "at"])
def test_every_type_can_be_a_join_key(column: str) -> None:
    result = join(
        PEOPLE, PEOPLE, how="inner", keys=[{"left": column, "right": column}], right_suffix="_r"
    )

    values = PEOPLE[column].drop_nulls().to_list()
    assert result.height == sum(values.count(value) for value in values)


def test_join_result_can_be_empty() -> None:
    right = PRODUCTS.filter(pl.col("id") > 1000)

    assert join(ORDERS, right, how="inner", keys=KEY).height == 0
    assert join(ORDERS, right, how="left", keys=KEY).height == ORDERS.height


def test_repeated_keys_multiply_rows_and_the_count_is_known_beforehand() -> None:
    left = pl.DataFrame({"k": [1] * 300, "v": list(range(300))})
    right = pl.DataFrame({"k": [1] * 200, "w": list(range(200))})
    parsed = node("join", how="inner", keys=[{"left": "k", "right": "k"}])
    assert isinstance(parsed, JoinNode)

    assert join_row_count(parsed, left, right) == 60_000
    assert join(left, right, how="inner", keys=[{"left": "k", "right": "k"}]).height == 60_000


@pytest.mark.parametrize(
    ("params", "field"),
    [
        ({"keys": []}, "keys"),
        ({"keys": [{"left": "", "right": "id"}]}, "keys.0.left"),
        ({"keys": [{"left": "nope", "right": "id"}]}, "keys.0.left"),
        ({"keys": [{"left": "product_id", "right": ""}]}, "keys.0.right"),
        ({"keys": [{"left": "product_id", "right": "nope"}]}, "keys.0.right"),
        # A right column is looked up on the right side only.
        ({"keys": [{"left": "product_id", "right": "qty"}]}, "keys.0.right"),
        # Integer key against a text key.
        ({"keys": [{"left": "product_id", "right": "name"}]}, "keys.0.right"),
        (
            {
                "keys": [
                    {"left": "product_id", "right": "id"},
                    {"left": "product_id", "right": "price"},
                ]
            },
            "keys.1.left",
        ),
        (
            {"keys": [{"left": "product_id", "right": "id"}, {"left": "qty", "right": "id"}]},
            "keys.1.right",
        ),
        # Both sides have "name": without a suffix the result would have it twice.
        ({"keys": KEY, "right_suffix": ""}, "right_suffix"),
        ({"keys": KEY, "right_suffix": " x"}, "right_suffix"),
    ],
)
def test_join_rules(params: dict[str, Any], field: str) -> None:
    join_fails(field, **params)


def test_join_key_types_are_never_converted() -> None:
    right = PRODUCTS.with_columns(pl.col("id").cast(pl.Float64))

    message = join_fails("keys.0.right", ORDERS, right, keys=KEY)

    assert "정수" in message
    assert "실수" in message


def test_join_refuses_a_suffixed_name_that_is_already_taken() -> None:
    left = ORDERS.rename({"qty": "NAME_RIGHT"})

    assert "name_right" in join_fails("right_suffix", left, PRODUCTS, keys=KEY)


def test_join_suffix_is_not_needed_without_a_name_clash() -> None:
    result = join(ORDERS.drop("name"), PRODUCTS, how="inner", keys=KEY, right_suffix="")

    assert result.columns == ["order_id", "product_id", "qty", "name", "price"]


def test_join_never_modifies_its_inputs() -> None:
    orders, products = ORDERS.clone(), PRODUCTS.clone()

    for how in ("inner", "left", "right", "full"):
        join(how=how, keys=KEY)

    assert ORDERS.equals(orders)
    assert PRODUCTS.equals(products)


KEY_VALUES = st.none() | st.integers(0, 4)


@settings(
    max_examples=150,
    deadline=None,
    derandomize=True,
    database=None,
    suppress_health_check=[HealthCheck.too_slow],
)
@given(
    st.lists(st.tuples(KEY_VALUES, KEY_VALUES), max_size=7),
    st.lists(st.tuples(KEY_VALUES, KEY_VALUES), max_size=7),
    st.sampled_from(["inner", "left", "right", "full"]),
    st.booleans(),
)
def test_property_join_shape_and_row_count_hold_for_any_keys(
    left_rows: list[tuple[int | None, int | None]],
    right_rows: list[tuple[int | None, int | None]],
    how: str,
    two_keys: bool,
) -> None:
    schema = {"a": pl.Int64(), "b": pl.Int64(), "v": pl.Int64()}
    left = pl.DataFrame(
        {
            "a": [row[0] for row in left_rows],
            "b": [row[1] for row in left_rows],
            "v": list(range(len(left_rows))),
        },
        schema=schema,
    )
    right = pl.DataFrame(
        {
            "a": [row[0] for row in right_rows],
            "b": [row[1] for row in right_rows],
            "v": list(range(len(right_rows))),
        },
        schema=schema,
    )
    keys = [{"left": "a", "right": "a"}] + ([{"left": "b", "right": "b"}] if two_keys else [])

    # ``join`` checks the inferred schema and the predicted row count.
    result = join(left, right, how=how, keys=keys)

    # Reference: pair every left row with every right row and keep the matches.
    def matches(l_row: tuple[Any, ...], r_row: tuple[Any, ...]) -> bool:
        width = 2 if two_keys else 1
        return all(l_row[i] is not None and l_row[i] == r_row[i] for i in range(width))

    pairs = [
        (i, j)
        for i, lr in enumerate(left_rows)
        for j, rr in enumerate(right_rows)
        if matches(lr, rr)
    ]
    expected = len(pairs)
    if how in {"left", "full"}:
        expected += len(left_rows) - len({i for i, _ in pairs})
    if how in {"right", "full"}:
        expected += len(right_rows) - len({j for _, j in pairs})
    assert result.height == expected
    matched_rows = result.filter(pl.col("v").is_not_null() & pl.col("v_right").is_not_null())
    assert sorted(matched_rows.select("v", "v_right").rows()) == sorted(pairs)


# --- stopping a running query -----------------------------------------------


class Stop(Exception):
    pass


def test_collect_with_a_checkpoint_returns_the_same_result() -> None:
    calls: list[int] = []
    frame = PEOPLE.lazy().filter(pl.col("age") > 25)

    result = collect(frame, schema_of(PEOPLE), lambda: calls.append(1))

    assert result.equals(collect(frame, schema_of(PEOPLE)))


def test_a_checkpoint_can_stop_a_long_query() -> None:
    numbers = pl.LazyFrame({"n": pl.int_range(0, 3_000_000, eager=True)})
    slow = numbers.join(numbers.head(2_000), how="cross").select(pl.col("n").sum())

    def stop() -> None:
        raise Stop

    started = dt.datetime.now(dt.UTC)
    with pytest.raises(Stop):
        collect(slow, TableSchema.of(("n", "integer")), stop)

    # Uninterrupted this takes many seconds; the query was really cancelled.
    assert (dt.datetime.now(dt.UTC) - started).total_seconds() < 5


def test_errors_of_a_background_query_are_reported_like_any_other() -> None:
    overflow = pl.LazyFrame({"n": [2**62, 2**62]}).select(
        pl.col("n").cast(pl.Int128).sum().cast(pl.Int64, strict=True)
    )

    with pytest.raises(NodeExecutionError):
        collect(overflow, TableSchema.of(("n", "integer")), lambda: None)
