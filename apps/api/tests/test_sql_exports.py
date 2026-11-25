"""SQL result files (T33, ADR-024): the gate, limits, CSV policy, download and cleanup."""

from __future__ import annotations

import io
import os
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import polars as pl
import pyarrow as pa
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select

from app.core.config import Settings
from app.db.analytics_store import (
    AnalyticsStore,
    AnalyticsStoreError,
    BatchStream,
    QueryInterrupted,
)
from app.db.models import AuditEvent
from app.services import sql_exports
from app.services.query_executor import QueryRegistry
from tests.test_exports import EXPECTED_CSV, import_jsonl
from tests.test_pipelines import boot

EXPORT_URL = "/api/v1/sql/exports"
ORDERS = "SELECT * FROM orders ORDER BY id"


def new_query_id() -> str:
    return str(uuid.uuid4())


def export(client: TestClient, sql: str = ORDERS, file_format: str = "csv") -> Response:
    return client.post(
        EXPORT_URL, json={"sql": sql, "query_id": new_query_id(), "format": file_format}
    )


def result_files(settings: Settings) -> list[Path]:
    folder = settings.storage.sql_results
    return sorted(folder.iterdir()) if folder.is_dir() else []


def nothing_left(settings: Settings) -> None:
    """A stopped export leaves no result file and no partial file."""
    assert result_files(settings) == []
    staging = settings.storage.exports_staging
    assert not staging.exists() or not any(staging.iterdir())


@pytest.fixture
def orders(client: TestClient) -> None:
    import_jsonl(client)


# --- writing --------------------------------------------------------------------


@pytest.mark.usefixtures("orders")
def test_a_csv_result_file_follows_the_export_policy(
    client: TestClient, settings: Settings
) -> None:
    response = export(client)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["format"] == "csv"
    assert body["file_name"] == "SQL_결과.csv"
    assert (body["row_count"], body["column_count"]) == (4, 8)
    assert body["guarded_cells"] == 4
    assert body["size_bytes"] == len(EXPECTED_CSV)
    # The location is never exposed.
    assert "sql-results" not in response.text
    assert str(settings.storage_dir) not in response.text

    download = client.get(f"{EXPORT_URL}/{body['id']}")
    assert download.status_code == 200, download.text
    # Byte for byte what a dataset export of the same rows writes (ADR-014).
    assert download.content == EXPECTED_CSV
    disposition = download.headers["content-disposition"]
    assert disposition.startswith("attachment;")
    assert "filename*=utf-8''SQL_%EA%B2%B0%EA%B3%BC.csv" in disposition
    assert download.headers["x-content-type-options"] == "nosniff"
    assert download.headers["cache-control"] == "no-store"
    assert download.headers["content-type"].startswith("text/csv")


@pytest.mark.usefixtures("orders")
def test_a_parquet_result_file_keeps_the_values(client: TestClient) -> None:
    sql = (
        "SELECT id, amount, price, paid, note, day, at, "
        "CAST(amount AS DECIMAL(18, 2)) AS exact FROM orders ORDER BY id"
    )
    body = export(client, sql, "parquet").json()
    assert body["format"] == "parquet"
    assert body["guarded_cells"] == 0

    content = client.get(f"{EXPORT_URL}/{body['id']}").content
    assert content[:4] == b"PAR1"
    frame = pl.read_parquet(io.BytesIO(content))
    assert frame["note"].to_list() == ["=1+1", 'a,"b"', "@home\r", "\tTab"]
    assert frame["amount"].to_list() == [1200, -800, None, 7]
    assert frame.schema["exact"] == pl.Decimal(18, 2)
    assert str(frame["exact"][0]) == "1200.00"
    assert frame["day"].dtype == pl.Date


@pytest.mark.usefixtures("orders")
def test_the_whole_result_is_written_beyond_the_screen_limit(
    client: TestClient, app: FastAPI
) -> None:
    app.state.settings.sql_max_rows = 2
    app.state.settings.sql_default_rows = 2
    sql = "SELECT o.id, p.id AS other FROM orders AS o JOIN orders AS p ON o.id <> 0 ORDER BY 1, 2"

    body = export(client, sql).json()

    assert body["row_count"] == 16
    lines = client.get(f"{EXPORT_URL}/{body['id']}").content.decode("utf-8-sig").splitlines()
    assert lines[0] == "id,other"
    assert len(lines) == 17


@pytest.mark.usefixtures("orders")
def test_repeated_column_names_are_made_distinct(client: TestClient) -> None:
    body = export(client, "SELECT id, id, id AS id_2 FROM orders ORDER BY 1").json()

    header = client.get(f"{EXPORT_URL}/{body['id']}").content.decode("utf-8-sig").splitlines()[0]
    assert header == "id,id_2,id_2_2"


@pytest.mark.usefixtures("orders")
def test_an_empty_result_is_a_header_only(client: TestClient) -> None:
    body = export(client, "SELECT id, note FROM orders WHERE id > 100").json()

    assert body["row_count"] == 0
    assert client.get(f"{EXPORT_URL}/{body['id']}").content == "﻿id,note\n".encode()


