"""AnalyticsStore: the only code that talks to DuckDB.

One API process owns one embedded DuckDB file (ADR-004). Every statement is
generated here from validated identifiers; callers never pass SQL text.

The database is opened with external access and extension loading disabled
and its configuration locked, so no connection of this instance can read or
write files, attach databases or reach the network.
"""

from __future__ import annotations

import contextlib
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import duckdb
import polars as pl
import pyarrow as pa

from app.core.logging import get_logger
from app.db.types import is_physical_table_name
from app.domain.dashboard_filters import ColumnCondition
from app.domain.text_types import TEXT_CLASS_PATTERNS

ROW_INDEX_COLUMN = "__row_index"

# Internal logical type -> DuckDB column type. A ``decimal`` column takes its
# scale from the data (``duckdb_column_type``).
DUCKDB_TYPES: dict[str, str] = {
    "integer": "BIGINT",
    "float": "DOUBLE",
    "decimal": "DECIMAL",
    "boolean": "BOOLEAN",
    "string": "VARCHAR",
    "date": "DATE",
    "datetime": "TIMESTAMP",
    "time": "TIME",
}
DECIMAL_PRECISION = 38


def duckdb_column_type(logical_type: str, dtype: pl.DataType) -> str:
    """The DuckDB type that stores a frame column of ``logical_type`` exactly."""
    if logical_type == "decimal":
        if not isinstance(dtype, pl.Decimal):
            raise AnalyticsStoreError("decimal column without decimal data")
        scale = dtype.scale or 0
        if not 0 <= scale <= DECIMAL_PRECISION:
            raise AnalyticsStoreError("unsupported decimal scale")
        return f"DECIMAL({DECIMAL_PRECISION}, {scale})"
    if logical_type not in DUCKDB_TYPES:
        raise AnalyticsStoreError("unsupported column definition")
    return DUCKDB_TYPES[logical_type]


_REQUIRED_SETTINGS = {
    "enable_external_access": "false",
    "autoinstall_known_extensions": "false",
    "autoload_known_extensions": "false",
    "allow_community_extensions": "false",
    # A table name must never resolve to a Python variable of this process.
    "python_enable_replacements": "false",
    "lock_configuration": "true",
}

_INTERRUPT_INTERVAL_SECONDS = 0.02

logger = get_logger("analytics")


def _wait_until_readable(path: Path, timeout_seconds: float = 10.0) -> None:
    """Wait until the database file can be opened by another handle.

    A cursor that was still running when the connection closed keeps the
    database open until it finishes; on Windows the file stays locked so long.
    """
    deadline = time.monotonic() + timeout_seconds
    while True:
        try:
            with path.open("rb"):
                return
        except PermissionError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.05)


class AnalyticsStoreError(Exception):
    """An analytics operation was refused or failed."""


class QueryInterrupted(AnalyticsStoreError):
    """A query was stopped: it ran out of time, or it was cancelled."""

    def __init__(self, *, timed_out: bool) -> None:
        super().__init__("query interrupted")
        self.timed_out = timed_out


@dataclass(frozen=True)
class SelectResult:
    #: ``(column name, DuckDB type name)`` in result order.
    columns: list[tuple[str, str]]
    rows: list[tuple[Any, ...]]


@dataclass(frozen=True)
class GroupedResult:
    #: ``(group key, aggregated value)`` in the requested order, at most ``limit``.
    rows: list[tuple[Any, Any]]
    #: Groups the data has in total.
    total_groups: int
    #: Rows left out because their group key is empty (only when asked to skip them).
    skipped_rows: int


@dataclass(frozen=True)
class PointSample:
    #: Evenly spaced ``(x, y)`` pairs in row order, as floating point.
    points: list[tuple[float, float]]
    #: Rows with a finite number in both columns.
    valid_rows: int
    #: The stored values of the same pairs (int, Decimal or float), exactly.
    exact: list[tuple[Any, Any]] = field(default_factory=list)


@dataclass(frozen=True)
class HistogramResult:
    #: ``(start, end, count)`` per bin, in order. The last bin includes its end.
    bins: list[tuple[float, float, int]]
    #: Rows with a finite number in the column.
    valid_rows: int
    #: The stored smallest and largest value, exactly (None without values).
    exact_range: tuple[Any, Any] = (None, None)


@dataclass(frozen=True)
class BatchStream:
    """Arrow batches of a table in row order, and the schema they share."""

    schema: pa.Schema
    batches: Iterator[pa.RecordBatch]


@dataclass(frozen=True)
class ColumnCounts:
    non_null: int
    #: Every non-empty value is the same (False when there is none).
    constant: bool
    #: Text that is empty or only whitespace (0 for other types).
    blank: int
    #: Exact extremes of integer and temporal columns, else None.
    minimum: Any
    maximum: Any


@dataclass(frozen=True)
class NumericMeasure:
    #: Finite values; NaN and infinities are only counted.
    finite: int
    nan: int
    infinite: int
    minimum: float | None
    maximum: float | None
    mean: float | None
    #: Population standard deviation.
    std: float | None
    q1: float | None
    median: float | None
    q3: float | None


@dataclass(frozen=True)
class DuplicateRows:
    #: Rows equal to an earlier row.
    duplicate_rows: int
    #: Distinct rows that occur more than once.
    duplicate_groups: int
    #: ``(row index of the first occurrence, rows in the group)``, earliest first.
    examples: list[tuple[int, int]]


#: How the rows behind a quality finding are picked (T31, ``finding_rows``).
RowFilterKind = Literal["null", "blank", "non_finite", "outside", "text_outside", "duplicate"]


@dataclass(frozen=True)
class RowFilter:
    """Which rows a quality finding is about, by the rule the report counted with.

    ``null``: empty values of ``column``; ``blank``: text that is empty or only
    whitespace; ``non_finite``: NaN and infinities; ``outside``: finite values
    below ``low`` or above ``high``; ``text_outside``: non-empty text that is
    in none of ``classes`` (``TEXT_CLASS_PATTERNS``); ``duplicate``: rows equal
    to an earlier row in every column.
    """

    kind: RowFilterKind
    column: str | None = None
    low: float | None = None
    high: float | None = None
    classes: tuple[str, ...] = ()


