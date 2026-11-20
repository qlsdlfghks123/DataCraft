"""SQL Studio execution: correct results, independent protection, and limits.

The gate (``test_sql_guard.py``) decides what may run. These tests run things
on a real DuckDB file: approved queries must give the same rows as the query
the user wrote, and the layers below the gate must hold on their own.
"""

from __future__ import annotations

import contextlib
import logging
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import duckdb
import polars as pl
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.errors import AppError
from app.db.analytics_store import (
    AnalyticsStore,
    AnalyticsStoreError,
    QueryInterrupted,
    SelectResult,
)
from app.db.models import Dataset
from app.db.types import new_id, utcnow
from app.services import query_executor
from app.services.query_executor import QueryOutcome, QueryRegistry, load_catalog, run_query
from app.services.sql_guard import approve
from tests.sql_corpus import MULTIPLE, NOT_A_SELECT
from tests.test_pipelines import boot, import_sales, session_of
from tests.test_sql_guard import ALLOWED_SQL, CATALOG, DETAIL, ORDERS, PRODUCTS

ORDERS_FRAME = pl.DataFrame(
    {
        "order_id": [1, 2, 3, 4, 5],
        "product_id": [10, 20, 20, None, 40],
        "qty": [2, 1, 5, 3, 1],
    }
)
PRODUCTS_FRAME = pl.DataFrame(
    {"product_id": [10, 20, 30], "name": ["공책", "펜", "자"], "price": [1500, 500, 800]}
)
DETAIL_FRAME = pl.DataFrame({"주문번호": [1, 2], "금액": [1000, 2500]})
FRAMES = {"orders": ORDERS_FRAME, "products": PRODUCTS_FRAME, "주문 상세": DETAIL_FRAME}
TYPES: dict[str, list[tuple[str, str]]] = {
    "orders": [("order_id", "integer"), ("product_id", "integer"), ("qty", "integer")],
    "products": [("product_id", "integer"), ("name", "string"), ("price", "integer")],
    "주문 상세": [("주문번호", "integer"), ("금액", "integer")],
}
#: A table whose self-join on ``k`` is far too large to finish quickly.
HEAVY_ROWS = 4000
HEAVY_SQL = (
    "SELECT sum(a.v * b.v + c.v) FROM heavy a JOIN heavy b ON a.k = b.k JOIN heavy c ON b.k = c.k"
)


@pytest.fixture
def store(tmp_path: Path) -> Iterator[AnalyticsStore]:
    analytics = AnalyticsStore(
        tmp_path / "analytics.duckdb", memory_limit_mb=256, temp_dir=tmp_path / "duckdb-tmp"
    )
    for table in (ORDERS, PRODUCTS, DETAIL):
        analytics.create_table(table.physical_table, FRAMES[table.name], TYPES[table.name])
    yield analytics
    analytics.close()


@pytest.fixture
def reference() -> Iterator[duckdb.DuckDBPyConnection]:
    """The same data as plain tables under the dataset names, with no gate at all."""
    connection = duckdb.connect()
    for name, frame in FRAMES.items():
        arrow = frame.to_arrow()  # noqa: F841 - read by DuckDB through its name
        connection.execute(f'CREATE TABLE "{name}" AS SELECT * FROM arrow')
    yield connection
    connection.close()


def snapshot(analytics: AnalyticsStore) -> dict[str, list[tuple[Any, ...]]]:
    return {
        table: analytics.fetch_page(table, offset=0, limit=10_000)
        for table in analytics.list_tables()
    }


def unordered(rows: list[tuple[Any, ...]]) -> list[str]:
    return sorted(repr(row) for row in rows)


# --- approved queries give the rows the user asked for ----------------------


