"""Batched reads for exports: row order, refusals, read-only and the time limit."""

from __future__ import annotations

import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import polars as pl
import pytest

from app.db.analytics_store import AnalyticsStore, AnalyticsStoreError, QueryInterrupted

TABLE = "ds_" + "a" * 32
ROWS = 25_000


@pytest.fixture
def store(tmp_path: Path) -> Iterator[AnalyticsStore]:
    analytics = AnalyticsStore(
        tmp_path / "analytics.duckdb", memory_limit_mb=256, temp_dir=tmp_path / "duckdb-tmp"
    )
    frame = pl.DataFrame(
        {
            "n": pl.int_range(0, ROWS, eager=True),
            "text": [f"row {index}" for index in range(ROWS)],
        }
    )
    analytics.create_table(TABLE, frame, [("n", "integer"), ("text", "string")])
    yield analytics
    analytics.close()


def test_batches_cover_every_row_in_order(store: AnalyticsStore) -> None:
    with store.read_batches(TABLE, ["text", "n"], batch_rows=1000, timeout_seconds=30) as stream:
        batches = list(stream.batches)

    assert stream.schema.names == ["text", "n"]
    assert all(batch.num_rows <= 1000 for batch in batches)
    numbers = [value for batch in batches for value in batch.column("n").to_pylist()]
    assert numbers == list(range(ROWS))


def test_reading_changes_nothing(store: AnalyticsStore) -> None:
    before = store.read_frame(TABLE)

    with store.read_batches(TABLE, ["n"], batch_rows=5000, timeout_seconds=30) as stream:
        for _batch in stream.batches:
            pass

    assert store.read_frame(TABLE).equals(before)
    assert store.list_tables() == [TABLE]


@pytest.mark.parametrize(
    "options",
    [
        {"table_name": "sales", "columns": ["n"]},
        {"table_name": TABLE, "columns": ["missing"]},
        {"table_name": TABLE, "columns": ["__row_index"]},
        {"table_name": TABLE, "columns": []},
        {"table_name": TABLE, "columns": ["n"], "batch_rows": 0},
        {"table_name": TABLE, "columns": ["n"], "timeout_seconds": 0},
    ],
)
def test_unchecked_inputs_are_refused(store: AnalyticsStore, options: dict[str, Any]) -> None:
    arguments: dict[str, Any] = {"batch_rows": 10, "timeout_seconds": 5, **options}
    with pytest.raises(AnalyticsStoreError), store.read_batches(**arguments):
        pass


def slow_read(store: AnalyticsStore, timeout_seconds: float) -> None:
    with store.read_batches(
        TABLE, ["n", "text"], batch_rows=1000, timeout_seconds=timeout_seconds
    ) as stream:
        for _batch in stream.batches:
            time.sleep(0.05)


def test_a_slow_reader_is_stopped_at_the_time_limit(store: AnalyticsStore) -> None:
    started = time.monotonic()
    with pytest.raises(QueryInterrupted) as stopped:
        slow_read(store, 0.3)

    # Stopped near the limit, not after reading all 25 batches at 50 ms each.
    assert stopped.value.timed_out is True
    assert time.monotonic() - started < 1.2
    # The store keeps working afterwards.
    assert store.count_rows(TABLE) == ROWS
