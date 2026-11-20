"""Chart data computed by the analytics store: exact values, caps and refusals."""

from __future__ import annotations

import datetime as dt
import itertools
import math
from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path
from typing import Any

import duckdb
import polars as pl
import pytest

from app.db.analytics_store import AnalyticsStore, AnalyticsStoreError, QueryInterrupted

TABLE = "ds_" + "c" * 32
BIG = "ds_" + "d" * 32
TIMEOUT = 30.0

FRAME = pl.DataFrame(
    {
        "region": ["서울", "부산", None, "서울", "대구", "부산"],
        "amount": [1200, 800, None, 300, -50, 450],
        "price": [1.5, 2.5, float("nan"), 4.0, 3.0, float("inf")],
        "sold_on": [
            dt.date(2026, 1, 3),
            dt.date(2026, 1, 20),
            dt.date(2026, 2, 1),
            None,
            dt.date(2027, 3, 9),
            dt.date(2026, 2, 11),
        ],
        "sold_at": [
            dt.datetime(2026, 1, 3, 9, 30),
            dt.datetime(2026, 1, 3, 18, 0),
            dt.datetime(2026, 2, 1, 0, 0),
            None,
            dt.datetime(2027, 3, 9, 12, 0),
            dt.datetime(2026, 2, 11, 23, 59),
        ],
        "paid": [True, False, None, True, True, False],
        'tricky "name"': [1, 2, 3, 4, 5, 6],
    }
)
TYPES = [
    ("region", "string"),
    ("amount", "integer"),
    ("price", "float"),
    ("sold_on", "date"),
    ("sold_at", "datetime"),
    ("paid", "boolean"),
    ('tricky "name"', "integer"),
]


@pytest.fixture
def store(tmp_path: Path) -> Iterator[AnalyticsStore]:
    analytics = AnalyticsStore(
        tmp_path / "analytics.duckdb", memory_limit_mb=256, temp_dir=tmp_path / "duckdb-tmp"
    )
    analytics.create_table(TABLE, FRAME, TYPES)
    yield analytics
    analytics.close()


def groups(store: AnalyticsStore, **options: Any) -> tuple[list[tuple[Any, Any]], int, int]:
    settings: dict[str, Any] = {
        "group_column": "region",
        "function": "count",
        "value_column": None,
        "order": "value_desc",
        "limit": 50,
        "timeout_seconds": TIMEOUT,
    }
    result = store.aggregate_groups(TABLE, **{**settings, **options})
    return result.rows, result.total_groups, result.skipped_rows


# --- grouped values ---------------------------------------------------------


def test_count_rows_per_group_with_ties_broken_by_the_key(store: AnalyticsStore) -> None:
    rows, total, skipped = groups(store)

    # The empty region is a group of its own and sorts last among equals.
    assert rows == [("부산", 2), ("서울", 2), ("대구", 1), (None, 1)]
    assert (total, skipped) == (4, 0)


def test_count_of_a_column_counts_its_non_empty_values(store: AnalyticsStore) -> None:
    rows, _total, _skipped = groups(store, value_column="amount", order="x_asc")

    assert rows == [("대구", 1), ("부산", 2), ("서울", 2), (None, 0)]


@pytest.mark.parametrize(
    ("function", "expected"),
    [
        ("sum", [("서울", 1500.0), ("부산", 1250.0), ("대구", -50.0), (None, None)]),
        ("mean", [("서울", 750.0), ("부산", 625.0), ("대구", -50.0), (None, None)]),
        ("min", [("부산", 450), ("서울", 300), ("대구", -50), (None, None)]),
        ("max", [("서울", 1200), ("부산", 800), ("대구", -50), (None, None)]),
    ],
)
def test_aggregates_over_a_numeric_column(
    store: AnalyticsStore, function: str, expected: list[tuple[Any, Any]]
) -> None:
    rows, _total, _skipped = groups(store, function=function, value_column="amount")

    # A group without any value has no aggregate; it sorts after the others.
    assert rows == expected