@dataclass(frozen=True)
class MatchingRows:
    #: Every row the filter picks, also those not returned.
    total: int
    #: ``(row index, values in column order)`` in original order, at most the limit.
    rows: list[tuple[int, tuple[Any, ...]]]


#: Text that is empty or only whitespace.
_BLANK_TEXT = "'^\\s*$'"
#: Types whose smallest and largest values are reported exactly.
_EXACT_RANGE_TYPES = frozenset({"integer", "decimal", "date", "datetime", "time"})


def _sql_text(value: str) -> str:
    """A fixed string of this module as an SQL literal."""
    return "'" + value.replace("'", "''") + "'"


def _float_or_none(value: Any) -> float | None:
    return None if value is None else float(value)


#: Aggregations a chart may ask for: name -> SQL over a quoted column. Sums
#: are exact for integers (128-bit) and decimals (DECIMAL(38, s)); a mean is
#: a division and is computed in floating point (ADR-017).
_AGGREGATES: dict[str, str] = {
    "sum": "sum({column})",
    "mean": "avg(CAST({column} AS DOUBLE))",
    "min": "min({column})",
    "max": "max({column})",
}
#: Calendar periods a date column may be grouped by: name -> label format.
_TIME_BUCKETS: dict[str, str] = {"year": "%Y", "month": "%Y-%m", "day": "%Y-%m-%d"}
_GROUP_ORDERS: dict[str, str] = {
    "value_desc": "v DESC NULLS LAST, k ASC NULLS LAST",
    "value_asc": "v ASC NULLS LAST, k ASC NULLS LAST",
    "x_asc": "k ASC NULLS LAST",
    "x_desc": "k DESC NULLS LAST",
}


@dataclass
class _Stop:
    #: Why the statement was interrupted, once it was.
    reason: BaseException | None = None