def test_unknown_result_types_are_written_as_text() -> None:
    batch = pa.RecordBatch.from_pydict(
        {"tags": pa.array([[1, 2], None]), "n": pa.array([1, 2]), "x": pa.array([None, None])}
    )
    normalizer = sql_exports._Normalizer(batch.schema, max_rows=10)

    out = normalizer.batch(batch)

    assert out.schema.field("tags").type == pa.string()
    assert out.column(0).to_pylist() == ["[1, 2]", None]
    assert out.schema.field("n").type == pa.int64()
    assert out.schema.field("x").type == pa.null()


def test_the_row_limit_counts_across_batches() -> None:
    schema = pa.schema([pa.field("n", pa.int64())])
    normalizer = sql_exports._Normalizer(schema, max_rows=3)
    normalizer.batch(pa.RecordBatch.from_pydict({"n": [1, 2]}, schema=schema))

    with pytest.raises(sql_exports._TooManyRows):
        normalizer.batch(pa.RecordBatch.from_pydict({"n": [3, 4]}, schema=schema))


# --- the gate and the limits --------------------------------------------------


@pytest.mark.usefixtures("orders")
@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE orders SET amount = 0",
        "SELECT * FROM read_csv_auto('/etc/passwd')",
        "SELECT 1; SELECT 2",
        "COPY orders TO '/tmp/x.csv'",
    ],
)
def test_refused_queries_write_nothing(client: TestClient, settings: Settings, sql: str) -> None:
    response = export(client, sql)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "QUERY_DENIED"
    nothing_left(settings)


