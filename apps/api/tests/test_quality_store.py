"""Quality measurements in the analytics store: exact reference values and refusals."""

from __future__ import annotations

import math
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import polars as pl
import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from app.db.analytics_store import AnalyticsStore, AnalyticsStoreError, QueryInterrupted
from app.domain.text_types import TEXT_CLASS_PATTERNS

TABLE = "ds_" + "e" * 32
OTHER = "ds_" + "f" * 32
TIMEOUT = 30.0

#: The reference table. Hand-computed values are stated in each test.
REFERENCE = pl.DataFrame(
    {
        "amount": [1, 2, 3, 4, 5, 6, 7, 8, 9, 100, None, None],
        "price": [
            1.5,
            2.5,
            float("nan"),
            float("inf"),
            float("-inf"),
            2.5,
            None,
            4.0,
            4.0,
            3.0,
            0.5,
            1.0,
        ],
        "memo": ["a", " ", "", None, "b", "\t", "a", "a", "a", "a", "a", "a"],
        "same": [7] * 12,
        "sold_on": [None] + [f"2026-01-{day:02d}" for day in range(1, 12)],
        "big": [2**62, -(2**62), *[0] * 10],
    }
).with_columns(pl.col("sold_on").str.to_date())
TYPES = [
    ("amount", "integer"),
    ("price", "float"),
    ("memo", "string"),
    ("same", "integer"),
    ("sold_on", "date"),
    ("big", "integer"),
]


@pytest.fixture
def store(tmp_path: Path) -> Iterator[AnalyticsStore]:
    analytics = AnalyticsStore(
        tmp_path / "analytics.duckdb", memory_limit_mb=256, temp_dir=tmp_path / "duckdb-tmp"
    )
    analytics.create_table(TABLE, REFERENCE, TYPES)
    yield analytics
    analytics.close()


def test_column_counts_reference(store: AnalyticsStore) -> None:
    counts = store.column_counts(TABLE, TYPES, timeout_seconds=TIMEOUT)

    assert counts["amount"].non_null == 10
    assert (counts["amount"].minimum, counts["amount"].maximum) == (1, 100)
    assert counts["amount"].constant is False
    # NaN and infinities are values, not empty cells.
    assert counts["price"].non_null == 11
    assert (counts["price"].minimum, counts["price"].maximum) == (None, None)
    # Blank text: " ", "" and "\t" (not None).
    assert (counts["memo"].non_null, counts["memo"].blank) == (11, 3)
    assert counts["same"].constant is True
    assert str(counts["sold_on"].minimum) == "2026-01-01"
    assert str(counts["sold_on"].maximum) == "2026-01-11"
    # Integer extremes are exact, beyond what a double can hold.
    assert (counts["big"].minimum, counts["big"].maximum) == (-(2**62), 2**62)


def test_numeric_summary_reference(store: AnalyticsStore) -> None:
    summaries = store.numeric_summaries(TABLE, ["amount", "price"], timeout_seconds=TIMEOUT)

    amount = summaries["amount"]
    # Finite values 1..9, 100: Q1 3.25, median 5.5, Q3 7.75 (linear interpolation),
    # mean 14.5, population variance 818.25.
    assert (amount.finite, amount.nan, amount.infinite) == (10, 0, 0)
    assert (amount.q1, amount.median, amount.q3) == (3.25, 5.5, 7.75)
    assert (amount.minimum, amount.maximum, amount.mean) == (1.0, 100.0, 14.5)
    assert amount.std == pytest.approx(math.sqrt(818.25))

    price = summaries["price"]
    # Finite: 1.5 2.5 2.5 4 4 3 0.5 1 -> sorted 0.5 1 1.5 2.5 2.5 3 4 4 (n = 8).
    # Q1 at 1.75: 1 + 0.75 * 0.5 = 1.375; median at 3.5: 2.5; Q3 at 5.25: 3 + 0.25 * 1 = 3.25.
    assert (price.finite, price.nan, price.infinite) == (8, 1, 2)
    assert (price.q1, price.median, price.q3) == (1.375, 2.5, 3.25)
    assert (price.minimum, price.maximum, price.mean) == (0.5, 4.0, 19.0 / 8)


def test_quartiles_match_numpy_linear_interpolation(store: AnalyticsStore) -> None:
    values = [3.0, -1.0, 8.5, 2.0, 2.0, 11.0, 0.25]
    store.create_table(OTHER, pl.DataFrame({"v": values}), [("v", "float")])

    summary = store.numeric_summaries(OTHER, ["v"], timeout_seconds=TIMEOUT)["v"]

    ordered = sorted(values)

    def type7(p: float) -> float:
        position = (len(ordered) - 1) * p
        low = math.floor(position)
        high = min(low + 1, len(ordered) - 1)
        return ordered[low] + (position - low) * (ordered[high] - ordered[low])

    assert summary.q1 == pytest.approx(type7(0.25))
    assert summary.median == pytest.approx(type7(0.5))
    assert summary.q3 == pytest.approx(type7(0.75))


