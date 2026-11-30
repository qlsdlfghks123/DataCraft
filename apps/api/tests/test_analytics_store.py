"""AnalyticsStore: atomic loads, safe identifiers, locked-down DuckDB."""

from __future__ import annotations

import datetime as dt
import threading
from collections.abc import Iterator
from pathlib import Path

import duckdb
import polars as pl
import pytest

from app.db.analytics_store import ROW_INDEX_COLUMN, AnalyticsStore, AnalyticsStoreError
from app.db.types import new_physical_table_name

FRAME = pl.DataFrame(
    {
        "id": [1, 2, 3],
        "이름": ["사과", None, "감"],
        "amount": [1200.5, None, 900.0],
        "active": [True, False, None],
        "day": [dt.date(2026, 1, 1), None, dt.date(2026, 1, 3)],
        "ts": [dt.datetime(2026, 1, 1, 9, 30), None, dt.datetime(2026, 1, 3, 23, 59, 59)],
        "at": [dt.time(9, 30), None, dt.time(23, 59, 59)],
    },
    schema_overrides={"ts": pl.Datetime("us")},
)
COLUMN_TYPES = [
    ("id", "integer"),
    ("이름", "string"),
    ("amount", "float"),
    ("active", "boolean"),
    ("day", "date"),
    ("ts", "datetime"),
    ("at", "time"),
]


def open_store(tmp_path: Path) -> AnalyticsStore:
    return AnalyticsStore(
        tmp_path / "analytics.duckdb", memory_limit_mb=256, temp_dir=tmp_path / "duckdb-tmp"
    )


@pytest.fixture
def store(tmp_path: Path) -> Iterator[AnalyticsStore]:
    store = open_store(tmp_path)
    yield store
    store.close()


# --- loading and reading ----------------------------------------------------


def test_table_roundtrip_preserves_values_types_and_order(store: AnalyticsStore) -> None:
    table = new_physical_table_name()

    assert store.create_table(table, FRAME, COLUMN_TYPES) == 3

    assert store.table_exists(table)
    assert store.list_tables() == [table]
    assert store.count_rows(table) == 3
    assert store.column_names(table) == FRAME.columns
    assert store.read_frame(table).equals(FRAME)
    assert store.fetch_page(table, offset=0, limit=10) == FRAME.rows()


def test_pages_follow_original_row_order(store: AnalyticsStore) -> None:
    table = new_physical_table_name()
    frame = pl.DataFrame({"n": [5, 3, 9, 1, 7, 2]})
    store.create_table(table, frame, [("n", "integer")])

    assert store.fetch_page(table, offset=0, limit=2) == [(5,), (3,)]
    assert store.fetch_page(table, offset=2, limit=3) == [(9,), (1,), (7,)]
    assert store.fetch_page(table, offset=5, limit=10) == [(2,)]
    assert store.fetch_page(table, offset=6, limit=10) == []
    assert store.fetch_page(table, offset=0, limit=0) == []


def test_column_subset_and_internal_row_index_is_hidden(store: AnalyticsStore) -> None:
    table = new_physical_table_name()
    store.create_table(table, FRAME, COLUMN_TYPES)

    assert store.fetch_page(table, offset=0, limit=1, columns=["amount", "id"]) == [(1200.5, 1)]
    assert ROW_INDEX_COLUMN not in store.column_names(table)
    assert ROW_INDEX_COLUMN not in store.read_frame(table).columns


@pytest.mark.parametrize("columns", [["missing"], [ROW_INDEX_COLUMN], [], ["id", "id; DROP"]])
def test_unknown_columns_are_refused(store: AnalyticsStore, columns: list[str]) -> None:
    table = new_physical_table_name()
    store.create_table(table, FRAME, COLUMN_TYPES)

    with pytest.raises(AnalyticsStoreError):
        store.fetch_page(table, offset=0, limit=1, columns=columns)


def test_awkward_column_names_are_quoted_not_interpreted(store: AnalyticsStore) -> None:
    table = new_physical_table_name()
    names = ["select", 'a"b', "x; DROP TABLE t; --", "with space", "'quoted'"]
    frame = pl.DataFrame({name: [index] for index, name in enumerate(names)})

    store.create_table(table, frame, [(name, "integer") for name in names])

    assert store.column_names(table) == names
    assert store.fetch_page(table, offset=0, limit=1, columns=list(reversed(names))) == [
        (4, 3, 2, 1, 0)
    ]
    assert store.list_tables() == [table]


# --- identifiers ------------------------------------------------------------