def test_every_order_is_deterministic(store: AnalyticsStore) -> None:
    def keys(order: str) -> list[Any]:
        return [key for key, _value in groups(store, order=order)[0]]

    assert keys("value_asc") == ["대구", None, "부산", "서울"]
    assert keys("x_asc") == ["대구", "부산", "서울", None]
    assert keys("x_desc") == ["서울", "부산", "대구", None]


def test_the_limit_cuts_groups_after_sorting_and_reports_how_many_there_are(
    store: AnalyticsStore,
) -> None:
    rows, total, _skipped = groups(store, function="sum", value_column="amount", limit=2)

    assert rows == [("서울", 1500.0), ("부산", 1250.0)]
    assert total == 4


def test_empty_groups_can_be_left_out_and_are_counted(store: AnalyticsStore) -> None:
    rows, total, skipped = groups(store, order="x_asc", skip_empty_groups=True)

    assert rows == [("대구", 1), ("부산", 2), ("서울", 2)]
    assert (total, skipped) == (3, 1)


@pytest.mark.parametrize(
    ("column", "bucket", "expected"),
    [
        ("sold_on", "year", [("2026", 4), ("2027", 1), (None, 1)]),
        ("sold_on", "month", [("2026-01", 2), ("2026-02", 2), ("2027-03", 1), (None, 1)]),
        (
            "sold_at",
            "day",
            [
                ("2026-01-03", 2),
                ("2026-02-01", 1),
                ("2026-02-11", 1),
                ("2027-03-09", 1),
                (None, 1),
            ],
        ),
    ],
)
def test_dates_are_grouped_by_calendar_period(
    store: AnalyticsStore, column: str, bucket: str, expected: list[tuple[Any, Any]]
) -> None:
    rows, _total, _skipped = groups(store, group_column=column, time_bucket=bucket, order="x_asc")

    assert rows == expected


def test_grouping_by_other_types_keeps_their_values(store: AnalyticsStore) -> None:
    by_flag, _total, _skipped = groups(store, group_column="paid", order="x_asc")
    by_date, _total, _skipped = groups(store, group_column="sold_on", order="x_asc", limit=1)

    assert by_flag == [(False, 2), (True, 3), (None, 1)]
    assert by_date == [(dt.date(2026, 1, 3), 1)]


def test_an_integer_sum_is_exact_and_cannot_overflow(tmp_path: Path) -> None:
    analytics = AnalyticsStore(
        tmp_path / "a.duckdb", memory_limit_mb=256, temp_dir=tmp_path / "tmp"
    )
    try:
        huge = 2**62
        analytics.create_table(
            TABLE,
            pl.DataFrame({"g": ["a", "a", "a"], "v": [huge, huge, huge]}),
            [("g", "string"), ("v", "integer")],
        )

        result = analytics.aggregate_groups(
            TABLE,
            group_column="g",
            function="sum",
            value_column="v",
            order="value_desc",
            limit=5,
            timeout_seconds=TIMEOUT,
        )
    finally:
        analytics.close()

    # Summed in 128 bits and returned as an exact integer, not a float.
    assert result.rows == [("a", 3 * huge)]
    assert isinstance(result.rows[0][1], int)


@pytest.fixture
def exact(tmp_path: Path) -> Iterator[AnalyticsStore]:
    """Values a float cannot hold: a large integer and a long decimal (ADR-017)."""
    analytics = AnalyticsStore(
        tmp_path / "exact.duckdb", memory_limit_mb=256, temp_dir=tmp_path / "exact-tmp"
    )
    frame = pl.DataFrame(
        {
            "g": ["a", "a", "b"],
            "n": [9007199254740993, 0, 1],
            "d": pl.Series(["12345678901234567.89", "0.01", "-1.50"]).cast(pl.Decimal(38, 2)),
        }
    )
    analytics.create_table(TABLE, frame, [("g", "string"), ("n", "integer"), ("d", "decimal")])
    yield analytics
    analytics.close()


