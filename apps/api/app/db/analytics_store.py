"""AnalyticsStore: the only code that talks to DuckDB.

One API process owns one embedded DuckDB file (ADR-004). Every statement is
generated here from validated identifiers; callers never pass SQL text.

The database is opened with external access and extension loading disabled
and its configuration locked, so no connection of this instance can read or
write files, attach databases or reach the network.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import duckdb
import polars as pl

from app.core.logging import get_logger
from app.db.types import is_physical_table_name

ROW_INDEX_COLUMN = "__row_index"

# Internal logical type -> DuckDB column type.
DUCKDB_TYPES: dict[str, str] = {
    "integer": "BIGINT",
    "float": "DOUBLE",
    "boolean": "BOOLEAN",
    "string": "VARCHAR",
    "date": "DATE",
    "datetime": "TIMESTAMP",
    "time": "TIME",
}

_REQUIRED_SETTINGS = {
    "enable_external_access": "false",
    "autoinstall_known_extensions": "false",
    "autoload_known_extensions": "false",
    "lock_configuration": "true",
}

logger = get_logger("analytics")


class AnalyticsStoreError(Exception):
    """An analytics operation was refused or failed."""


def quote_identifier(name: str) -> str:
    """Quote a column identifier for DuckDB. NUL cannot be represented and is refused."""
    if not name or "\x00" in name:
        raise AnalyticsStoreError("invalid identifier")
    return '"' + name.replace('"', '""') + '"'


def require_table_name(table_name: str) -> str:
    """Accept only server-generated ``ds_<uuidhex>`` names (safe unquoted)."""
    if not is_physical_table_name(table_name):
        raise AnalyticsStoreError("invalid table name")
    return table_name


class AnalyticsStore:
    def __init__(self, db_path: Path, *, memory_limit_mb: int, temp_dir: Path) -> None:
        temp_dir.mkdir(parents=True, exist_ok=True)
        self._write_lock = threading.RLock()
        self._closed = False
        self._conn = duckdb.connect(
            str(db_path),
            config={
                "enable_external_access": False,
                "autoinstall_known_extensions": False,
                "autoload_known_extensions": False,
                "memory_limit": f"{memory_limit_mb}MB",
                "temp_directory": str(temp_dir),
            },
        )
        try:
            self._conn.execute("SET lock_configuration = true")
            self._verify_settings()
        except BaseException:
            self._conn.close()
            raise

    def _verify_settings(self) -> None:
        """Fail closed if the security configuration did not take effect."""
        names = ", ".join(f"'{name}'" for name in _REQUIRED_SETTINGS)
        rows = self._conn.execute(
            f"SELECT name, lower(value) FROM duckdb_settings() WHERE name IN ({names})"  # noqa: S608
        ).fetchall()
        actual = dict(rows)
        for name, expected in _REQUIRED_SETTINGS.items():
            if actual.get(name) != expected:
                raise AnalyticsStoreError(f"unsafe DuckDB configuration: {name}")

    # --- connections --------------------------------------------------------

    @contextmanager
    def _cursor(self) -> Iterator[duckdb.DuckDBPyConnection]:
        """A short-lived cursor; DuckDB cursors of one database are independent."""
        if self._closed:
            raise AnalyticsStoreError("store is closed")
        with self._write_lock:
            cursor = self._conn.cursor()
        try:
            yield cursor
        finally:
            cursor.close()

    def close(self) -> None:
        with self._write_lock:
            if not self._closed:
                self._closed = True
                self._conn.close()

    def ping(self) -> bool:
        try:
            with self._cursor() as cursor:
                return cursor.execute("SELECT 1").fetchone() == (1,)
        except (duckdb.Error, AnalyticsStoreError):
            return False

    # --- catalog ------------------------------------------------------------

    def list_tables(self) -> list[str]:
        with self._cursor() as cursor:
            rows = cursor.execute(
                "SELECT table_name FROM duckdb_tables() WHERE schema_name = 'main' ORDER BY 1"
            ).fetchall()
        return [name for (name,) in rows if is_physical_table_name(name)]

    def table_exists(self, table_name: str) -> bool:
        require_table_name(table_name)
        with self._cursor() as cursor:
            row = cursor.execute(
                "SELECT count(*) FROM duckdb_tables() "
                "WHERE schema_name = 'main' AND table_name = ?",
                [table_name],
            ).fetchone()
        return bool(row and row[0])

    def column_names(self, table_name: str) -> list[str]:
        """User-visible columns of a table in order (the row index is internal)."""
        require_table_name(table_name)
        with self._cursor() as cursor:
            rows = cursor.execute(
                "SELECT column_name FROM duckdb_columns() "
                "WHERE schema_name = 'main' AND table_name = ? ORDER BY column_index",
                [table_name],
            ).fetchall()
        if not rows:
            raise AnalyticsStoreError("table does not exist")
        return [name for (name,) in rows if name != ROW_INDEX_COLUMN]

    def count_rows(self, table_name: str) -> int:
        require_table_name(table_name)
        with self._cursor() as cursor:
            row = cursor.execute(f"SELECT count(*) FROM {table_name}").fetchone()  # noqa: S608
        return int(row[0]) if row else 0

    # --- mutations (serialized) ---------------------------------------------

    def create_table(
        self, table_name: str, frame: pl.DataFrame, column_types: Sequence[tuple[str, str]]
    ) -> int:
        """Create ``table_name`` from ``frame`` atomically and return its row count.

        ``column_types`` lists ``(column name, logical type)`` in frame order.
        Either the complete table exists afterwards or nothing does.
        """
        require_table_name(table_name)
        if [name for name, _ in column_types] != frame.columns:
            raise AnalyticsStoreError("column list does not match the data")
        definitions = [f"{quote_identifier(ROW_INDEX_COLUMN)} BIGINT NOT NULL"]
        for name, logical_type in column_types:
            if name == ROW_INDEX_COLUMN or logical_type not in DUCKDB_TYPES:
                raise AnalyticsStoreError("unsupported column definition")
            definitions.append(f"{quote_identifier(name)} {DUCKDB_TYPES[logical_type]}")

        arrow_table = frame.with_row_index(ROW_INDEX_COLUMN).to_arrow()
        view_name = f"incoming_{table_name}"
        with self._write_lock, self._cursor() as cursor:
            cursor.execute("BEGIN TRANSACTION")
            try:
                cursor.execute(f"CREATE TABLE {table_name} ({', '.join(definitions)})")
                cursor.register(view_name, arrow_table)
                try:
                    cursor.execute(f"INSERT INTO {table_name} SELECT * FROM {view_name}")  # noqa: S608
                finally:
                    cursor.unregister(view_name)
                row = cursor.execute(f"SELECT count(*) FROM {table_name}").fetchone()  # noqa: S608
                inserted = int(row[0]) if row else -1
                if inserted != frame.height:
                    raise AnalyticsStoreError("row count mismatch after load")
                cursor.execute("COMMIT")
            except BaseException:
                cursor.execute("ROLLBACK")
                raise
            # Flush the write-ahead log so the table survives an abrupt stop.
            cursor.execute("CHECKPOINT")
        logger.info("table created", extra={"table": table_name, "rows": inserted})
        return inserted

    def drop_table(self, table_name: str) -> bool:
        """Drop a table if it exists. Returns True when a table was removed."""
        require_table_name(table_name)
        with self._write_lock, self._cursor() as cursor:
            existed = self.table_exists(table_name)
            cursor.execute(f"DROP TABLE IF EXISTS {table_name}")
        if existed:
            logger.info("table dropped", extra={"table": table_name})
        return existed

    # --- reads --------------------------------------------------------------

    def _select_list(self, table_name: str, columns: Sequence[str] | None) -> str:
        available = self.column_names(table_name)
        selected = list(columns) if columns is not None else available
        unknown = [name for name in selected if name not in available]
        if unknown or not selected:
            raise AnalyticsStoreError("unknown column")
        return ", ".join(quote_identifier(name) for name in selected)

    def fetch_page(
        self,
        table_name: str,
        *,
        offset: int,
        limit: int,
        columns: Sequence[str] | None = None,
    ) -> list[tuple[Any, ...]]:
        """Rows in their original order. ``limit`` must already be capped by the caller."""
        require_table_name(table_name)
        if offset < 0 or limit < 0:
            raise AnalyticsStoreError("invalid page")
        select_list = self._select_list(table_name, columns)
        with self._cursor() as cursor:
            return cursor.execute(
                f"SELECT {select_list} FROM {table_name} "  # noqa: S608
                f"ORDER BY {quote_identifier(ROW_INDEX_COLUMN)} LIMIT ? OFFSET ?",
                [limit, offset],
            ).fetchall()

    def read_frame(self, table_name: str, columns: Sequence[str] | None = None) -> pl.DataFrame:
        """The whole table (without the row index) as a Polars frame, in original order."""
        require_table_name(table_name)
        select_list = self._select_list(table_name, columns)
        with self._cursor() as cursor:
            arrow_table = cursor.sql(
                f"SELECT {select_list} FROM {table_name} "  # noqa: S608
                f"ORDER BY {quote_identifier(ROW_INDEX_COLUMN)}"
            ).to_arrow_table()
        frame = pl.from_arrow(arrow_table)
        if not isinstance(frame, pl.DataFrame):  # pragma: no cover - a table always yields a frame
            raise AnalyticsStoreError("unexpected result")
        return frame