@pytest.mark.parametrize("label", list(ALLOWED_SQL))
def test_an_approved_query_returns_the_same_rows_as_the_query_as_written(
    store: AnalyticsStore, reference: duckdb.DuckDBPyConnection, label: str
) -> None:
    sql = ALLOWED_SQL[label]
    expected = reference.execute(sql).fetchall()

    approved = approve(sql, CATALOG, max_rows=100)
    result = store.run_approved_select(approved.sql, max_rows=100, timeout_seconds=30)

    if "ORDER BY" in sql.upper():
        assert result.rows == expected
    else:
        assert unordered(result.rows) == unordered(expected)
    assert len(result.columns) == len(reference.description or [])


def test_star_shows_only_the_dataset_columns(store: AnalyticsStore) -> None:
    approved = approve("SELECT * FROM orders ORDER BY order_id", CATALOG, max_rows=100)

    result = store.run_approved_select(approved.sql, max_rows=100, timeout_seconds=30)

    assert result.columns == [
        ("order_id", "BIGINT"),
        ("product_id", "BIGINT"),
        ("qty", "BIGINT"),
    ]
    assert result.rows == [tuple(row) for row in ORDERS_FRAME.rows()]


def test_running_queries_changes_nothing(store: AnalyticsStore) -> None:
    before = snapshot(store)

    for sql in ALLOWED_SQL.values():
        approved = approve(sql, CATALOG, max_rows=100)
        store.run_approved_select(approved.sql, max_rows=100, timeout_seconds=30)

    assert snapshot(store) == before
    assert len(before) == 3


# --- the layers below the gate hold on their own ----------------------------


@pytest.mark.parametrize("label", [label for label, _sql in NOT_A_SELECT + MULTIPLE])
def test_the_store_refuses_anything_but_one_select_even_without_the_gate(
    store: AnalyticsStore, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, label: str
) -> None:
    # Relative paths in the hostile statements would land here.
    workdir = tmp_path / "cwd"
    workdir.mkdir()
    monkeypatch.chdir(workdir)
    sql = dict(NOT_A_SELECT + MULTIPLE)[label].replace("orders", ORDERS.physical_table)
    before = snapshot(store)

    # A few entries are a SELECT to DuckDB's parser (VALUES, PIVOT ...): those
    # run read-only and fail or return rows, but cannot write either.
    with contextlib.suppress(AnalyticsStoreError, duckdb.Error):
        store.run_approved_select(sql, max_rows=5, timeout_seconds=5)

    assert snapshot(store) == before
    assert list(workdir.iterdir()) == []
    assert sorted(store.list_tables()) == sorted(before)


def test_most_of_those_statements_never_reach_the_engine(store: AnalyticsStore) -> None:
    refused = 0
    for _label, sql in NOT_A_SELECT + MULTIPLE:
        try:
            store.run_approved_select(sql, max_rows=5, timeout_seconds=5)
        except AnalyticsStoreError as error:
            refused += "single SELECT" in str(error)
        except duckdb.Error:
            pass

    assert refused >= len(NOT_A_SELECT + MULTIPLE) - 6


@pytest.mark.parametrize(
    "statement",
    [
        "INSERT INTO {table} VALUES (99, 1, 1, 1)",
        "UPDATE {table} SET qty = 0",
        "DELETE FROM {table}",
        "DROP TABLE {table}",
        "ALTER TABLE {table} ADD COLUMN extra INTEGER",
        "CREATE TABLE stolen AS SELECT * FROM {table}",
        "CREATE VIEW peek AS SELECT * FROM {table}",
        "CREATE MACRO plus_one(x) AS x + 1",
    ],
)
def test_a_read_only_transaction_refuses_writes_to_the_database(
    store: AnalyticsStore, statement: str
) -> None:
    # The transaction mode every query runs in, exercised directly.
    before = snapshot(store)

    with store._cursor() as cursor:
        cursor.execute("BEGIN TRANSACTION READ ONLY")
        with pytest.raises(duckdb.Error):
            cursor.execute(statement.format(table=ORDERS.physical_table))
        cursor.execute("ROLLBACK")

    assert snapshot(store) == before