def test_sums_of_integers_and_decimals_are_exact(exact: AnalyticsStore) -> None:
    # Review case (2026-11-16): this integer sum used to be 9007199254740992.0.
    by_integer, _total, _skipped = groups(
        exact, group_column="g", function="sum", value_column="n", order="x_asc"
    )
    by_decimal, _total, _skipped = groups(
        exact, group_column="g", function="sum", value_column="d", order="x_asc"
    )

    assert by_integer == [("a", 9007199254740993), ("b", 1)]
    assert by_decimal == [("a", Decimal("12345678901234567.90")), ("b", Decimal("-1.50"))]


def test_min_and_max_of_decimals_are_exact(exact: AnalyticsStore) -> None:
    rows, _total, _skipped = groups(
        exact, group_column="g", function="max", value_column="d", order="x_asc"
    )

    assert rows == [("a", Decimal("12345678901234567.89")), ("b", Decimal("-1.50"))]


def test_a_decimal_sum_beyond_38_digits_is_refused(tmp_path: Path) -> None:
    analytics = AnalyticsStore(
        tmp_path / "a.duckdb", memory_limit_mb=256, temp_dir=tmp_path / "tmp"
    )
    widest = "9" * 36 + ".99"
    try:
        analytics.create_table(
            TABLE,
            pl.DataFrame(
                {"g": ["a", "a"], "v": pl.Series([widest, widest]).cast(pl.Decimal(38, 2))}
            ),
            [("g", "string"), ("v", "decimal")],
        )
        with pytest.raises(duckdb.OutOfRangeException):
            analytics.aggregate_groups(
                TABLE,
                group_column="g",
                function="sum",
                value_column="v",
                order="value_desc",
                limit=5,
                timeout_seconds=TIMEOUT,
            )
    finally:
        analytics.close()


def test_points_and_histograms_return_the_exact_stored_values(exact: AnalyticsStore) -> None:
    sample = exact.sample_points(
        TABLE, x_column="n", y_column="d", max_points=10, timeout_seconds=TIMEOUT
    )
    histogram = exact.histogram(TABLE, column="n", bins=2, timeout_seconds=TIMEOUT)

    assert sample.points[0] == (9007199254740992.0, 12345678901234568.0)
    assert sample.exact == [
        (9007199254740993, Decimal("12345678901234567.89")),
        (0, Decimal("0.01")),
        (1, Decimal("-1.50")),
    ]
    assert histogram.exact_range == (0, 9007199254740993)


def test_column_names_are_quoted_not_trusted(store: AnalyticsStore) -> None:
    rows, _total, _skipped = groups(
        store, group_column='tricky "name"', function="sum", value_column="amount", order="x_asc"
    )

    assert [key for key, _value in rows] == [1, 2, 3, 4, 5, 6]


@pytest.mark.parametrize(
    "options",
    [
        {"group_column": "nope"},
        {"group_column": "__row_index"},
        {"group_column": 'region" FROM duckdb_tables() --'},
        {"function": "sum", "value_column": "nope"},
        {"function": "sum", "value_column": None},
        {"function": "median", "value_column": "amount"},
        {"function": "count(*) FROM duckdb_settings() --"},
        {"order": "k; DROP TABLE x"},
        {"limit": 0},
        {"time_bucket": "week"},
        {"time_bucket": "month', x) FROM duckdb_tables() --"},
    ],
)
def test_anything_not_on_the_lists_is_refused_before_a_statement_is_built(
    store: AnalyticsStore, options: dict[str, Any]
) -> None:
    with pytest.raises(AnalyticsStoreError):
        groups(store, **options)


def test_only_dataset_tables_can_be_charted(store: AnalyticsStore) -> None:
    for name in ("duckdb_tables", "main.x", "ds_short", TABLE + " x"):
        with pytest.raises(AnalyticsStoreError):
            store.aggregate_groups(
                name,
                group_column="region",
                function="count",
                value_column=None,
                order="x_asc",
                limit=5,
                timeout_seconds=TIMEOUT,
            )
        with pytest.raises(AnalyticsStoreError):
            store.sample_points(
                name, x_column="amount", y_column="price", max_points=5, timeout_seconds=TIMEOUT
            )
        with pytest.raises(AnalyticsStoreError):
            store.histogram(name, column="price", bins=5, timeout_seconds=TIMEOUT)