@contextmanager
def _stopper(
    cursor: duckdb.DuckDBPyConnection,
    *,
    timeout_seconds: float | None = None,
    checkpoint: Callable[[], None] | None = None,
) -> Iterator[_Stop]:
    """Interrupt ``cursor`` once the time is up or ``checkpoint`` raises.

    The reason is kept in the yielded ``_Stop``. Like ``_run_bounded``, the
    watcher keeps interrupting until the block ends, because an interrupt that
    arrives before the statement has started is lost. Leaving the block stops
    the watcher, so nothing after it (a rollback) is ever interrupted.
    """
    stop = _Stop()
    if timeout_seconds is None and checkpoint is None:
        yield stop
        return
    deadline = None if timeout_seconds is None else time.monotonic() + timeout_seconds
    ended = threading.Event()

    def watch() -> None:
        while not ended.wait(_INTERRUPT_INTERVAL_SECONDS):
            if stop.reason is None:
                if deadline is not None and time.monotonic() >= deadline:
                    stop.reason = QueryInterrupted(timed_out=True)
                elif checkpoint is not None:
                    try:
                        checkpoint()
                    except BaseException as exc:  # handed to the caller
                        stop.reason = exc
            if stop.reason is not None:
                cursor.interrupt()

    watcher = threading.Thread(target=watch, name="store-stopper", daemon=True)
    watcher.start()
    try:
        yield stop
    finally:
        ended.set()
        watcher.join()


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
    def __init__(
        self,
        db_path: Path,
        *,
        memory_limit_mb: int,
        temp_dir: Path,
        max_temp_mb: int = 2048,
    ) -> None:
        temp_dir.mkdir(parents=True, exist_ok=True)
        self._db_path = db_path
        self._config: dict[str, str | bool | int | float | list[str]] = {
            "enable_external_access": False,
            "autoinstall_known_extensions": False,
            "autoload_known_extensions": False,
            "allow_community_extensions": False,
            "python_enable_replacements": False,
            "memory_limit": f"{memory_limit_mb}MB",
            "temp_directory": str(temp_dir),
            # A query that spills to disk cannot fill the volume.
            "max_temp_directory_size": f"{max_temp_mb}MiB",
        }
        self._write_lock = threading.RLock()
        self._closed = False
        self._conn = self._connect()

    def _connect(self) -> duckdb.DuckDBPyConnection:
        conn = duckdb.connect(str(self._db_path), config=self._config)
        try:
            conn.execute("SET lock_configuration = true")
            self._verify_settings(conn)
        except BaseException:
            conn.close()
            raise
        return conn

    @staticmethod
    def _verify_settings(conn: duckdb.DuckDBPyConnection) -> None:
        """Fail closed if the security configuration did not take effect."""
        names = ", ".join(f"'{name}'" for name in _REQUIRED_SETTINGS)
        rows = conn.execute(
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
        # Checked under the lock: while the file is frozen (closed for a copy) a
        # new cursor waits for it to reopen instead of failing.
        with self._write_lock:
            if self._closed:
                raise AnalyticsStoreError("store is closed")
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

    @contextmanager
    def frozen_file(self) -> Iterator[Path]:
        """Hold off every write, flush the write-ahead log and yield the database file.

        While the context is open the file is complete and does not change, so
        it can be copied as it is (the backup before a storage reset, ADR-032).
        The connection is closed meanwhile: on Windows the open database file
        cannot be read through another handle (ADR-036). New cursors wait for
        it to reopen.
        """
        with self._write_lock:
            with self._cursor() as cursor:
                cursor.execute("CHECKPOINT")
            self._closed = True
            self._conn.close()
            try:
                _wait_until_readable(self._db_path)
                yield self._db_path
            finally:
                self._conn = self._connect()
                self._closed = False

    def recreate(self) -> None:
        """Replace the database with a new, empty one (storage reset, ADR-032).

        Dropping tables does not shrink a DuckDB file, so the file itself is
        removed and created again with the same locked-down configuration.
        Cursors opened before this point stop working.
        """
        with self._write_lock:
            if self._closed:
                raise AnalyticsStoreError("store is closed")
            self._closed = True
            self._conn.close()
            self._db_path.unlink(missing_ok=True)
            self._db_path.with_name(f"{self._db_path.name}.wal").unlink(missing_ok=True)
            self._conn = self._connect()
            self._closed = False
        logger.info("analytics database recreated")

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
        self,
        table_name: str,
        frame: pl.DataFrame,
        column_types: Sequence[tuple[str, str]],
        *,
        timeout_seconds: float | None = None,
    ) -> int:
        """Create ``table_name`` from ``frame`` atomically and return its row count.

        ``column_types`` lists ``(column name, logical type)`` in frame order.
        Either the complete table exists afterwards or nothing does. With
        ``timeout_seconds`` the load is interrupted when it takes longer, rolled
        back, and ``QueryInterrupted`` raised; without it (publishing a
        pipeline result) the load always finishes.
        """
        require_table_name(table_name)
        if [name for name, _ in column_types] != frame.columns:
            raise AnalyticsStoreError("column list does not match the data")
        definitions = [f"{quote_identifier(ROW_INDEX_COLUMN)} BIGINT NOT NULL"]
        for name, logical_type in column_types:
            if name == ROW_INDEX_COLUMN:
                raise AnalyticsStoreError("unsupported column definition")
            column_type = duckdb_column_type(logical_type, frame.schema[name])
            definitions.append(f"{quote_identifier(name)} {column_type}")

        arrow_table = frame.with_row_index(ROW_INDEX_COLUMN).to_arrow()
        view_name = f"incoming_{table_name}"
        with self._write_lock, self._cursor() as cursor:
            cursor.execute("BEGIN TRANSACTION")
            try:
                cursor.execute(f"CREATE TABLE {table_name} ({', '.join(definitions)})")
                cursor.register(view_name, arrow_table)
                try:
                    # Only the load itself is stopped; the rollback below is not.
                    with _stopper(cursor, timeout_seconds=timeout_seconds) as stop:
                        try:
                            cursor.execute(f"INSERT INTO {table_name} SELECT * FROM {view_name}")  # noqa: S608
                        except duckdb.InterruptException as exc:
                            raise (stop.reason or QueryInterrupted(timed_out=False)) from exc
                finally:
                    # After an interrupted load the transaction only accepts a
                    # rollback; the registration ends with the cursor anyway.
                    with contextlib.suppress(duckdb.Error):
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

    def run_approved_select(
        self,
        sql: str,
        *,
        max_rows: int,
        timeout_seconds: float,
        on_start: Callable[[Callable[[], None]], None] | None = None,
    ) -> SelectResult:
        """Run one SELECT that ``app.services.sql_guard`` approved and generated.

        This is the only entry point that executes SQL text it did not build
        itself, so it does not rely on the caller alone:

        * the text must be exactly one SELECT statement for DuckDB's parser;
        * it runs in a read-only transaction that is always rolled back, so
          even a statement that slipped through could not change anything;
        * at most ``max_rows + 1`` rows are fetched;
        * after ``timeout_seconds`` the query is interrupted.

        ``on_start`` receives a function that stops the query, for
        cancellation from another thread. It may be called at any moment, also
        before the statement has started. Raises ``QueryInterrupted`` when the
        query was stopped and ``duckdb.Error`` when it failed.
        """
        if max_rows < 0 or timeout_seconds <= 0:
            raise AnalyticsStoreError("invalid query limits")
        try:
            statements = duckdb.extract_statements(sql)
        except duckdb.Error as exc:
            raise AnalyticsStoreError("not a single SELECT statement") from exc
        if (
            len(statements) != 1
            or statements[0].type != duckdb.StatementType.SELECT
            or statements[0].named_parameters
        ):
            raise AnalyticsStoreError("not a single SELECT statement")

        return self._run_bounded(
            sql, max_rows=max_rows, timeout_seconds=timeout_seconds, on_start=on_start
        )

    @contextmanager
    def stream_approved_select(
        self,
        sql: str,
        *,
        batch_rows: int,
        timeout_seconds: float,
        on_start: Callable[[Callable[[], None]], None] | None = None,
    ) -> Iterator[BatchStream]:
        """Stream the result of one approved SELECT as Arrow batches (SQL result files, T33).

        The same checks as ``run_approved_select``: exactly one SELECT for
        DuckDB's parser, a read-only transaction that is always rolled back,
        and a time limit counted from the start that also runs while the
        caller consumes batches. Row limits are the query's own (the gate adds
        one). ``on_start`` receives the function that stops the query.
        Raises ``QueryInterrupted`` when the query was stopped.
        """
        if batch_rows < 1 or timeout_seconds <= 0:
            raise AnalyticsStoreError("invalid read limits")
        try:
            statements = duckdb.extract_statements(sql)
        except duckdb.Error as exc:
            raise AnalyticsStoreError("not a single SELECT statement") from exc
        if (
            len(statements) != 1
            or statements[0].type != duckdb.StatementType.SELECT
            or statements[0].named_parameters
        ):
            raise AnalyticsStoreError("not a single SELECT statement")
        stop = threading.Event()
        ended = threading.Event()
        timed_out = threading.Event()
        with self._cursor() as cursor:

            def watchdog() -> None:
                if not stop.wait(timeout_seconds):
                    timed_out.set()
                while not ended.wait(_INTERRUPT_INTERVAL_SECONDS):
                    cursor.interrupt()

            watcher = threading.Thread(target=watchdog, name="stream-watchdog", daemon=True)
            cursor.execute("BEGIN TRANSACTION READ ONLY")

            def batches(reader: pa.RecordBatchReader) -> Iterator[pa.RecordBatch]:
                try:
                    yield from reader
                except (duckdb.InterruptException, OSError) as exc:
                    if timed_out.is_set() or stop.is_set():
                        raise QueryInterrupted(timed_out=timed_out.is_set()) from exc
                    raise

            try:
                if on_start is not None:
                    on_start(stop.set)
                watcher.start()
                try:
                    reader = cursor.sql(sql).to_arrow_reader(batch_rows)
                except duckdb.InterruptException as exc:
                    raise QueryInterrupted(timed_out=timed_out.is_set()) from exc
                yield BatchStream(schema=reader.schema, batches=batches(reader))
                if timed_out.is_set():
                    raise QueryInterrupted(timed_out=True)
                if stop.is_set():
                    raise QueryInterrupted(timed_out=False)
            finally:
                ended.set()
                stop.set()
                if watcher.is_alive():
                    watcher.join()
                with contextlib.suppress(duckdb.Error):
                    cursor.execute("ROLLBACK")

    def _run_bounded(
        self,
        sql: str,
        *,
        parameters: Sequence[Any] | None = None,
        max_rows: int,
        timeout_seconds: float,
        on_start: Callable[[Callable[[], None]], None] | None = None,
    ) -> SelectResult:
        """Run one statement read-only, with a row cap and a time limit.

        Used for approved user queries and for the statements this class
        builds for charts. Nothing it does is ever committed.
        """
        if max_rows < 0 or timeout_seconds <= 0:
            raise AnalyticsStoreError("invalid query limits")
        # Stopping is a state, not a single signal: an interrupt that reaches
        # DuckDB before the statement has started is simply lost. So once the
        # query is to stop (cancelled, or out of time) the watchdog keeps
        # interrupting until the query has ended.
        stop = threading.Event()
        ended = threading.Event()
        timed_out = threading.Event()
        with self._cursor() as cursor:

            def watchdog() -> None:
                if not stop.wait(timeout_seconds):
                    timed_out.set()
                while not ended.wait(_INTERRUPT_INTERVAL_SECONDS):
                    cursor.interrupt()

            watcher = threading.Thread(target=watchdog, name="query-watchdog", daemon=True)
            cursor.execute("BEGIN TRANSACTION READ ONLY")
            try:
                if on_start is not None:
                    on_start(stop.set)
                watcher.start()
                if parameters is None:
                    cursor.execute(sql)
                else:
                    cursor.execute(sql, list(parameters))
                columns = [(str(item[0]), str(item[1])) for item in cursor.description or []]
                rows = cursor.fetchmany(max_rows + 1)
            except duckdb.InterruptException as exc:
                raise QueryInterrupted(timed_out=timed_out.is_set()) from exc
            finally:
                # Release the watchdog first so it cannot interrupt the rollback.
                ended.set()
                stop.set()
                if watcher.is_alive():
                    watcher.join()
                # Nothing a query does is ever committed.
                with contextlib.suppress(duckdb.Error):
                    cursor.execute("ROLLBACK")
        return SelectResult(columns=columns, rows=rows)

    # --- chart data ---------------------------------------------------------
    #
    # Every statement below is assembled here from a ``ds_<uuidhex>`` table
    # name, column names that were checked against the table and quoted, and
    # fixed fragments chosen by key. Numbers travel as parameters.

    def _column(self, table_name: str, name: str) -> str:
        """``name`` quoted, after confirming it is a user column of the table."""
        if name not in self.column_names(table_name):
            raise AnalyticsStoreError("unknown column")
        return quote_identifier(name)

    def _conditions(
        self, table_name: str, where: Sequence[ColumnCondition]
    ) -> tuple[list[str], list[Any]]:
        """SQL predicates (to join with AND) and their parameters for shared filters (T43)."""
        predicates: list[str] = []
        parameters: list[Any] = []
        for condition in where:
            column = self._column(table_name, condition.column)
            subject = f"CAST({column} AS DATE)" if condition.as_date else column
            if condition.low is not None:
                predicates.append(f"{subject} >= ?")
                parameters.append(condition.low)
            if condition.high is not None:
                predicates.append(f"{subject} <= ?")
                parameters.append(condition.high)
            if condition.values:
                predicates.append(f"{subject} IN ({', '.join('?' for _ in condition.values)})")
                parameters.extend(condition.values)
        return predicates, parameters

    def count_matching(
        self, table_name: str, *, where: Sequence[ColumnCondition], timeout_seconds: float
    ) -> int:
        """Rows of the table that meet every condition."""
        require_table_name(table_name)
        predicates, parameters = self._conditions(table_name, where)
        clause = f"WHERE {' AND '.join(predicates)}" if predicates else ""
        result = self._run_bounded(
            f"SELECT count(*) FROM {table_name} {clause}",  # noqa: S608
            parameters=parameters,
            max_rows=1,
            timeout_seconds=timeout_seconds,
        )
        return int(result.rows[0][0])

    def distinct_values(
        self, table_name: str, *, column: str, limit: int, timeout_seconds: float
    ) -> tuple[list[Any], bool]:
        """The smallest ``limit`` distinct non-empty values, and whether there are more."""
        require_table_name(table_name)
        if limit < 1:
            raise AnalyticsStoreError("invalid limit")
        quoted = self._column(table_name, column)
        result = self._run_bounded(
            f"SELECT DISTINCT {quoted} AS v FROM {table_name} "  # noqa: S608
            f"WHERE {quoted} IS NOT NULL ORDER BY v LIMIT ?",
            parameters=[limit + 1],
            max_rows=limit + 1,
            timeout_seconds=timeout_seconds,
        )
        values = [row[0] for row in result.rows]
        return values[:limit], len(values) > limit

    def aggregate_groups(
        self,
        table_name: str,
        *,
        group_column: str,
        function: str,
        value_column: str | None,
        order: str,
        limit: int,
        timeout_seconds: float,
        time_bucket: str | None = None,
        skip_empty_groups: bool = False,
        where: Sequence[ColumnCondition] = (),
    ) -> GroupedResult:
        """One aggregated value per distinct value of ``group_column``.

        ``function`` is ``count`` (rows, or non-empty values of
        ``value_column``) or one of sum / mean / min / max over a numeric
        column. Sums are exact: 128-bit for integers, DECIMAL(38, s) for
        decimals (which raises ``duckdb.OutOfRangeException`` beyond 38
        digits); means are floating point. ``time_bucket`` groups a date
        column by year, month or day and labels each group with text
        (``2026-03``). ``order`` is one of
        ``value_desc``, ``value_asc``, ``x_asc``, ``x_desc``; ties are broken
        by the group key, so the result is deterministic. ``where`` keeps
        only the rows that meet every condition (shared dashboard filters).
        """
        require_table_name(table_name)
        if limit < 1 or order not in _GROUP_ORDERS:
            raise AnalyticsStoreError("invalid grouping")
        group = self._column(table_name, group_column)
        if time_bucket is None:
            key = group
        elif time_bucket in _TIME_BUCKETS:
            label_format = _TIME_BUCKETS[time_bucket]
            key = f"strftime(date_trunc('{time_bucket}', {group}), '{label_format}')"
        else:
            raise AnalyticsStoreError("invalid time bucket")
        if function == "count":
            value = (
                "count(*)"
                if value_column is None
                else f"count({self._column(table_name, value_column)})"
            )
        elif function in _AGGREGATES and value_column is not None:
            value = _AGGREGATES[function].format(column=self._column(table_name, value_column))
        else:
            raise AnalyticsStoreError("invalid aggregation")
        predicates, filter_parameters = self._conditions(table_name, where)
        kept = [*predicates, f"{group} IS NOT NULL"] if skip_empty_groups else predicates
        clause = f"WHERE {' AND '.join(kept)}" if kept else ""

        result = self._run_bounded(
            f"WITH grouped AS (SELECT {key} AS k, {value} AS v FROM {table_name} {clause} "  # noqa: S608
            f"GROUP BY 1) SELECT k, v, count(*) OVER () AS total FROM grouped "
            f"ORDER BY {_GROUP_ORDERS[order]} LIMIT ?",
            parameters=[*filter_parameters, limit],
            max_rows=limit,
            timeout_seconds=timeout_seconds,
        )
        skipped = 0
        if skip_empty_groups:
            empty = " AND ".join([*predicates, f"{group} IS NULL"])
            counted = self._run_bounded(
                f"SELECT count(*) FROM {table_name} WHERE {empty}",  # noqa: S608
                parameters=filter_parameters,
                max_rows=1,
                timeout_seconds=timeout_seconds,
            )
            skipped = int(counted.rows[0][0])
        return GroupedResult(
            rows=[(key_value, number) for key_value, number, _total in result.rows[:limit]],
            total_groups=int(result.rows[0][2]) if result.rows else 0,
            skipped_rows=skipped,
        )

    def sample_points(
        self,
        table_name: str,
        *,
        x_column: str,
        y_column: str,
        max_points: int,
        timeout_seconds: float,
        where: Sequence[ColumnCondition] = (),
    ) -> PointSample:
        """At most ``max_points`` ``(x, y)`` pairs of two numeric columns.

        Rows where either value is empty or not finite are left out. When more
        rows remain than fit, every n-th one is taken in row order, so the
        sample spans the whole table and is the same every time.
        """
        require_table_name(table_name)
        if max_points < 1:
            raise AnalyticsStoreError("invalid sample size")
        raw_x = self._column(table_name, x_column)
        raw_y = self._column(table_name, y_column)
        x = f"CAST({raw_x} AS DOUBLE)"
        y = f"CAST({raw_y} AS DOUBLE)"
        predicates, filter_parameters = self._conditions(table_name, where)
        kept = " AND ".join([f"isfinite({x})", f"isfinite({y})", *predicates])
        result = self._run_bounded(
            f"WITH valid AS (SELECT {x} AS x, {y} AS y, {raw_x} AS rx, {raw_y} AS ry, "  # noqa: S608
            f"row_number() OVER (ORDER BY {quote_identifier(ROW_INDEX_COLUMN)}) - 1 AS n "
            f"FROM {table_name} WHERE {kept}), "
            "counted AS (SELECT count(*) AS total FROM valid) "
            "SELECT x, y, total, rx, ry FROM valid, counted "
            "WHERE n % greatest(CAST(ceil(total / CAST(? AS DOUBLE)) AS BIGINT), 1) = 0 "
            "ORDER BY n LIMIT ?",
            parameters=[*filter_parameters, max_points, max_points],
            max_rows=max_points,
            timeout_seconds=timeout_seconds,
        )
        rows = result.rows[:max_points]
        return PointSample(
            points=[(float(px), float(py)) for px, py, _total, _rx, _ry in rows],
            valid_rows=int(rows[0][2]) if rows else 0,
            exact=[(rx, ry) for _px, _py, _total, rx, ry in rows],
        )

    def histogram(
        self,
        table_name: str,
        *,
        column: str,
        bins: int,
        timeout_seconds: float,
        where: Sequence[ColumnCondition] = (),
    ) -> HistogramResult:
        """Row counts in ``bins`` equal-width ranges between the smallest and largest value.

        Empty and non-finite values are left out. A column with a single
        distinct value gives one bin. Bins without rows are returned with a
        count of zero.
        """
        require_table_name(table_name)
        if bins < 1:
            raise AnalyticsStoreError("invalid bin count")
        raw = self._column(table_name, column)
        value = f"CAST({raw} AS DOUBLE)"
        predicates, filter_parameters = self._conditions(table_name, where)
        kept = " AND ".join([f"isfinite({value})", *predicates])
        valid = f"(SELECT {value} AS v, {raw} AS r FROM {table_name} WHERE {kept})"  # noqa: S608
        extent = self._run_bounded(
            f"SELECT min(v), max(v), count(*), min(r), max(r) FROM {valid}",  # noqa: S608
            parameters=filter_parameters,
            max_rows=1,
            timeout_seconds=timeout_seconds,
        )
        low, high, valid_rows, exact_low, exact_high = extent.rows[0]
        if not valid_rows:
            return HistogramResult(bins=[], valid_rows=0)
        exact_range = (exact_low, exact_high)
        low, high = float(low), float(high)
        if low == high:
            return HistogramResult(
                bins=[(low, high, int(valid_rows))],
                valid_rows=int(valid_rows),
                exact_range=exact_range,
            )

        width = (high - low) / bins
        counted = self._run_bounded(
            # The largest value belongs to the last bin, not to one past it.
            f"SELECT least(CAST(floor((v - ?) / ?) AS BIGINT), ?) AS b, count(*) "  # noqa: S608
            f"FROM {valid} GROUP BY 1",
            parameters=[low, width, bins - 1, *filter_parameters],
            max_rows=bins,
            timeout_seconds=timeout_seconds,
        )
        counts = {int(index): int(count) for index, count in counted.rows}
        return HistogramResult(
            bins=[
                (
                    low + index * width,
                    high if index == bins - 1 else low + (index + 1) * width,
                    counts.get(index, 0),
                )
                for index in range(bins)
            ],
            valid_rows=int(valid_rows),
            exact_range=exact_range,
        )

    # --- quality profiling --------------------------------------------------
    #
    # Built like the chart statements: a checked table name, checked and
    # quoted column names, fixed fragments chosen by key, numbers as
    # parameters. Every statement is bounded by ``_run_bounded``. The caller
    # splits wide tables into batches of columns (ADR-013).

    def _checked_columns(self, table_name: str, names: Sequence[str]) -> list[str]:
        """``names`` quoted, after confirming each is a user column of the table."""
        available = set(self.column_names(table_name))
        if not names or any(name not in available for name in names):
            raise AnalyticsStoreError("unknown column")
        return [quote_identifier(name) for name in names]

    def column_counts(
        self,
        table_name: str,
        columns: Sequence[tuple[str, str]],
        *,
        timeout_seconds: float,
    ) -> dict[str, ColumnCounts]:
        """Non-empty values, blank texts, sameness and exact range of each column.

        ``columns`` lists ``(name, logical type)``. ``blank`` counts text that
        is empty or only whitespace (text columns). ``minimum``/``maximum``
        are the exact smallest and largest value of integer, date, datetime
        and time columns, and None for other types.
        """
        require_table_name(table_name)
        quoted = self._checked_columns(table_name, [name for name, _ in columns])
        expressions: list[str] = []
        for (_name, logical_type), column in zip(columns, quoted, strict=True):
            if logical_type not in DUCKDB_TYPES:
                raise AnalyticsStoreError("unsupported column type")
            expressions.append(f"count({column})")
            expressions.append(f"coalesce(min({column}) = max({column}), false)")
            expressions.append(
                f"count(*) FILTER (WHERE regexp_matches({column}, {_BLANK_TEXT}))"
                if logical_type == "string"
                else "0"
            )
            if logical_type in _EXACT_RANGE_TYPES:
                expressions.append(f"min({column})")
                expressions.append(f"max({column})")
            else:
                expressions.extend(("NULL", "NULL"))
        result = self._run_bounded(
            f"SELECT {', '.join(expressions)} FROM {table_name}",  # noqa: S608
            max_rows=1,
            timeout_seconds=timeout_seconds,
        )
        row = result.rows[0]
        counts: dict[str, ColumnCounts] = {}
        for index, (name, _type) in enumerate(columns):
            non_null, constant, blank, low, high = row[index * 5 : index * 5 + 5]
            counts[name] = ColumnCounts(
                non_null=int(non_null),
                constant=bool(constant),
                blank=int(blank),
                minimum=low,
                maximum=high,
            )
        return counts

    def numeric_summaries(
        self, table_name: str, columns: Sequence[str], *, timeout_seconds: float
    ) -> dict[str, NumericMeasure]:
        """Statistics of the finite values of numeric columns, as floating point.

        NaN and infinite values are counted and left out of every statistic.
        Quartiles use linear interpolation (``quantile_cont``, Hyndman & Fan
        type 7); the standard deviation is the population one. Quartiles
        keep every value in memory, so the caller sizes the batch.
        """
        require_table_name(table_name)
        quoted = self._checked_columns(table_name, columns)
        expressions: list[str] = []
        for column in quoted:
            value = f"CAST({column} AS DOUBLE)"
            finite = f"FILTER (WHERE isfinite({value}))"
            expressions.extend(
                (
                    f"count(*) {finite}",
                    f"count(*) FILTER (WHERE isnan({value}))",
                    f"count(*) FILTER (WHERE isinf({value}))",
                    f"min({value}) {finite}",
                    f"max({value}) {finite}",
                    f"avg({value}) {finite}",
                    f"stddev_pop({value}) {finite}",
                    f"quantile_cont({value}, [0.25, 0.5, 0.75]) {finite}",
                )
            )
        result = self._run_bounded(
            f"SELECT {', '.join(expressions)} FROM {table_name}",  # noqa: S608
            max_rows=1,
            timeout_seconds=timeout_seconds,
        )
        row = result.rows[0]
        summaries: dict[str, NumericMeasure] = {}
        for index, name in enumerate(columns):
            finite_count, nan, infinite, low, high, mean, std, quartiles = row[
                index * 8 : index * 8 + 8
            ]
            q1, median, q3 = (
                (float(quartiles[0]), float(quartiles[1]), float(quartiles[2]))
                if quartiles
                else (None, None, None)
            )
            summaries[name] = NumericMeasure(
                finite=int(finite_count),
                nan=int(nan),
                infinite=int(infinite),
                minimum=_float_or_none(low),
                maximum=_float_or_none(high),
                mean=_float_or_none(mean),
                std=_float_or_none(std),
                q1=q1,
                median=median,
                q3=q3,
            )
        return summaries

    def count_outside(
        self,
        table_name: str,
        bounds: Sequence[tuple[str, float, float]],
        *,
        timeout_seconds: float,
    ) -> dict[str, tuple[int, int]]:
        """Finite values strictly below ``low`` and strictly above ``high`` per column.

        ``bounds`` lists ``(column, low, high)``. Returns ``{column: (below, above)}``.
        """
        require_table_name(table_name)
        quoted = self._checked_columns(table_name, [name for name, _, _ in bounds])
        expressions: list[str] = []
        parameters: list[float] = []
        for (_name, low, high), column in zip(bounds, quoted, strict=True):
            value = f"CAST({column} AS DOUBLE)"
            expressions.append(f"count(*) FILTER (WHERE isfinite({value}) AND {value} < ?)")
            expressions.append(f"count(*) FILTER (WHERE isfinite({value}) AND {value} > ?)")
            parameters.extend((float(low), float(high)))
        result = self._run_bounded(
            f"SELECT {', '.join(expressions)} FROM {table_name}",  # noqa: S608
            parameters=parameters,
            max_rows=1,
            timeout_seconds=timeout_seconds,
        )
        row = result.rows[0]
        return {
            name: (int(row[index * 2]), int(row[index * 2 + 1]))
            for index, (name, _low, _high) in enumerate(bounds)
        }

    @staticmethod
    def _text_class(column: str) -> str:
        """The number of the first class in ``TEXT_CLASS_PATTERNS`` a value matches, or NULL."""
        branches = " ".join(
            f"WHEN regexp_matches({column}, {_sql_text(pattern)}) THEN {number}"
            for number, pattern in enumerate(TEXT_CLASS_PATTERNS.values(), start=1)
        )
        return f"CASE {branches} END"

    def text_class_counts(
        self, table_name: str, columns: Sequence[str], *, timeout_seconds: float
    ) -> dict[str, dict[str, int]]:
        """How many values of each text column fall in each ``TEXT_CLASS_PATTERNS`` class.

        Each value is classified once, by the first pattern it matches; empty
        values and values matching none are not counted.
        """
        require_table_name(table_name)
        quoted = self._checked_columns(table_name, columns)
        classified = ", ".join(
            f"{self._text_class(column)} AS k{index}" for index, column in enumerate(quoted)
        )
        expressions = [
            f"count(*) FILTER (WHERE k{index} = {number})"
            for index in range(len(quoted))
            for number in range(1, len(TEXT_CLASS_PATTERNS) + 1)
        ]
        result = self._run_bounded(
            f"SELECT {', '.join(expressions)} FROM (SELECT {classified} FROM {table_name})",  # noqa: S608
            max_rows=1,
            timeout_seconds=timeout_seconds,
        )
        row = result.rows[0]
        width = len(TEXT_CLASS_PATTERNS)
        return {
            name: {
                class_name: int(row[index * width + offset])
                for offset, class_name in enumerate(TEXT_CLASS_PATTERNS)
            }
            for index, name in enumerate(columns)
        }

    def text_values_outside(
        self,
        table_name: str,
        column: str,
        classes: Sequence[str],
        *,
        limit: int,
        timeout_seconds: float,
    ) -> list[tuple[str, int]]:
        """The most frequent non-empty values of a text column outside ``classes``.

        Ordered by count (descending), then by value, so the list is stable.
        """
        require_table_name(table_name)
        if limit < 1 or not classes or any(name not in TEXT_CLASS_PATTERNS for name in classes):
            raise AnalyticsStoreError("invalid text classes")
        (quoted,) = self._checked_columns(table_name, [column])
        numbers = ", ".join(
            str(number)
            for number, name in enumerate(TEXT_CLASS_PATTERNS, start=1)
            if name in classes
        )
        result = self._run_bounded(
            f"SELECT v, count(*) AS n FROM (SELECT {quoted} AS v, "  # noqa: S608
            f"{self._text_class(quoted)} AS k FROM {table_name} WHERE {quoted} IS NOT NULL) "
            f"WHERE k IS NULL OR k NOT IN ({numbers}) GROUP BY v ORDER BY n DESC, v LIMIT ?",
            parameters=[limit],
            max_rows=limit,
            timeout_seconds=timeout_seconds,
        )
        return [(str(value), int(count)) for value, count in result.rows[:limit]]

    def duplicate_rows(
        self, table_name: str, *, max_examples: int, timeout_seconds: float
    ) -> DuplicateRows:
        """Rows equal to an earlier row in every user column.

        Rows are compared like ``GROUP BY``: empty values equal each other, and
        so do NaN values (as Polars ``unique`` does, so the count is what
        dropping duplicates removes). Examples are the earliest groups.
        """
        require_table_name(table_name)
        if max_examples < 1:
            raise AnalyticsStoreError("invalid example count")
        quoted = self._checked_columns(table_name, self.column_names(table_name))
        result = self._run_bounded(
            f"WITH g AS (SELECT min({quote_identifier(ROW_INDEX_COLUMN)}) AS first_row, "  # noqa: S608
            f"count(*) AS c FROM {table_name} GROUP BY {', '.join(quoted)} HAVING count(*) > 1) "
            "SELECT first_row, c, count(*) OVER () AS groups, sum(c - 1) OVER () AS extra "
            "FROM g ORDER BY first_row LIMIT ?",
            parameters=[max_examples],
            max_rows=max_examples,
            timeout_seconds=timeout_seconds,
        )
        rows = result.rows[:max_examples]
        if not rows:
            return DuplicateRows(duplicate_rows=0, duplicate_groups=0, examples=[])
        return DuplicateRows(
            duplicate_rows=int(rows[0][3]),
            duplicate_groups=int(rows[0][2]),
            examples=[(int(first), int(count)) for first, count, _groups, _extra in rows],
        )

    # --- rows a quality finding is about (T31) ---------------------------------

    def finding_rows(
        self,
        table_name: str,
        row_filter: RowFilter,
        columns: Sequence[str],
        *,
        limit: int,
        timeout_seconds: float,
    ) -> MatchingRows:
        """The rows ``row_filter`` picks, in original order, and how many there are.

        The filter is one of a closed set, built here with the same expressions
        the quality report counts with, so the rows shown are exactly the rows
        counted. ``columns`` are the columns returned for each row.
        """
        require_table_name(table_name)
        if limit < 1:
            raise AnalyticsStoreError("invalid row limit")
        select_list = self._select_list(table_name, columns)
        index = quote_identifier(ROW_INDEX_COLUMN)
        parameters: list[Any] = []
        kind = row_filter.kind
        if kind == "duplicate":
            every = ", ".join(self._checked_columns(table_name, self.column_names(table_name)))
            source = (
                f"(SELECT {index}, {select_list} FROM {table_name} "  # noqa: S608
                f"QUALIFY row_number() OVER (PARTITION BY {every} ORDER BY {index}) > 1)"
            )
        else:
            if row_filter.column is None:
                raise AnalyticsStoreError("missing column")
            (column,) = self._checked_columns(table_name, [row_filter.column])
            value = f"CAST({column} AS DOUBLE)"
            if kind == "null":
                where = f"{column} IS NULL"
            elif kind == "blank":
                where = f"regexp_matches({column}, {_BLANK_TEXT})"
            elif kind == "non_finite":
                where = f"{column} IS NOT NULL AND NOT isfinite({value})"
            elif kind == "outside":
                if row_filter.low is None or row_filter.high is None:
                    raise AnalyticsStoreError("missing bounds")
                where = f"isfinite({value}) AND ({value} < ? OR {value} > ?)"
                parameters.extend((float(row_filter.low), float(row_filter.high)))
            elif kind == "text_outside":
                if not row_filter.classes or any(
                    name not in TEXT_CLASS_PATTERNS for name in row_filter.classes
                ):
                    raise AnalyticsStoreError("invalid text classes")
                numbers = ", ".join(
                    str(number)
                    for number, name in enumerate(TEXT_CLASS_PATTERNS, start=1)
                    if name in row_filter.classes
                )
                klass = self._text_class(column)
                where = f"{column} IS NOT NULL AND ({klass} IS NULL OR {klass} NOT IN ({numbers}))"
            else:
                raise AnalyticsStoreError("unknown row filter")
            source = f"(SELECT {index}, {select_list} FROM {table_name} WHERE {where})"  # noqa: S608
        parameters.append(limit)
        result = self._run_bounded(
            f"SELECT count(*) OVER (), * FROM {source} ORDER BY {index} LIMIT ?",  # noqa: S608
            parameters=parameters,
            max_rows=limit,
            timeout_seconds=timeout_seconds,
        )
        rows = result.rows[:limit]
        return MatchingRows(
            total=int(rows[0][0]) if rows else 0,
            rows=[(int(row[1]), tuple(row[2:])) for row in rows],
        )

    # --- version comparison ---------------------------------------------------

    def rows_only_in_each(
        self,
        base_table: str,
        target_table: str,
        columns: Sequence[str],
        *,
        timeout_seconds: float,
    ) -> tuple[int, int]:
        """Rows of each table that the other lacks, compared on ``columns`` as multisets.

        ``EXCEPT ALL`` keeps repeats: a row that occurs three times in one
        table and once in the other counts twice. Empty values equal each
        other. Both tables must have every column.
        """
        require_table_name(base_table)
        require_table_name(target_table)
        quoted = self._checked_columns(base_table, columns)
        self._checked_columns(target_table, columns)
        select_list = ", ".join(quoted)
        result = self._run_bounded(
            f"SELECT (SELECT count(*) FROM (SELECT {select_list} FROM {base_table} "  # noqa: S608
            f"EXCEPT ALL SELECT {select_list} FROM {target_table})), "
            f"(SELECT count(*) FROM (SELECT {select_list} FROM {target_table} "
            f"EXCEPT ALL SELECT {select_list} FROM {base_table}))",
            max_rows=1,
            timeout_seconds=timeout_seconds,
        )
        only_base, only_target = result.rows[0]
        return int(only_base), int(only_target)

    @contextmanager
    def read_batches(
        self,
        table_name: str,
        columns: Sequence[str],
        *,
        batch_rows: int,
        timeout_seconds: float,
    ) -> Iterator[BatchStream]:
        """Read a whole table as Arrow batches of at most ``batch_rows`` rows, in row order.

        For exports: the table is never held in memory at once. The read runs
        in a read-only transaction that is always rolled back, and it is
        interrupted after ``timeout_seconds`` counted from the start, also
        while the caller is still consuming batches (``QueryInterrupted``).
        """
        require_table_name(table_name)
        if batch_rows < 1 or timeout_seconds <= 0:
            raise AnalyticsStoreError("invalid read limits")
        select_list = self._select_list(table_name, columns)
        stop = threading.Event()
        ended = threading.Event()
        timed_out = threading.Event()
        with self._cursor() as cursor:

            def watchdog() -> None:
                if not stop.wait(timeout_seconds):
                    timed_out.set()
                while not ended.wait(_INTERRUPT_INTERVAL_SECONDS):
                    cursor.interrupt()

            watcher = threading.Thread(target=watchdog, name="read-watchdog", daemon=True)
            cursor.execute("BEGIN TRANSACTION READ ONLY")
            watcher.start()

            def batches(reader: pa.RecordBatchReader) -> Iterator[pa.RecordBatch]:
                try:
                    yield from reader
                except (duckdb.InterruptException, OSError) as exc:
                    if timed_out.is_set() or stop.is_set():
                        raise QueryInterrupted(timed_out=timed_out.is_set()) from exc
                    raise

            try:
                try:
                    reader = cursor.sql(
                        f"SELECT {select_list} FROM {table_name} "  # noqa: S608
                        f"ORDER BY {quote_identifier(ROW_INDEX_COLUMN)}"
                    ).to_arrow_reader(batch_rows)
                except duckdb.InterruptException as exc:
                    raise QueryInterrupted(timed_out=timed_out.is_set()) from exc
                yield BatchStream(schema=reader.schema, batches=batches(reader))
                if timed_out.is_set():
                    raise QueryInterrupted(timed_out=True)
            finally:
                ended.set()
                stop.set()
                if watcher.is_alive():
                    watcher.join()
                with contextlib.suppress(duckdb.Error):
                    cursor.execute("ROLLBACK")

    def read_frame(
        self,
        table_name: str,
        columns: Sequence[str] | None = None,
        *,
        checkpoint: Callable[[], None] | None = None,
    ) -> pl.DataFrame:
        """The whole table (without the row index) as a Polars frame, in original order.

        ``checkpoint`` is called while the table is read; when it raises (the
        run was cancelled or ran out of time) the read is interrupted and that
        exception passes through.
        """
        require_table_name(table_name)
        select_list = self._select_list(table_name, columns)
        with self._cursor() as cursor, _stopper(cursor, checkpoint=checkpoint) as stop:
            try:
                arrow_table = cursor.sql(
                    f"SELECT {select_list} FROM {table_name} "  # noqa: S608
                    f"ORDER BY {quote_identifier(ROW_INDEX_COLUMN)}"
                ).to_arrow_table()
            except (duckdb.InterruptException, OSError) as exc:
                if stop.reason is not None:
                    raise stop.reason from exc
                raise
        frame = pl.from_arrow(arrow_table)
        if not isinstance(frame, pl.DataFrame):  # pragma: no cover - a table always yields a frame
            raise AnalyticsStoreError("unexpected result")
        return frame