def test_a_column_without_finite_values_has_no_statistics(store: AnalyticsStore) -> None:
    store.create_table(
        OTHER,
        pl.DataFrame({"v": [None, float("nan")]}, schema={"v": pl.Float64}),
        [("v", "float")],
    )

    summary = store.numeric_summaries(OTHER, ["v"], timeout_seconds=TIMEOUT)["v"]

    assert (summary.finite, summary.nan) == (0, 1)
    assert (summary.minimum, summary.mean, summary.std, summary.q1) == (None, None, None, None)


def test_count_outside_is_strict(store: AnalyticsStore) -> None:
    outside = store.count_outside(
        TABLE, [("amount", -3.5, 14.5), ("price", 1.0, 4.0)], timeout_seconds=TIMEOUT
    )

    assert outside["amount"] == (0, 1)
    # A value equal to a fence is inside; NaN and infinities are never outliers.
    assert outside["price"] == (1, 0)


def test_text_class_counts_reference(store: AnalyticsStore) -> None:
    values = [
        "12",
        "-3",
        "1.5",
        ".5",
        "1e3",
        "TRUE",
        "false",
        "2026-01-02",
        "2026-01-02T03:04",
        "2026-01-02 03:04:05.123",
        "N/A",
        " 12",
        "007",
        None,
    ]
    store.create_table(OTHER, pl.DataFrame({"t": values}), [("t", "string")])

    counts = store.text_class_counts(OTHER, ["t"], timeout_seconds=TIMEOUT)["t"]

    # "007" matches the integer pattern ("leading zeros" is a separate importer rule).
    assert counts == {"integer": 3, "number": 3, "boolean": 2, "date": 1, "datetime": 2}


TEXT_ALPHABET = st.sampled_from(
    [
        "",
        "1",
        "-",
        "+",
        ".",
        "e",
        "E",
        "0",
        "7",
        "x",
        " ",
        "T",
        "true",
        "FALSE",
        "2026-01-02",
        ":",
        "12:30",
        "/",
    ]
)


@settings(
    derandomize=True,
    database=None,
    max_examples=40,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture],
)
@given(st.lists(st.lists(TEXT_ALPHABET, max_size=4).map("".join), min_size=1, max_size=30))
def test_text_classes_agree_with_the_importer_patterns(
    store: AnalyticsStore, values: list[str]
) -> None:
    """DuckDB (RE2) classifies text exactly as Polars does with the same patterns."""
    store.drop_table(OTHER)
    store.create_table(OTHER, pl.DataFrame({"t": values}), [("t", "string")])
    series = pl.Series(values)
    expected = dict.fromkeys(TEXT_CLASS_PATTERNS, 0)
    unclassified = pl.Series([True] * len(values))
    for name, pattern in TEXT_CLASS_PATTERNS.items():
        matches = series.str.contains(pattern) & unclassified
        expected[name] = int(matches.sum())
        unclassified = unclassified & ~matches

    assert store.text_class_counts(OTHER, ["t"], timeout_seconds=TIMEOUT)["t"] == expected


def test_values_outside_a_type_are_listed_by_frequency(store: AnalyticsStore) -> None:
    values = ["1", "2", "N/A", "-", "N/A", "3.5", "x", None, "N/A", "-"]
    store.create_table(OTHER, pl.DataFrame({"t": values}), [("t", "string")])

    integers = store.text_values_outside(OTHER, "t", ("integer",), limit=3, timeout_seconds=TIMEOUT)
    numbers = store.text_values_outside(
        OTHER, "t", ("integer", "number"), limit=10, timeout_seconds=TIMEOUT
    )

    # Ties are ordered by value, so the list is the same every time.
    assert integers == [("N/A", 3), ("-", 2), ("3.5", 1)]
    assert numbers == [("N/A", 3), ("-", 2), ("x", 1)]


def test_duplicate_rows_reference(store: AnalyticsStore) -> None:
    frame = pl.DataFrame(
        {
            "a": [1, 2, 1, None, None, 3, 1, 2],
            "b": ["x", "y", "x", None, None, "z", "x", "y"],
        }
    )
    store.create_table(OTHER, frame, [("a", "integer"), ("b", "string")])

    duplicates = store.duplicate_rows(OTHER, max_examples=5, timeout_seconds=TIMEOUT)

    # (1, x) at rows 0, 2, 6; (2, y) at 1, 7; (null, null) at 3, 4.
    assert duplicates.duplicate_rows == 4
    assert duplicates.duplicate_groups == 3
    assert duplicates.examples == [(0, 3), (1, 2), (3, 2)]
    limited = store.duplicate_rows(OTHER, max_examples=1, timeout_seconds=TIMEOUT)
    assert (limited.duplicate_rows, limited.examples) == (4, [(0, 3)])
    assert store.duplicate_rows(TABLE, max_examples=5, timeout_seconds=TIMEOUT).duplicate_rows == 0


CELLS = st.one_of(
    st.none(),
    st.sampled_from([0.0, -0.0, 1.5, float("nan"), float("inf"), -1.0]),
)


