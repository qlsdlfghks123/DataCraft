"""Long work: time limits, stop checks and concurrency caps (T28, ADR-019).

Each slow stage of an import (reading, typing, hashing, loading) and of a
pipeline run (reading a source, counting a join) is made slow on purpose and
must end within its limit without leaving anything published.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import polars as pl
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.core.config import Settings
from app.core.errors import AppError
from app.db.analytics_store import AnalyticsStore, QueryInterrupted
from app.db.models import Dataset, DatasetVersion, FileAsset, Job
from app.domain.nodes import join_row_count
from app.domain.pipeline import JoinNode
from app.main import create_app
from app.services import imports, parsing
from app.services.imports import ImportClock, ImportGate, ImportTimedOut
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN
from tests.test_nodes import node

TABLE = "ds_" + "e" * 32
CSV = b"region,amount\n\xec\x84\x9c\xec\x9a\xb8,1\n\xeb\xb6\x80\xec\x82\xb0,2\n"


class Stopped(Exception):
    """Raised by a checkpoint, as a cancelled run would."""


def big_frame(rows: int = 3_000_000) -> pl.DataFrame:
    return pl.DataFrame(
        {
            "k": pl.int_range(0, rows, eager=True) % 1000,
            "v": pl.int_range(0, rows, eager=True),
            "t": pl.int_range(0, rows, eager=True).cast(pl.String),
        }
    )


@pytest.fixture
def store(tmp_path: Path) -> Iterator[AnalyticsStore]:
    analytics = AnalyticsStore(
        tmp_path / "analytics.duckdb", memory_limit_mb=1024, temp_dir=tmp_path / "tmp"
    )
    yield analytics
    analytics.close()


def stop_after(calls: int) -> Callable[[], None]:
    """A checkpoint that lets ``calls`` checks pass and then stops."""
    seen = 0

    def checkpoint() -> None:
        nonlocal seen
        seen += 1
        if seen > calls:
            raise Stopped

    return checkpoint


# --- the analytics store ------------------------------------------------------


def test_a_table_load_past_its_time_limit_is_interrupted_and_rolled_back(
    store: AnalyticsStore,
) -> None:
    frame = big_frame()
    started = time.monotonic()

    with pytest.raises(QueryInterrupted) as stopped:
        store.create_table(
            TABLE,
            frame,
            [("k", "integer"), ("v", "integer"), ("t", "string")],
            timeout_seconds=0.001,
        )

    assert stopped.value.timed_out is True
    assert not store.table_exists(TABLE)
    assert time.monotonic() - started < 10
    # The store is usable afterwards.
    assert (
        store.create_table(
            TABLE, frame.head(3), [("k", "integer"), ("v", "integer"), ("t", "string")]
        )
        == 3
    )


def test_a_table_load_without_a_limit_always_finishes(store: AnalyticsStore) -> None:
    frame = big_frame(200_000)

    rows = store.create_table(TABLE, frame, [("k", "integer"), ("v", "integer"), ("t", "string")])

    assert rows == 200_000


def test_reading_a_table_stops_when_the_checkpoint_raises(store: AnalyticsStore) -> None:
    store.create_table(TABLE, big_frame(), [("k", "integer"), ("v", "integer"), ("t", "string")])

    with pytest.raises(Stopped):
        store.read_frame(TABLE, checkpoint=stop_after(0))

    # A read that is not stopped returns the whole table, in order.
    frame = store.read_frame(TABLE, checkpoint=lambda: None)
    assert frame.height == 3_000_000
    assert frame["v"].head(3).to_list() == [0, 1, 2]


def test_counting_a_join_stops_when_the_checkpoint_raises() -> None:
    parsed = node("join", how="inner", keys=[{"left": "k", "right": "k"}])
    assert isinstance(parsed, JoinNode)
    left = big_frame(2_000_000).select("k", "v")
    right = big_frame(2_000_000).select("k", pl.col("v").alias("w"))

    with pytest.raises(Stopped):
        join_row_count(parsed, left, right, stop_after(0))

    small = left.head(10)
    assert join_row_count(parsed, small, small, lambda: None) == 10


# --- imports ----------------------------------------------------------------


def test_the_import_clock() -> None:
    clock = ImportClock(60)
    clock.check()
    assert 0 < clock.remaining() <= 60

    expired = ImportClock(0)
    with pytest.raises(ImportTimedOut):
        expired.check()
    with pytest.raises(ImportTimedOut):
        expired.remaining()


def test_the_import_gate_refuses_instead_of_queueing() -> None:
    gate = ImportGate(1)

    with gate.slot(), pytest.raises(AppError) as refused, gate.slot():
        pass
    assert refused.value.status_code == 429
    # The slot is free again afterwards.
    with gate.slot():
        pass


def boot(settings: Settings) -> TestClient:
    return TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS)


def upload(client: TestClient, content: bytes = CSV, name: str = "slow.csv") -> Any:
    return client.post(
        "/api/v1/datasets/import",
        files={"file": (name, content, "text/csv")},
        data={"duplicate": "allow"},
    )


def nothing_kept(app: FastAPI, settings: Settings) -> None:
    """No dataset, version, original file or table is left of a stopped import."""
    with app.state.session_factory() as session:
        assert session.scalar(select(func.count()).select_from(Dataset)) == 0
        assert session.scalar(select(func.count()).select_from(DatasetVersion)) == 0
        assert session.scalar(select(func.count()).select_from(FileAsset)) == 0
        job = session.scalars(select(Job)).one()
        assert (job.status, job.error_code) == ("failed", "RESOURCE_LIMIT")
    assert app.state.analytics_store.list_tables() == []
    uploads = settings.storage.uploads
    assert not uploads.exists() or not any(path.is_file() for path in uploads.rglob("*"))


def slow(seconds: float, real: Callable[..., Any]) -> Callable[..., Any]:
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        time.sleep(seconds)
        return real(*args, **kwargs)

    return wrapper


@pytest.mark.parametrize("stage", ["reading", "hashing"])
def test_an_import_past_its_time_limit_stops_and_keeps_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, stage: str
) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", import_timeout_seconds=0.3)
    if stage == "reading":
        # The file is read slowly; typing its columns checks the time.
        monkeypatch.setattr(imports, "parse_file", slow(0.5, parsing.parse_file))
    else:
        monkeypatch.setattr(imports, "content_sha256", slow(0.5, imports.content_sha256))

    with boot(settings) as client:
        response = upload(client)
        app = client.app
        assert isinstance(app, FastAPI)

        assert response.status_code == 408, response.text
        error = response.json()["error"]
        assert error["code"] == "RESOURCE_LIMIT"
        assert "0.3초" in error["message"]
        assert "아무것도 저장하지 않았습니다" in error["message"]
        nothing_kept(app, settings)


def test_an_import_whose_table_load_is_interrupted_keeps_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", import_timeout_seconds=30)
    limits: list[float | None] = []

    def interrupted(self: AnalyticsStore, *args: Any, timeout_seconds: float | None = None) -> int:
        limits.append(timeout_seconds)
        raise QueryInterrupted(timed_out=True)

    monkeypatch.setattr(AnalyticsStore, "create_table", interrupted)

    with boot(settings) as client:
        response = upload(client)
        app = client.app
        assert isinstance(app, FastAPI)

        assert response.status_code == 408, response.text
        # The load was given what was left of the import's time.
        assert len(limits) == 1
        assert limits[0] is not None
        assert 0 < limits[0] <= 30
        nothing_kept(app, settings)


def test_a_second_import_at_the_same_time_is_refused(tmp_path: Path) -> None:
    settings = Settings(storage_dir=tmp_path / "storage")

    with boot(settings) as client:
        app = client.app
        assert isinstance(app, FastAPI)
        gate: ImportGate = app.state.import_gate
        with gate.slot():
            refused = upload(client)
        allowed = upload(client)

        assert refused.status_code == 429, refused.text
        assert refused.json()["error"]["message"] == (
            "다른 파일을 불러오는 중입니다. 끝난 뒤 다시 시도해 주세요."
        )
        assert allowed.status_code == 201, allowed.text
        # The refused upload left no staged file behind.
        staging = settings.storage.staging
        assert not staging.exists() or not any(path.is_file() for path in staging.rglob("*"))


def test_the_limits_are_reported(tmp_path: Path) -> None:
    settings = Settings(
        storage_dir=tmp_path / "storage", import_timeout_seconds=12.5, import_max_concurrent=3
    )
    with boot(settings) as client:
        body = client.get("/api/v1/settings/limits").json()

    assert (body["import_timeout_seconds"], body["import_max_concurrent"]) == (12.5, 3)


# --- pipeline runs ------------------------------------------------------------


def test_a_run_cancelled_while_reading_a_source_stops_without_waiting_for_the_read(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.test_pipeline_runs import copy_graph
    from tests.test_pipelines import create_pipeline, import_sales, start, wait_for_run

    sales = import_sales(client)
    pipeline = create_pipeline(client, copy_graph(sales["version"]["id"], "복사"))
    reading = threading.Event()
    checkpoints: list[Callable[[], None] | None] = []

    def endless_read(
        store: AnalyticsStore, *args: Any, checkpoint: Callable[[], None] | None = None, **kw: Any
    ) -> pl.DataFrame:
        # A read that would never end by itself: only the run's checkpoint stops it,
        # as it interrupts a real DuckDB read (see the store tests above).
        checkpoints.append(checkpoint)
        reading.set()
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            assert checkpoint is not None
            checkpoint()
            time.sleep(0.01)
        raise AssertionError("the read was never stopped")

    monkeypatch.setattr(AnalyticsStore, "read_frame", endless_read)
    running = start(client, pipeline["id"]).json()
    assert reading.wait(30)
    started = time.monotonic()

    client.post(f"/api/v1/pipeline-runs/{running['id']}/cancel")
    result = wait_for_run(client, running["id"])

    assert result["status"] == "cancelled"
    assert time.monotonic() - started < 10
    assert checkpoints[0] is not None
    # Only the source dataset exists: nothing was published.
    assert client.get("/api/v1/datasets").json()["total"] == 1