def test_a_temporary_table_is_the_one_thing_read_only_mode_allows_and_it_is_harmless(
    store: AnalyticsStore,
) -> None:
    # DuckDB keeps temporary objects outside the database, so its read-only
    # mode does not refuse them. They live in one connection only: nothing is
    # stored, nothing is visible to any other query, and the gate and the
    # statement check never let a CREATE through in the first place.
    before = snapshot(store)

    with store._cursor() as cursor:
        cursor.execute("BEGIN TRANSACTION READ ONLY")
        cursor.execute("CREATE TEMP TABLE scratch (a INTEGER)")
        cursor.execute("ROLLBACK")
        with pytest.raises(duckdb.Error):
            cursor.execute("SELECT * FROM scratch")

    with store._cursor() as other, pytest.raises(duckdb.Error):
        other.execute("SELECT * FROM scratch")
    assert snapshot(store) == before
    with pytest.raises(AnalyticsStoreError, match="single SELECT"):
        store.run_approved_select(
            "CREATE TEMP TABLE scratch (a INTEGER)", max_rows=1, timeout_seconds=5
        )


@pytest.mark.parametrize(
    "template",
    [
        "SELECT * FROM read_csv('{path}')",
        "SELECT * FROM read_csv_auto('{path}')",
        "SELECT * FROM read_text('{path}')",
        "SELECT * FROM read_blob('{path}')",
        "SELECT * FROM '{path}'",
        "SELECT * FROM glob('{folder}/*')",
        "SELECT * FROM read_parquet('https://example.com/x.parquet')",
    ],
)
def test_files_and_urls_cannot_be_read_even_without_the_gate(
    store: AnalyticsStore, tmp_path: Path, template: str
) -> None:
    secret = tmp_path / "secret.csv"
    secret.write_text("a,b\n1,2\n", encoding="utf-8")
    sql = template.format(path=secret.as_posix(), folder=tmp_path.as_posix())

    with pytest.raises(duckdb.Error):
        store.run_approved_select(sql, max_rows=5, timeout_seconds=5)


def test_the_store_checks_its_own_limits(store: AnalyticsStore) -> None:
    with pytest.raises(AnalyticsStoreError):
        store.run_approved_select("SELECT 1", max_rows=-1, timeout_seconds=1)
    with pytest.raises(AnalyticsStoreError):
        store.run_approved_select("SELECT 1", max_rows=1, timeout_seconds=0)
    with pytest.raises(AnalyticsStoreError):
        store.run_approved_select("SELECT $1", max_rows=1, timeout_seconds=1)
    with pytest.raises(AnalyticsStoreError):
        store.run_approved_select("not sql at all", max_rows=1, timeout_seconds=1)


def test_at_most_one_row_more_than_the_cap_is_fetched(store: AnalyticsStore) -> None:
    sql = f'SELECT "order_id" FROM "{ORDERS.physical_table}" ORDER BY 1'

    assert len(store.run_approved_select(sql, max_rows=2, timeout_seconds=5).rows) == 3
    assert len(store.run_approved_select(sql, max_rows=10, timeout_seconds=5).rows) == 5
    assert store.run_approved_select(sql, max_rows=0, timeout_seconds=5).rows == [(1,)]


# --- time limit and cancellation --------------------------------------------


@pytest.fixture
def heavy(store: AnalyticsStore) -> str:
    """Approved SQL that would run for a very long time."""
    from tests.test_sql_guard import table

    heavy_table = table("heavy", 9, "k", "v")
    frame = pl.DataFrame({"k": [1] * HEAVY_ROWS, "v": list(range(HEAVY_ROWS))})
    store.create_table(heavy_table.physical_table, frame, [("k", "integer"), ("v", "integer")])
    return approve(HEAVY_SQL, {"heavy": heavy_table}, max_rows=10).sql