@pytest.mark.parametrize(
    "table_name",
    [
        "sales",
        "ds_short",
        "ds_" + "a" * 32 + "; DROP TABLE x",
        'ds_"' + "a" * 31,
        "main.ds_" + "a" * 32,
        "ds_" + "A" * 32,
        "",
    ],
)
def test_only_server_generated_table_names_are_accepted(
    store: AnalyticsStore, table_name: str
) -> None:
    for operation in (
        lambda: store.create_table(table_name, FRAME, COLUMN_TYPES),
        lambda: store.drop_table(table_name),
        lambda: store.table_exists(table_name),
        lambda: store.count_rows(table_name),
        lambda: store.fetch_page(table_name, offset=0, limit=1),
        lambda: store.read_frame(table_name),
    ):
        with pytest.raises(AnalyticsStoreError):
            operation()
    assert store.list_tables() == []


# --- atomicity --------------------------------------------------------------


def test_failed_load_leaves_no_table(store: AnalyticsStore) -> None:
    table = new_physical_table_name()
    # Declared as integer, but the data is text: the INSERT fails after CREATE.
    frame = pl.DataFrame({"n": ["not", "numbers"]})

    with pytest.raises(duckdb.Error):
        store.create_table(table, frame, [("n", "integer")])

    assert not store.table_exists(table)
    assert store.list_tables() == []
    # The store keeps working after a rolled back transaction.
    assert store.create_table(table, FRAME, COLUMN_TYPES) == 3


@pytest.mark.parametrize(
    "column_types",
    [
        [("id", "integer")],
        [(name, kind) for name, kind in reversed(COLUMN_TYPES)],
        [("id", "decimal"), *COLUMN_TYPES[1:]],
    ],
    ids=["too-few", "wrong-order", "unknown-type"],
)
def test_mismatched_column_definitions_are_refused(
    store: AnalyticsStore, column_types: list[tuple[str, str]]
) -> None:
    table = new_physical_table_name()

    with pytest.raises(AnalyticsStoreError):
        store.create_table(table, FRAME, column_types)

    assert not store.table_exists(table)


def test_reserved_row_index_column_is_refused(store: AnalyticsStore) -> None:
    frame = pl.DataFrame({ROW_INDEX_COLUMN: [1]})

    with pytest.raises(AnalyticsStoreError):
        store.create_table(new_physical_table_name(), frame, [(ROW_INDEX_COLUMN, "integer")])


def test_existing_table_is_never_overwritten(store: AnalyticsStore) -> None:
    table = new_physical_table_name()
    store.create_table(table, FRAME, COLUMN_TYPES)

    with pytest.raises(duckdb.Error):
        store.create_table(table, pl.DataFrame({"x": [1]}), [("x", "integer")])

    assert store.read_frame(table).equals(FRAME)


def test_drop_table(store: AnalyticsStore) -> None:
    table = new_physical_table_name()
    store.create_table(table, FRAME, COLUMN_TYPES)

    assert store.drop_table(table) is True
    assert store.drop_table(table) is False
    assert not store.table_exists(table)