@settings(
    derandomize=True,
    database=None,
    max_examples=60,
    deadline=None,
    suppress_health_check=[HealthCheck.function_scoped_fixture],
)
@given(
    st.lists(
        st.tuples(st.sampled_from([1, 2, None]), CELLS, st.sampled_from(["a", "", None])),
        min_size=1,
        max_size=25,
    )
)
def test_duplicate_count_is_what_dropping_duplicates_removes(
    store: AnalyticsStore, rows: list[tuple[Any, Any, Any]]
) -> None:
    """Same equality as the pipeline's drop_duplicates (Polars unique, keep first)."""
    frame = pl.DataFrame(
        rows, schema={"k": pl.Int64, "v": pl.Float64, "s": pl.String}, orient="row"
    )
    store.drop_table(OTHER)
    store.create_table(OTHER, frame, [("k", "integer"), ("v", "float"), ("s", "string")])

    duplicates = store.duplicate_rows(OTHER, max_examples=5, timeout_seconds=TIMEOUT)

    kept = frame.unique(keep="first", maintain_order=True)
    assert duplicates.duplicate_rows == frame.height - kept.height


@pytest.mark.parametrize(
    "call",
    [
        lambda s: s.column_counts(TABLE, [("nope", "integer")], timeout_seconds=TIMEOUT),
        lambda s: s.column_counts(TABLE, [("amount", "money")], timeout_seconds=TIMEOUT),
        lambda s: s.column_counts("sales", [("amount", "integer")], timeout_seconds=TIMEOUT),
        lambda s: s.numeric_summaries(TABLE, ["__row_index"], timeout_seconds=TIMEOUT),
        lambda s: s.numeric_summaries(TABLE, [], timeout_seconds=TIMEOUT),
        lambda s: s.count_outside(TABLE, [('amount"; --', 0, 1)], timeout_seconds=TIMEOUT),
        lambda s: s.text_class_counts(TABLE, ["memo", "missing"], timeout_seconds=TIMEOUT),
        lambda s: s.text_values_outside(TABLE, "memo", ("text",), limit=5, timeout_seconds=TIMEOUT),
        lambda s: s.text_values_outside(TABLE, "memo", (), limit=5, timeout_seconds=TIMEOUT),
        lambda s: s.text_values_outside(
            TABLE, "memo", ("integer",), limit=0, timeout_seconds=TIMEOUT
        ),
        lambda s: s.duplicate_rows(TABLE, max_examples=0, timeout_seconds=TIMEOUT),
        lambda s: s.duplicate_rows("ds_x", max_examples=1, timeout_seconds=TIMEOUT),
    ],
)
def test_anything_outside_the_checked_inputs_is_refused(store: AnalyticsStore, call: Any) -> None:
    with pytest.raises(AnalyticsStoreError):
        call(store)


def test_quoted_column_names_are_measured(store: AnalyticsStore) -> None:
    name = 'odd "name"; DROP TABLE x'
    store.create_table(OTHER, pl.DataFrame({name: [1, 1, 3]}), [(name, "integer")])

    counts = store.column_counts(OTHER, [(name, "integer")], timeout_seconds=TIMEOUT)
    summary = store.numeric_summaries(OTHER, [name], timeout_seconds=TIMEOUT)

    assert counts[name].non_null == 3
    assert summary[name].median == 1.0
    assert store.duplicate_rows(OTHER, max_examples=5, timeout_seconds=TIMEOUT).duplicate_rows == 1


def test_profiling_changes_nothing_and_carries_the_time_limit(
    store: AnalyticsStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    before = store.read_frame(TABLE)
    seen: list[float] = []
    original = AnalyticsStore._run_bounded

    def spy(self: AnalyticsStore, sql: str, **options: Any) -> Any:
        seen.append(options["timeout_seconds"])
        return original(self, sql, **options)

    monkeypatch.setattr(AnalyticsStore, "_run_bounded", spy)
    store.column_counts(TABLE, TYPES, timeout_seconds=1.5)
    store.numeric_summaries(TABLE, ["amount"], timeout_seconds=2.5)
    store.count_outside(TABLE, [("amount", 0, 1)], timeout_seconds=3.5)
    store.text_class_counts(TABLE, ["memo"], timeout_seconds=4.5)
    store.text_values_outside(TABLE, "memo", ("integer",), limit=1, timeout_seconds=5.5)
    store.duplicate_rows(TABLE, max_examples=1, timeout_seconds=6.5)

    assert seen == [1.5, 2.5, 3.5, 4.5, 5.5, 6.5]
    assert store.read_frame(TABLE).equals(before, null_equal=True)
    assert store.list_tables() == [TABLE]


def test_a_slow_profile_is_really_interrupted(store: AnalyticsStore) -> None:
    # Grouping 3 million distinct rows takes about a second on a development PC.
    rows = 3_000_000
    frame = pl.DataFrame(
        {name: pl.int_range(0, rows, eager=True) * (index + 1) for index, name in enumerate("abcd")}
    )
    store.create_table(OTHER, frame, [(name, "integer") for name in "abcd"])

    with pytest.raises(QueryInterrupted) as interrupted:
        store.duplicate_rows(OTHER, max_examples=5, timeout_seconds=0.1)

    assert interrupted.value.timed_out is True
    assert store.count_rows(OTHER) == rows