def test_a_query_that_runs_too_long_is_interrupted(store: AnalyticsStore, heavy: str) -> None:
    started = time.monotonic()

    with pytest.raises(QueryInterrupted) as interrupted:
        store.run_approved_select(heavy, max_rows=10, timeout_seconds=0.3)

    assert interrupted.value.timed_out is True
    assert time.monotonic() - started < 10
    # The store keeps working afterwards.
    assert store.ping()
    assert store.run_approved_select("SELECT 1", max_rows=1, timeout_seconds=5).rows == [(1,)]


def test_a_running_query_can_be_cancelled_from_another_thread(
    store: AnalyticsStore, heavy: str
) -> None:
    interrupters: list[Callable[[], None]] = []
    started = threading.Event()

    def on_start(interrupt: Callable[[], None]) -> None:
        interrupters.append(interrupt)
        started.set()

    outcome: list[BaseException | SelectResult] = []

    def work() -> None:
        try:
            outcome.append(
                store.run_approved_select(heavy, max_rows=10, timeout_seconds=60, on_start=on_start)
            )
        except BaseException as error:
            outcome.append(error)

    thread = threading.Thread(target=work)
    thread.start()
    assert started.wait(10)
    time.sleep(0.2)
    interrupters[0]()
    thread.join(15)

    assert not thread.is_alive()
    assert isinstance(outcome[0], QueryInterrupted)
    assert outcome[0].timed_out is False
    assert store.ping()


def test_a_cancellation_sent_before_the_statement_starts_is_not_lost(
    store: AnalyticsStore, heavy: str
) -> None:
    # Regression: the stop signal used to be a single interrupt. Sent before
    # DuckDB had begun executing, it had no effect and the query ran on until
    # its time limit.
    started = time.monotonic()

    with pytest.raises(QueryInterrupted) as interrupted:
        store.run_approved_select(
            heavy, max_rows=10, timeout_seconds=60, on_start=lambda stop: stop()
        )

    assert interrupted.value.timed_out is False
    assert time.monotonic() - started < 10
    assert store.run_approved_select("SELECT 1", max_rows=1, timeout_seconds=5).rows == [(1,)]


def test_a_finished_query_leaves_no_watchdog_behind(store: AnalyticsStore) -> None:
    before = threading.active_count()

    for _ in range(20):
        store.run_approved_select("SELECT 1", max_rows=1, timeout_seconds=60)

    assert threading.active_count() == before


# --- the executor: catalog, shaping, errors ---------------------------------

ORDERS_CSV = b"order_id,product_id,qty\n1,10,2\n2,20,1\n3,20,5\n4,,3\n5,40,1\n"
PRODUCTS_CSV = "product_id,name,price\n10,공책,1500\n20,펜,500\n30,자,800\n".encode()


def run(app: FastAPI, sql: str, **options: Any) -> QueryOutcome:
    state = app.state
    registry = options.pop("registry", None) or QueryRegistry(state.settings.sql_max_concurrent)
    with session_of(app) as session:
        return run_query(
            session,
            state.analytics_store,
            state.settings,
            registry,
            sql,
            query_id=options.pop("query_id", new_id()),
            **options,
        )


def failure(app: FastAPI, sql: str, **options: Any) -> AppError:
    with pytest.raises(AppError) as error:
        run(app, sql, **options)
    return error.value


@pytest.fixture
def shop(client: TestClient, app: FastAPI) -> FastAPI:
    import_sales(client, ORDERS_CSV, "orders.csv")
    import_sales(client, PRODUCTS_CSV, "products.csv")
    return app


def test_a_query_over_imported_datasets(shop: FastAPI) -> None:
    outcome = run(
        shop,
        "SELECT p.name, sum(o.qty) AS total, avg(o.qty) AS mean, count(*) AS n "
        "FROM orders o JOIN products p USING (product_id) GROUP BY p.name ORDER BY total DESC",
    )

    assert [(column.name, column.type) for column in outcome.columns] == [
        ("name", "string"),
        ("total", "integer"),
        ("mean", "float"),
        ("n", "integer"),
    ]
    assert outcome.rows == [["펜", 6, 3.0, 2], ["공책", 2, 2.0, 1]]
    assert (outcome.truncated, outcome.row_limit) == (False, 200)
    assert outcome.duration_ms >= 0
    assert [(t.name, t.version_number) for t in outcome.tables] == [("orders", 1), ("products", 1)]