# --- scatter samples --------------------------------------------------------


def test_points_leave_out_empty_and_non_finite_values(store: AnalyticsStore) -> None:
    sample = store.sample_points(
        TABLE, x_column="amount", y_column="price", max_points=100, timeout_seconds=TIMEOUT
    )

    # Row 3 has no amount and a NaN price; row 6 has an infinite price.
    assert sample.points == [(1200.0, 1.5), (800.0, 2.5), (300.0, 4.0), (-50.0, 3.0)]
    assert sample.valid_rows == 4


@pytest.fixture
def big(store: AnalyticsStore) -> AnalyticsStore:
    store.create_table(
        BIG,
        pl.DataFrame({"x": list(range(1000)), "y": [value * 2.0 for value in range(1000)]}),
        [("x", "integer"), ("y", "float")],
    )
    return store


def test_a_large_table_is_thinned_to_evenly_spaced_rows(big: AnalyticsStore) -> None:
    sample = big.sample_points(
        BIG, x_column="x", y_column="y", max_points=10, timeout_seconds=TIMEOUT
    )
    again = big.sample_points(
        BIG, x_column="x", y_column="y", max_points=10, timeout_seconds=TIMEOUT
    )

    assert sample.points == [(float(x), x * 2.0) for x in range(0, 1000, 100)]
    assert sample.valid_rows == 1000
    assert again == sample


@pytest.mark.parametrize("max_points", [1, 3, 7, 333, 999, 1000, 5000])
def test_a_sample_never_exceeds_its_cap(big: AnalyticsStore, max_points: int) -> None:
    sample = big.sample_points(
        BIG, x_column="x", y_column="y", max_points=max_points, timeout_seconds=TIMEOUT
    )

    assert 0 < len(sample.points) <= max_points
    assert sample.points[0] == (0.0, 0.0)
    if max_points >= 1000:
        assert len(sample.points) == 1000
    xs = [x for x, _y in sample.points]
    assert xs == sorted(xs)
    # Evenly spaced: one step between all neighbours.
    assert len({later - earlier for earlier, later in itertools.pairwise(xs)}) <= 1


def test_points_refuse_unknown_columns_and_sizes(store: AnalyticsStore) -> None:
    for options in (
        {"x_column": "nope", "y_column": "price", "max_points": 5},
        {"x_column": "amount", "y_column": "__row_index", "max_points": 5},
        {"x_column": "amount", "y_column": "price", "max_points": 0},
    ):
        with pytest.raises(AnalyticsStoreError):
            store.sample_points(TABLE, timeout_seconds=TIMEOUT, **options)  # type: ignore[arg-type]


# --- histograms -------------------------------------------------------------


def test_histogram_counts_values_in_equal_width_bins(store: AnalyticsStore) -> None:
    result = store.histogram(TABLE, column="price", bins=5, timeout_seconds=TIMEOUT)

    # Finite prices: 1.5, 2.5, 4.0, 3.0. Width (4.0 - 1.5) / 5 = 0.5.
    assert result.valid_rows == 4
    assert [count for _start, _end, count in result.bins] == [1, 0, 1, 1, 1]
    starts = [start for start, _end, _count in result.bins]
    ends = [end for _start, end, _count in result.bins]
    assert starts == pytest.approx([1.5, 2.0, 2.5, 3.0, 3.5])
    assert ends == pytest.approx([2.0, 2.5, 3.0, 3.5, 4.0])
    # The largest value is counted in the last bin, whose end is exactly the maximum.
    assert ends[-1] == 4.0


def test_histogram_of_integers_and_negative_values(store: AnalyticsStore) -> None:
    result = store.histogram(TABLE, column="amount", bins=2, timeout_seconds=TIMEOUT)

    # -50, 300, 450 fall below the midpoint 575; 800 and 1200 above.
    assert result.bins == [(-50.0, 575.0, 3), (575.0, 1200.0, 2)]
    assert result.valid_rows == 5