def test_concurrent_loads_are_serialized(store: AnalyticsStore) -> None:
    tables = [new_physical_table_name() for _ in range(8)]
    errors: list[BaseException] = []

    def load(index: int) -> None:
        try:
            frame = pl.DataFrame({"n": list(range(index, index + 500))})
            store.create_table(tables[index], frame, [("n", "integer")])
        except BaseException as exc:
            errors.append(exc)

    threads = [threading.Thread(target=load, args=(index,)) for index in range(len(tables))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    assert store.list_tables() == sorted(tables)
    for index, table in enumerate(tables):
        assert store.fetch_page(table, offset=0, limit=1) == [(index,)]
        assert store.count_rows(table) == 500


# --- persistence and ownership ----------------------------------------------


def test_tables_survive_reopen(tmp_path: Path) -> None:
    table = new_physical_table_name()
    first = open_store(tmp_path)
    first.create_table(table, FRAME, COLUMN_TYPES)
    first.close()

    second = open_store(tmp_path)
    try:
        assert second.list_tables() == [table]
        assert second.read_frame(table).equals(FRAME)
    finally:
        second.close()


def test_closed_store_refuses_work(tmp_path: Path) -> None:
    store = open_store(tmp_path)
    store.close()
    store.close()  # idempotent

    assert store.ping() is False
    with pytest.raises(AnalyticsStoreError):
        store.list_tables()


def test_database_file_has_a_single_owner(store: AnalyticsStore, tmp_path: Path) -> None:
    with pytest.raises(duckdb.Error):
        duckdb.connect(str(tmp_path / "analytics.duckdb"))


def test_frozen_file_releases_the_database_and_reopens(store: AnalyticsStore) -> None:
    """The copy before a storage reset reads the file through its own handle.

    Windows refuses that while DuckDB holds the file, so the store lets go of it
    for the duration and readers wait (ADR-036).
    """
    table = new_physical_table_name()
    store.create_table(table, FRAME, COLUMN_TYPES)
    seen: list[list[str]] = []

    with store.frozen_file() as path:
        other = duckdb.connect(str(path), read_only=True)
        try:
            assert other.execute("SELECT count(*) FROM duckdb_tables()").fetchone() == (1,)
        finally:
            other.close()
        reader = threading.Thread(target=lambda: seen.append(store.list_tables()))
        reader.start()
        reader.join(timeout=0.2)
        assert reader.is_alive(), "a reader waits while the file is frozen"

    reader.join(timeout=5)
    assert seen == [[table]]
    assert store.read_frame(table).equals(FRAME)


# --- locked-down configuration ----------------------------------------------


def test_security_settings_are_active_and_locked(store: AnalyticsStore) -> None:
    with store._cursor() as cursor:
        settings = dict(
            cursor.execute(
                "SELECT name, lower(value) FROM duckdb_settings() WHERE name IN "
                "('enable_external_access', 'autoinstall_known_extensions', "
                "'autoload_known_extensions', 'allow_community_extensions', "
                "'python_enable_replacements', 'lock_configuration')"
            ).fetchall()
        )
    assert settings == {
        "enable_external_access": "false",
        "autoinstall_known_extensions": "false",
        "autoload_known_extensions": "false",
        "allow_community_extensions": "false",
        "python_enable_replacements": "false",
        "lock_configuration": "true",
    }


def test_temporary_disk_use_is_bounded(tmp_path: Path) -> None:
    store = AnalyticsStore(
        tmp_path / "analytics.duckdb",
        memory_limit_mb=256,
        temp_dir=tmp_path / "duckdb-tmp",
        max_temp_mb=64,
    )
    try:
        with store._cursor() as cursor:
            row = cursor.execute(
                "SELECT value FROM duckdb_settings() WHERE name = 'max_temp_directory_size'"
            ).fetchone()
        assert row == ("64.0 MiB",)
    finally:
        store.close()


def test_a_table_name_never_resolves_to_a_python_variable(store: AnalyticsStore) -> None:
    leaked_frame = pl.DataFrame({"secret": [1]})

    with store._cursor() as cursor, pytest.raises(duckdb.Error):
        cursor.execute("SELECT * FROM leaked_frame")
    assert leaked_frame.height == 1


@pytest.mark.parametrize(
    "statement",
    [
        "SET enable_external_access = true",
        "SET python_enable_replacements = true",
        "SET allow_community_extensions = true",
        "SET max_temp_directory_size = '100GB'",
        "SET autoload_known_extensions = true",
        "SET autoinstall_known_extensions = true",
        "SET lock_configuration = false",
        "SET memory_limit = '64GB'",
        "RESET enable_external_access",
    ],
)
def test_configuration_cannot_be_changed(store: AnalyticsStore, statement: str) -> None:
    with store._cursor() as cursor, pytest.raises(duckdb.Error):
        cursor.execute(statement)


def test_external_access_is_impossible_even_for_internal_code(
    store: AnalyticsStore, tmp_path: Path
) -> None:
    """Defense in depth: the database itself cannot touch files or the network."""
    secret = tmp_path / "secret.csv"
    secret.write_text("a,b\n1,2\n", encoding="utf-8")
    target = (tmp_path / "leak.csv").as_posix()
    table = new_physical_table_name()
    store.create_table(table, FRAME, COLUMN_TYPES)

    statements = [
        f"SELECT * FROM read_csv_auto('{secret.as_posix()}')",
        f"SELECT * FROM read_csv('{secret.as_posix()}')",
        f"SELECT * FROM read_text('{secret.as_posix()}')",
        f"SELECT * FROM read_blob('{secret.as_posix()}')",
        f"SELECT * FROM '{secret.as_posix()}'",
        f"SELECT * FROM glob('{tmp_path.as_posix()}/*')",
        "SELECT * FROM read_parquet('https://example.invalid/x.parquet')",
        "SELECT * FROM read_json('http://127.0.0.1:1/x.json')",
        f"COPY {table} TO '{target}'",
        f"COPY (SELECT 1) TO '{target}' (FORMAT csv)",
        f"EXPORT DATABASE '{tmp_path.as_posix()}/dump'",
        f"ATTACH '{(tmp_path / 'other.duckdb').as_posix()}' AS other",
        "INSTALL httpfs",
        "LOAD httpfs",
    ]
    with store._cursor() as cursor:
        for statement in statements:
            with pytest.raises(duckdb.Error):
                cursor.execute(statement).fetchall()

    assert not (tmp_path / "leak.csv").exists()
    assert not (tmp_path / "dump").exists()
    assert not (tmp_path / "other.duckdb").exists()