def test_values_are_json_safe_and_typed(shop: FastAPI) -> None:
    outcome = run(
        shop,
        "SELECT CAST('2026-03-04' AS DATE) AS d, CAST('2026-03-04 05:06:07' AS TIMESTAMP) AS ts, "
        "CAST('05:06:07' AS TIME) AS t, qty > 1 AS flag, CAST(qty AS DECIMAL(10, 2)) AS dec, "
        "qty * 9007199254740993 AS big, NULL AS nothing, CAST(qty AS VARCHAR) AS text, "
        "qty / 0 AS inf FROM orders ORDER BY order_id LIMIT 1",
    )

    assert [(column.name, column.type) for column in outcome.columns] == [
        ("d", "date"),
        ("ts", "datetime"),
        ("t", "time"),
        ("flag", "boolean"),
        ("dec", "decimal"),
        ("big", "integer"),
        # An untyped NULL has no column type of the app; it is shown as text.
        ("nothing", "string"),
        ("text", "string"),
        ("inf", "float"),
    ]
    assert outcome.rows == [
        [
            "2026-03-04",
            "2026-03-04 05:06:07",
            "05:06:07",
            True,
            # A decimal keeps every digit as text (ADR-017).
            "2.00",
            # Beyond what JavaScript can represent exactly, so sent as text.
            "18014398509481986",
            None,
            "2",
            # Division by zero is infinity in DuckDB; JSON has no such number.
            "Infinity",
        ]
    ]


def test_exact_numbers_keep_every_digit(shop: FastAPI) -> None:
    # Review cases (2026-11-16): decimals and 128-bit sums used to become floats.
    outcome = run(
        shop,
        "SELECT CAST('12345678901234567.89' AS DECIMAL(38, 2)) AS amount, "
        "CAST('0.0000001' AS DECIMAL(18, 7)) AS tiny, "
        "sum(x) AS total FROM (SELECT 9007199254740993::BIGINT AS x UNION ALL SELECT 0) AS t",
    )

    assert [(column.name, column.type) for column in outcome.columns] == [
        ("amount", "decimal"),
        ("tiny", "decimal"),
        ("total", "integer"),
    ]
    assert outcome.rows == [["12345678901234567.89", "0.0000001", "9007199254740993"]]


def test_results_are_cut_at_the_row_limit_and_say_so(shop: FastAPI) -> None:
    cut = run(shop, "SELECT order_id FROM orders ORDER BY order_id", max_rows=2)
    assert (cut.rows, cut.truncated, cut.row_limit) == ([[1], [2]], True, 2)

    exact = run(shop, "SELECT order_id FROM orders ORDER BY order_id LIMIT 2", max_rows=2)
    assert (exact.rows, exact.truncated) == ([[1], [2]], False)

    whole = run(shop, "SELECT order_id FROM orders ORDER BY order_id", max_rows=5)
    assert (len(whole.rows), whole.truncated) == (5, False)


def test_the_row_limit_follows_the_settings(tmp_path: Path) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", sql_default_rows=2, sql_max_rows=3)
    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        import_sales(client, ORDERS_CSV, "orders.csv")

        assert run(app, "SELECT * FROM orders").row_limit == 2
        assert run(app, "SELECT * FROM orders", max_rows=999_999).row_limit == 3
        assert len(run(app, "SELECT * FROM orders LIMIT 100", max_rows=999_999).rows) == 3