def test_bins_always_add_up_to_the_valid_rows(big: AnalyticsStore) -> None:
    for bins in (2, 3, 7, 20, 100):
        result = big.histogram(BIG, column="y", bins=bins, timeout_seconds=TIMEOUT)

        assert len(result.bins) == bins
        assert sum(count for _start, _end, count in result.bins) == result.valid_rows == 1000
        for (_start, end, _count), (next_start, _end, _next) in zip(
            result.bins, result.bins[1:], strict=False
        ):
            assert math.isclose(end, next_start)


def test_histogram_edge_cases(tmp_path: Path) -> None:
    analytics = AnalyticsStore(
        tmp_path / "a.duckdb", memory_limit_mb=256, temp_dir=tmp_path / "tmp"
    )
    try:
        analytics.create_table(
            TABLE,
            pl.DataFrame(
                {
                    "same": [7.0, 7.0, 7.0],
                    "none": pl.Series([None, None, None], dtype=pl.Float64),
                    "bad": [float("nan"), float("inf"), float("-inf")],
                }
            ),
            [("same", "float"), ("none", "float"), ("bad", "float")],
        )

        same = analytics.histogram(TABLE, column="same", bins=10, timeout_seconds=TIMEOUT)
        none = analytics.histogram(TABLE, column="none", bins=10, timeout_seconds=TIMEOUT)
        bad = analytics.histogram(TABLE, column="bad", bins=10, timeout_seconds=TIMEOUT)
        with pytest.raises(AnalyticsStoreError):
            analytics.histogram(TABLE, column="same", bins=0, timeout_seconds=TIMEOUT)
        with pytest.raises(AnalyticsStoreError):
            analytics.histogram(TABLE, column="nope", bins=5, timeout_seconds=TIMEOUT)
    finally:
        analytics.close()

    assert (same.bins, same.valid_rows) == ([(7.0, 7.0, 3)], 3)
    assert (none.bins, none.valid_rows) == ([], 0)
    assert (bad.bins, bad.valid_rows) == ([], 0)


# --- limits and safety ------------------------------------------------------


def test_chart_queries_change_nothing(store: AnalyticsStore) -> None:
    before = store.read_frame(TABLE)

    groups(store, function="sum", value_column="amount")
    store.sample_points(
        TABLE, x_column="amount", y_column="price", max_points=3, timeout_seconds=TIMEOUT
    )
    store.histogram(TABLE, column="price", bins=4, timeout_seconds=TIMEOUT)

    assert store.read_frame(TABLE).equals(before, null_equal=True)
    assert store.list_tables() == [TABLE]


def test_a_chart_query_is_stopped_at_the_time_limit(
    store: AnalyticsStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[float] = []
    original = AnalyticsStore._run_bounded

    def spy(self: AnalyticsStore, sql: str, **options: Any) -> Any:
        seen.append(options["timeout_seconds"])
        return original(self, sql, **options)

    monkeypatch.setattr(AnalyticsStore, "_run_bounded", spy)
    groups(store, timeout_seconds=1.25, skip_empty_groups=True)
    store.sample_points(
        TABLE, x_column="amount", y_column="price", max_points=3, timeout_seconds=2.5
    )
    store.histogram(TABLE, column="price", bins=4, timeout_seconds=3.75)

    # Every statement a chart runs carries the caller's time limit.
    assert seen == [1.25, 1.25, 2.5, 3.75, 3.75]


def test_the_time_limit_really_interrupts(store: AnalyticsStore) -> None:
    store.create_table(
        BIG,
        pl.DataFrame({"k": [1] * 4000, "v": list(range(4000))}),
        [("k", "integer"), ("v", "integer")],
    )

    with pytest.raises(QueryInterrupted) as interrupted:
        store._run_bounded(
            f"SELECT sum(a.v * b.v + c.v) FROM {BIG} a JOIN {BIG} b ON a.k = b.k "
            f"JOIN {BIG} c ON b.k = c.k",
            max_rows=1,
            timeout_seconds=0.3,
        )

    assert interrupted.value.timed_out is True
    assert store.count_rows(BIG) == 4000