@pytest.mark.usefixtures("orders")
def test_a_result_over_the_export_row_limit_is_not_written(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    app.state.settings.sql_export_max_rows = 3

    response = export(client)

    assert response.status_code == 413, response.text
    error = response.json()["error"]
    assert error["code"] == "RESOURCE_LIMIT"
    assert "3행을 넘어" in error["message"]
    nothing_left(settings)


@pytest.mark.usefixtures("orders")
def test_a_result_at_the_export_row_limit_is_written(client: TestClient, app: FastAPI) -> None:
    app.state.settings.sql_export_max_rows = 4

    assert export(client).json()["row_count"] == 4


@pytest.mark.usefixtures("orders")
def test_a_file_over_the_size_limit_is_removed(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    app.state.settings.max_export_bytes = 10

    response = export(client)

    assert response.status_code == 413, response.text
    nothing_left(settings)


@pytest.mark.usefixtures("orders")
def test_no_export_without_the_disk_reserve(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    app.state.settings.min_free_disk_bytes = 1 << 62

    response = export(client)

    assert response.status_code == 507, response.text
    nothing_left(settings)


@pytest.mark.usefixtures("orders")
def test_a_failing_query_reports_the_engine_message_without_internal_names(
    client: TestClient, settings: Settings
) -> None:
    response = export(client, "SELECT CAST(note AS INTEGER) AS n FROM orders")

    assert response.status_code == 400, response.text
    error = response.json()["error"]
    assert error["code"] == "QUERY_FAILED"
    assert "ds_" not in response.text
    nothing_left(settings)


@contextmanager
def _interrupted(timed_out: bool) -> Iterator[BatchStream]:
    def batches() -> Iterator[pa.RecordBatch]:
        raise QueryInterrupted(timed_out=timed_out)
        yield  # pragma: no cover

    yield BatchStream(schema=pa.schema([pa.field("id", pa.int64())]), batches=batches())


@pytest.mark.usefixtures("orders")
@pytest.mark.parametrize(
    ("timed_out", "status", "code"), [(True, 408, "RESOURCE_LIMIT"), (False, 409, "CANCELLED")]
)
def test_an_interrupted_export_removes_its_file(
    client: TestClient,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
    timed_out: bool,
    status: int,
    code: str,
) -> None:
    limits: list[float] = []

    def stopped(self: AnalyticsStore, sql: str, **kwargs: Any) -> Any:
        limits.append(kwargs["timeout_seconds"])
        return _interrupted(timed_out)

    monkeypatch.setattr(AnalyticsStore, "stream_approved_select", stopped)

    response = export(client)

    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    # The export time limit applies, not the shorter query limit.
    assert limits == [settings.export_timeout_seconds]
    nothing_left(settings)


@pytest.mark.usefixtures("orders")
def test_exports_share_the_query_slots(client: TestClient, app: FastAPI) -> None:
    registry: QueryRegistry = app.state.query_registry
    with registry.slot(new_query_id()), registry.slot(new_query_id()):
        refused = export(client)

    assert refused.status_code == 429, refused.text
    assert export(client).status_code == 200


@pytest.mark.usefixtures("orders")
def test_the_query_text_is_never_logged_or_recorded(
    client: TestClient, app: FastAPI, capsys: pytest.CaptureFixture[str]
) -> None:
    marker = "zz_marker_4f1c"
    capsys.readouterr()

    body = export(client, f"SELECT id, '{marker}' AS label FROM orders").json()

    assert marker not in capsys.readouterr().out
    with app.state.session_factory() as session:
        events = session.scalars(
            select(AuditEvent).where(AuditEvent.event_type == "sql.exported")
        ).all()
    assert [event.target_id for event in events] == [body["id"]]
    assert events[0].metadata_json["rows"] == 4
    assert marker not in str(events[0].metadata_json)


def test_exports_need_same_origin(bare_client: TestClient) -> None:
    response = bare_client.post(
        EXPORT_URL, json={"sql": "SELECT 1", "query_id": new_query_id(), "format": "csv"}
    )

    assert response.status_code == 403, response.text


@pytest.mark.parametrize(
    "body",
    [
        {"sql": "SELECT 1", "query_id": "not-a-uuid", "format": "csv"},
        {"sql": "SELECT 1", "query_id": str(uuid.uuid4()), "format": "xlsx"},
        {"sql": "x" * 20_001, "query_id": str(uuid.uuid4()), "format": "csv"},
        {"sql": "SELECT 1", "query_id": str(uuid.uuid4()), "format": "csv", "path": "x.csv"},
    ],
)
def test_malformed_requests_are_rejected(client: TestClient, body: dict[str, Any]) -> None:
    assert client.post(EXPORT_URL, json=body).status_code == 422


# --- download and cleanup -----------------------------------------------------


def test_unknown_and_malformed_ids(client: TestClient) -> None:
    assert client.get(f"{EXPORT_URL}/{uuid.uuid4()}").status_code == 404
    assert client.get(f"{EXPORT_URL}/..%2F..%2Fmetadata.sqlite").status_code in {404, 422}
    assert client.get(f"{EXPORT_URL}/not-a-uuid").status_code == 422


def _age(path: Path, seconds: float) -> None:
    old = time.time() - seconds
    os.utime(path, (old, old))


@pytest.mark.usefixtures("orders")
def test_a_file_is_gone_after_an_hour(client: TestClient, settings: Settings) -> None:
    body = export(client).json()
    (path,) = result_files(settings)
    _age(path, sql_exports.KEEP_SECONDS + 5)

    response = client.get(f"{EXPORT_URL}/{body['id']}")

    assert response.status_code == 404, response.text
    assert "다시 내보내" in response.json()["error"]["message"]
    assert result_files(settings) == []


@pytest.mark.usefixtures("orders")
def test_old_files_are_removed_when_a_new_one_is_made(
    client: TestClient, settings: Settings
) -> None:
    first = export(client).json()
    (old,) = result_files(settings)
    _age(old, sql_exports.KEEP_SECONDS + 5)

    second = export(client, file_format="parquet").json()

    assert [path.name for path in result_files(settings)] == [f"{second['id']}.parquet"]
    assert client.get(f"{EXPORT_URL}/{first['id']}").status_code == 404


def test_result_files_do_not_survive_a_restart(settings: Settings) -> None:
    with boot(settings) as client:
        import_jsonl(client)
        export(client)
    assert len(result_files(settings)) == 1

    with boot(settings):
        assert result_files(settings) == []


# --- the store's streaming read -----------------------------------------------


@pytest.fixture
def store(tmp_path: Path) -> Iterator[AnalyticsStore]:
    analytics = AnalyticsStore(
        tmp_path / "analytics.duckdb", memory_limit_mb=256, temp_dir=tmp_path / "duckdb-tmp"
    )
    yield analytics
    analytics.close()


@pytest.mark.parametrize("sql", ["SELECT 1; SELECT 2", "CREATE TABLE t (a INT)", "SELEC"])
def test_the_stream_takes_exactly_one_select(store: AnalyticsStore, sql: str) -> None:
    with (
        pytest.raises(AnalyticsStoreError),
        store.stream_approved_select(sql, batch_rows=10, timeout_seconds=5),
    ):
        pass  # pragma: no cover


def test_the_stream_reads_in_batches(store: AnalyticsStore) -> None:
    with store.stream_approved_select(
        "SELECT range AS n FROM range(25)", batch_rows=10, timeout_seconds=5
    ) as stream:
        sizes = [batch.num_rows for batch in stream.batches]

    assert sum(sizes) == 25
    assert max(sizes) <= 10


def _consume_slowly(
    store: AnalyticsStore,
    *,
    timeout_seconds: float,
    pause: float,
    on_start: Any = None,
) -> None:
    with store.stream_approved_select(
        "SELECT range AS n FROM range(10000000)",
        batch_rows=1000,
        timeout_seconds=timeout_seconds,
        on_start=on_start,
    ) as stream:
        for _batch in stream.batches:
            time.sleep(pause)


def test_a_slow_consumer_is_stopped_by_the_time_limit(store: AnalyticsStore) -> None:
    with pytest.raises(QueryInterrupted) as stopped:
        _consume_slowly(store, timeout_seconds=0.3, pause=0.05)

    assert stopped.value.timed_out


def test_a_stream_can_be_cancelled_before_it_starts(store: AnalyticsStore) -> None:
    def cancel_at_once(stop: Any) -> None:
        stop()

    with pytest.raises(QueryInterrupted) as stopped:
        _consume_slowly(store, timeout_seconds=30, pause=0.01, on_start=cancel_at_once)

    assert not stopped.value.timed_out