def test_a_refused_query_never_reaches_the_database(
    shop: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    def forbidden(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("a refused query was executed")

    monkeypatch.setattr(AnalyticsStore, "run_approved_select", forbidden)

    for sql in (
        "DROP TABLE orders",
        "SELECT * FROM read_csv_auto('/etc/passwd')",
        "SELECT 1; SELECT 2",
    ):
        error = failure(shop, sql)
        assert (error.code.value, error.status_code) == ("QUERY_DENIED", 422)
        assert error.message
        assert [detail.field for detail in error.details] == ["reason"]


def test_the_newest_version_is_queried_and_archived_datasets_are_not(
    client: TestClient, app: FastAPI
) -> None:
    first = import_sales(client, ORDERS_CSV, "orders.csv")
    assert run(app, "SELECT count(*) FROM orders").rows == [[5]]

    newer = client.post(
        "/api/v1/datasets/import",
        files={"file": ("orders.csv", b"order_id,product_id,qty\n1,10,2\n", "text/csv")},
        data={"dataset_id": first["dataset"]["id"]},
    )
    assert newer.status_code == 201, newer.text
    outcome = run(app, "SELECT count(*) FROM orders")
    assert outcome.rows == [[1]]
    assert outcome.tables[0].version_number == 2
    assert outcome.tables[0].version_id == newer.json()["version"]["id"]

    with session_of(app) as session:
        session.get(Dataset, first["dataset"]["id"]).archived_at = utcnow()  # type: ignore[union-attr]
        session.commit()
        assert load_catalog(session) == {}
    assert failure(app, "SELECT count(*) FROM orders").code.value == "QUERY_DENIED"


def test_mistakes_in_a_query_are_explained_without_internal_names(shop: FastAPI) -> None:
    unknown = failure(shop, "SELECT nope FROM orders")
    assert (unknown.code.value, unknown.status_code) == ("QUERY_FAILED", 400)
    (detail,) = unknown.details
    assert "nope" in detail.message
    assert "ds_" not in detail.message
    assert "__row_index" not in detail.message
    assert "\n" not in detail.message

    conversion = failure(shop, "SELECT CAST('abc' AS INTEGER)")
    assert conversion.code.value == "QUERY_FAILED"
    assert "abc" in conversion.details[0].message

    types = failure(shop, "SELECT name + 1 FROM products")
    assert types.code.value == "QUERY_FAILED"


def test_internal_names_are_removed_from_engine_messages() -> None:
    error = duckdb.BinderException(
        'Table "ds_0123456789abcdef0123456789abcdef" has no column __row_index '
        "(dc_cte_3)\nLINE 1: SELECT secret FROM ..."
    )

    detail = query_executor._safe_detail(error)

    assert detail == 'Table "(데이터셋)" has no column (내부 이름) ((내부 이름))'


def test_engine_failures_the_user_cannot_fix_stay_out_of_the_response(
    shop: FastAPI, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def out_of_memory(*_args: Any, **_kwargs: Any) -> Any:
        raise duckdb.OutOfMemoryException("could not allocate 12345 bytes at C:/private/path")

    monkeypatch.setattr(AnalyticsStore, "run_approved_select", out_of_memory)
    memory = failure(shop, "SELECT * FROM orders")
    assert (memory.code.value, memory.status_code, memory.details) == ("RESOURCE_LIMIT", 413, [])

    def internal(*_args: Any, **_kwargs: Any) -> Any:
        raise duckdb.InternalException("assertion failed at C:/private/path/file.cpp")

    monkeypatch.setattr(AnalyticsStore, "run_approved_select", internal)
    with caplog.at_level(logging.ERROR):
        other = failure(shop, "SELECT * FROM orders")
    assert (other.code.value, other.details) == ("QUERY_FAILED", [])
    assert "private" not in other.message
    assert "private" not in caplog.text


def test_query_text_and_values_are_never_logged(
    shop: FastAPI, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG):
        run(shop, "SELECT 'TOP-SECRET-LITERAL' AS s, name FROM products")
        failure(shop, "SELECT 'TOP-SECRET-LITERAL' FROM read_csv('TOP-SECRET-FILE')")
        failure(shop, "SELECT top_secret_column FROM orders")
        failure(shop, "PRAGMA top_secret_pragma")

    assert "TOP-SECRET" not in caplog.text
    assert "top_secret" not in caplog.text
    assert "공책" not in caplog.text
    assert "query finished" in caplog.text


# --- the executor: time limit, cancellation, concurrency --------------------


def heavy_csv() -> bytes:
    lines = ["k,v", *(f"1,{index}" for index in range(HEAVY_ROWS))]
    return ("\n".join(lines) + "\n").encode()


def test_a_slow_query_hits_the_time_limit(tmp_path: Path) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", sql_timeout_seconds=0.3)
    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        import_sales(client, heavy_csv(), "heavy.csv")

        error = failure(app, HEAVY_SQL)

        assert (error.code.value, error.status_code) == ("RESOURCE_LIMIT", 408)
        assert "0.3초" in error.message
        # The app still answers and the data is intact.
        assert run(app, "SELECT count(*) FROM heavy").rows == [[HEAVY_ROWS]]
        assert client.get("/api/v1/health").json()["status"] == "ok"


def test_a_running_query_is_cancelled_by_its_id(client: TestClient, app: FastAPI) -> None:
    import_sales(client, heavy_csv(), "heavy.csv")
    registry = QueryRegistry(2)
    outcome: list[BaseException | QueryOutcome] = []

    def work() -> None:
        try:
            outcome.append(run(app, HEAVY_SQL, registry=registry, query_id="slow-query"))
        except BaseException as error:
            outcome.append(error)

    thread = threading.Thread(target=work)
    thread.start()
    deadline = time.monotonic() + 15
    while not registry.cancel("slow-query"):
        assert time.monotonic() < deadline, "the query never started"
        time.sleep(0.01)
    thread.join(20)

    assert not thread.is_alive()
    (error,) = outcome
    assert isinstance(error, AppError)
    assert (error.code.value, error.status_code) == ("CANCELLED", 409)
    # Once it has ended there is nothing left to cancel.
    assert registry.cancel("slow-query") is False
    assert run(app, "SELECT count(*) FROM heavy", registry=registry).rows == [[HEAVY_ROWS]]


def test_a_cancellation_that_arrives_before_the_query_starts_still_stops_it() -> None:
    registry = QueryRegistry(1)
    stopped: list[str] = []

    with registry.slot("early") as attach:
        assert registry.cancel("early") is True
        assert registry.was_cancelled("early")
        attach(lambda: stopped.append("interrupted"))

    assert stopped == ["interrupted"]
    assert registry.cancel("early") is False
    assert not registry.was_cancelled("early")


def test_only_so_many_queries_run_at_once() -> None:
    registry = QueryRegistry(2)

    with registry.slot("a"), registry.slot("b"):
        with pytest.raises(AppError) as busy, registry.slot("c"):
            pass
        assert (busy.value.code.value, busy.value.status_code) == ("RESOURCE_LIMIT", 429)
        with pytest.raises(AppError) as twice, registry.slot("a"):
            pass
        assert (twice.value.code.value, twice.value.status_code) == ("CONFLICT", 409)

    # Places are given back, also after a failure.
    with pytest.raises(RuntimeError), registry.slot("d"):
        raise RuntimeError("query failed")
    with registry.slot("c"), registry.slot("d"):
        pass


def test_the_concurrency_limit_applies_to_real_queries(shop: FastAPI) -> None:
    registry = QueryRegistry(1)

    with registry.slot("occupied"):
        error = failure(shop, "SELECT * FROM orders", registry=registry)

    assert (error.code.value, error.status_code) == ("RESOURCE_LIMIT", 429)
    assert len(run(shop, "SELECT * FROM orders", registry=registry).rows) == 5
