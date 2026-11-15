"""Exports over HTTP: exact CSV bytes, formula guard, Parquet types, round trips and limits."""

from __future__ import annotations

import hashlib
import io
import itertools
import json
from pathlib import Path
from typing import Any

import polars as pl
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select, text

from app.core.config import Settings
from app.core.storage import StorageLayout
from app.db.analytics_store import AnalyticsStore, QueryInterrupted
from app.db.models import AuditEvent, DatasetVersion, ExportFile
from app.services import exports
from tests.test_pipelines import boot, create_pipeline, import_sales, preview, run, session_of

# JSON Lines keep the types under control: the importer types JSON numbers and
# booleans as they are and text columns by the date rules only.
ROWS: list[dict[str, Any]] = [
    {
        "id": 1,
        "name": "서울",
        "amount": 1200,
        "price": 1.5,
        "paid": True,
        "note": "=1+1",
        "day": "2026-01-03",
        "at": "2026-01-03 09:30:00",
    },
    {
        "id": 2,
        "name": "",
        "amount": -800,
        "price": None,
        "paid": False,
        "note": 'a,"b"',
        "day": None,
        "at": "2026-01-03 09:30:00.25",
    },
    {
        "id": 3,
        "name": None,
        "amount": None,
        "price": 0.1,
        "paid": None,
        "note": "@home\r",
        "day": "2026-01-04",
        "at": "2026-01-04 00:00:00",
    },
    {
        "id": 4,
        "name": "＝SUM(1)",
        "amount": 7,
        "price": -2.0,
        "paid": True,
        "note": "\tTab",
        "day": "2026-01-05",
        "at": "2026-01-05 23:59:59",
    },
]
JSONL = ("\n".join(json.dumps(row, ensure_ascii=False) for row in ROWS) + "\n").encode()

# What the CSV must be, byte for byte: BOM, header, empty field = null,
# "" = empty text, quotes only where needed, the formula guard on text only.
EXPECTED_CSV = (
    "﻿id,name,amount,price,paid,note,day,at\n"
    "1,서울,1200,1.5,true,'=1+1,2026-01-03,2026-01-03 09:30:00\n"
    '2,"",-800,,false,"a,""b""",,2026-01-03 09:30:00.250\n'
    '3,,,0.1,,"\'@home\r",2026-01-04,2026-01-04 00:00:00\n'
    "4,'＝SUM(1),7,-2.0,true,'\tTab,2026-01-05,2026-01-05 23:59:59\n"
).encode()


def import_jsonl(client: TestClient, content: bytes = JSONL, name: str = "orders.jsonl") -> Any:
    response = client.post(
        "/api/v1/datasets/import",
        files={"file": (name, content, "application/x-ndjson")},
        data={"duplicate": "allow"},
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.fixture
def orders(client: TestClient) -> dict[str, Any]:
    body = import_jsonl(client)
    return {
        "dataset_id": body["dataset"]["id"],
        "version_id": body["version"]["id"],
        "columns": body["version"]["columns"],
    }


def export(client: TestClient, dataset_id: str, version_id: str, file_format: str) -> Response:
    return client.post(
        f"/api/v1/datasets/{dataset_id}/versions/{version_id}/export", json={"format": file_format}
    )


def made(client: TestClient, source: dict[str, Any], file_format: str) -> dict[str, Any]:
    response = export(client, source["dataset_id"], source["version_id"], file_format)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def download(client: TestClient, export_id: str) -> Response:
    return client.get(f"/api/v1/exports/{export_id}")


def error_of(response: Response) -> dict[str, Any]:
    error: dict[str, Any] = response.json()["error"]
    return error


def export_files(settings: Settings) -> list[Path]:
    return sorted(path for path in settings.storage.exports.rglob("*") if path.is_file())


# --- CSV ----------------------------------------------------------------------


def test_csv_export_is_exactly_the_documented_format(
    client: TestClient, orders: dict[str, Any]
) -> None:
    types = {column["name"]: column["type"] for column in orders["columns"]}
    assert types == {
        "id": "integer",
        "name": "string",
        "amount": "integer",
        "price": "float",
        "paid": "boolean",
        "note": "string",
        "day": "date",
        "at": "datetime",
    }

    body = made(client, orders, "csv")
    response = download(client, body["id"])

    assert response.status_code == 200
    assert response.content == EXPECTED_CSV
    assert body["guarded_cells"] == 4
    assert (body["row_count"], body["format"], body["reused"]) == (4, "csv", False)
    assert body["file_name"] == "orders_v1.csv"
    assert body["size_bytes"] == len(EXPECTED_CSV)
    assert body["sha256"] == hashlib.sha256(EXPECTED_CSV).hexdigest()
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert response.headers["content-disposition"].startswith("attachment;")
    assert 'filename="orders_v1.csv"' in response.headers["content-disposition"]
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["cache-control"] == "no-store"


def test_csv_reimports_to_the_same_values_except_guarded_text(
    client: TestClient, orders: dict[str, Any]
) -> None:
    exported = download(client, made(client, orders, "csv")["id"]).content

    again = import_sales(client, exported, "again.csv")

    original_rows = preview(client, orders["dataset_id"], orders["version_id"])
    reimported_rows = preview(client, again["dataset"]["id"], again["version"]["id"])
    assert [column["type"] for column in again["version"]["columns"]] == [
        column["type"] for column in orders["columns"]
    ]
    guarded = {(0, 5), (2, 5), (3, 1), (3, 5)}
    for row_index, (before, after) in enumerate(zip(original_rows, reimported_rows, strict=True)):
        for column_index, (value, back) in enumerate(zip(before, after, strict=True)):
            if (row_index, column_index) in guarded:
                assert back == "'" + value
            else:
                assert back == value


def test_korean_names_download_with_an_encoded_file_name(client: TestClient) -> None:
    body = import_jsonl(client, JSONL, "주문 내역.jsonl")
    source = {"dataset_id": body["dataset"]["id"], "version_id": body["version"]["id"]}

    created = made(client, source, "csv")
    response = download(client, created["id"])

    assert created["file_name"] == "주문 내역_v1.csv"
    disposition = response.headers["content-disposition"]
    assert "filename*=utf-8''%EC%A3%BC%EB%AC%B8%20%EB%82%B4%EC%97%AD_v1.csv" in disposition


# --- Parquet ------------------------------------------------------------------


def test_parquet_export_keeps_types_and_values(
    client: TestClient, orders: dict[str, Any], app: FastAPI
) -> None:
    body = made(client, orders, "parquet")
    response = download(client, body["id"])

    frame = pl.read_parquet(io.BytesIO(response.content))
    store: AnalyticsStore = app.state.analytics_store
    with session_of(app) as session:
        version = session.get(DatasetVersion, orders["version_id"])
        assert version is not None
        original = store.read_frame(version.physical_table)

    assert response.headers["content-type"] == "application/vnd.apache.parquet"
    assert body["guarded_cells"] == 0
    # Exactly the stored values, formulas included: no spreadsheet runs Parquet.
    assert frame.equals(original, null_equal=True)
    assert frame.schema == original.schema
    assert frame["note"].to_list()[0] == "=1+1"


def test_parquet_reimports_with_the_same_schema(client: TestClient, orders: dict[str, Any]) -> None:
    content = download(client, made(client, orders, "parquet")["id"]).content

    again = client.post(
        "/api/v1/datasets/import",
        files={"file": ("again.parquet", content, "application/octet-stream")},
        data={"duplicate": "allow"},
    )

    assert again.status_code == 201, again.text
    assert [(column["name"], column["type"]) for column in again.json()["version"]["columns"]] == [
        (column["name"], column["type"]) for column in orders["columns"]
    ]
    assert preview(client, again.json()["dataset"]["id"], again.json()["version"]["id"]) == preview(
        client, orders["dataset_id"], orders["version_id"]
    )


# --- order, batches, empty results --------------------------------------------


def test_batches_do_not_change_the_file(
    client: TestClient, app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = [f"{index},{index * 3 % 17},=x{index}" for index in range(5000)]
    body = import_sales(client, ("a,b,c\n" + "\n".join(rows) + "\n").encode(), "long.csv")
    source = {"dataset_id": body["dataset"]["id"], "version_id": body["version"]["id"]}
    whole = download(client, made(client, source, "csv")["id"]).content
    whole_parquet = download(client, made(client, source, "parquet")["id"]).content

    with session_of(app) as session:
        for item in session.execute(select(ExportFile)).scalars():
            session.delete(item)
        session.commit()
    monkeypatch.setattr(exports, "MIN_BATCH_ROWS", 7)
    monkeypatch.setattr(exports, "MAX_BATCH_ROWS", 7)
    split = download(client, made(client, source, "csv")["id"]).content
    split_parquet = download(client, made(client, source, "parquet")["id"]).content

    assert split == whole
    assert pl.read_parquet(io.BytesIO(split_parquet)).equals(
        pl.read_parquet(io.BytesIO(whole_parquet))
    )
    # Rows keep the version's order.
    lines = whole.decode("utf-8-sig").splitlines()
    assert lines[1:4] == ["0,0,'=x0", "1,3,'=x1", "2,6,'=x2"]
    assert len(lines) == 5001


def test_a_version_without_rows_exports_its_columns(client: TestClient) -> None:
    source_version = import_jsonl(client)["version"]["id"]
    nodes = [
        {"id": "src", "type": "source", "params": {"dataset_version_id": source_version}},
        {
            "id": "none",
            "type": "filter",
            "params": {"column": "amount", "operator": "gt", "value": 10**9},
        },
        {"id": "out", "type": "output", "params": {"dataset_name": "빈 결과"}},
    ]
    edges = [
        {"source": a, "target": b, "target_handle": "input"}
        for a, b in itertools.pairwise(["src", "none", "out"])
    ]
    pipeline = create_pipeline(
        client, {"schema_version": 1, "nodes": nodes, "edges": edges, "settings": {}}
    )
    finished = run(client, pipeline["id"])
    assert finished["status"] == "succeeded"
    source = {
        "dataset_id": finished["output_dataset_id"],
        "version_id": finished["output_version_id"],
    }

    csv = download(client, made(client, source, "csv")["id"]).content
    parquet = pl.read_parquet(
        io.BytesIO(download(client, made(client, source, "parquet")["id"]).content)
    )

    assert csv == "﻿id,name,amount,price,paid,note,day,at\n".encode()
    assert parquet.height == 0
    assert parquet.columns == ["id", "name", "amount", "price", "paid", "note", "day", "at"]


# --- reuse, storage, persistence ----------------------------------------------


def test_the_same_version_and_format_is_written_once(
    client: TestClient, orders: dict[str, Any], app: FastAPI, settings: Settings
) -> None:
    first = made(client, orders, "csv")
    again = made(client, orders, "csv")
    parquet = made(client, orders, "parquet")

    assert again["id"] == first["id"]
    assert (first["reused"], again["reused"], parquet["reused"]) == (False, True, False)
    listed = client.get("/api/v1/exports", params={"dataset_version_id": orders["version_id"]})
    assert [item["id"] for item in listed.json()["items"]] == [parquet["id"], first["id"]]
    assert [path.name for path in export_files(settings)] == sorted(
        [f"{first['id']}.csv", f"{parquet['id']}.parquet"]
    )
    with session_of(app) as session:
        events = (
            session.execute(select(AuditEvent).where(AuditEvent.event_type == "export.created"))
            .scalars()
            .all()
        )
        stored = session.get(ExportFile, first["id"])
        assert stored is not None
        assert stored.stored_path == f"exports/{first['id']}.csv"
    assert len(events) == 2
    assert set(events[0].metadata_json) == {
        "dataset_version_id",
        "format",
        "size_bytes",
        "duration_ms",
    }


def test_a_file_removed_outside_the_app_is_written_again(
    client: TestClient, orders: dict[str, Any], settings: Settings
) -> None:
    first = made(client, orders, "csv")
    (settings.storage.exports / f"{first['id']}.csv").unlink()

    gone = download(client, first["id"])
    again = made(client, orders, "csv")

    assert gone.status_code == 404
    assert again["id"] != first["id"]
    assert again["reused"] is False
    assert download(client, again["id"]).content == EXPECTED_CSV


def test_exports_survive_a_restart(settings: Settings) -> None:
    with boot(settings) as client:
        body = import_jsonl(client)
        source = {"dataset_id": body["dataset"]["id"], "version_id": body["version"]["id"]}
        created = made(client, source, "csv")

    leftover = settings.storage.exports / ".staging" / "dead.part"
    leftover.parent.mkdir(parents=True, exist_ok=True)
    leftover.write_bytes(b"half a file")

    with boot(settings) as client:
        response = download(client, created["id"])

    assert response.content == EXPECTED_CSV
    # A file left half-written by a stopped process is removed at startup.
    assert not leftover.exists()


def test_exporting_changes_nothing_in_the_dataset(
    client: TestClient, orders: dict[str, Any], app: FastAPI
) -> None:
    store: AnalyticsStore = app.state.analytics_store
    with session_of(app) as session:
        version = session.get(DatasetVersion, orders["version_id"])
        assert version is not None
        table = version.physical_table
    before = store.read_frame(table)
    tables = store.list_tables()

    made(client, orders, "csv")
    made(client, orders, "parquet")

    assert store.read_frame(table).equals(before, null_equal=True)
    assert store.list_tables() == tables


# --- limits ---------------------------------------------------------------------


def test_a_file_over_the_size_limit_is_removed(tmp_path: Path) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", max_export_bytes=100)
    with boot(settings) as client:
        body = import_jsonl(client)
        response = export(client, body["dataset"]["id"], body["version"]["id"], "csv")
        listed = client.get(
            "/api/v1/exports", params={"dataset_version_id": body["version"]["id"]}
        ).json()

    assert response.status_code == 413
    assert error_of(response)["code"] == "RESOURCE_LIMIT"
    assert "최대 크기" in error_of(response)["message"]
    assert listed["items"] == []
    assert export_files(settings) == []


def test_running_out_of_time_leaves_no_file(
    client: TestClient, orders: dict[str, Any], settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    def too_slow(*_args: Any, **_kwargs: Any) -> Any:
        raise QueryInterrupted(timed_out=True)

    monkeypatch.setattr(AnalyticsStore, "read_batches", too_slow)

    response = export(client, orders["dataset_id"], orders["version_id"], "parquet")

    assert response.status_code == 408
    assert "120초" in error_of(response)["message"]
    assert export_files(settings) == []


def test_a_full_disk_is_refused(
    client: TestClient, orders: dict[str, Any], settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(StorageLayout, "free_bytes", lambda _self: 0)

    response = export(client, orders["dataset_id"], orders["version_id"], "csv")

    assert response.status_code == 507
    assert export_files(settings) == []


# --- refusals -------------------------------------------------------------------


def test_a_tampered_storage_path_is_never_served(
    client: TestClient, orders: dict[str, Any], app: FastAPI
) -> None:
    created = made(client, orders, "csv")
    for path in (
        "../metadata.sqlite",
        "metadata.sqlite",
        "uploads/x/original.csv",
        "/etc/passwd",
        "exports/../metadata.sqlite",
    ):
        with session_of(app) as session:
            session.execute(
                text("UPDATE export_file SET stored_path = :path WHERE id = :id"),
                {"path": path, "id": created["id"]},
            )
            session.commit()

        response = download(client, created["id"])

        assert response.status_code == 404, path
        assert b"SQLite" not in response.content


def test_unknown_malformed_and_archived(client: TestClient, orders: dict[str, Any]) -> None:
    unknown = "00000000-0000-4000-8000-000000000000"
    created = made(client, orders, "csv")

    assert download(client, unknown).status_code == 404
    assert client.get("/api/v1/exports/..%2F..%2Fmetadata.sqlite").status_code in (404, 422)
    assert client.get("/api/v1/exports/not-an-id").status_code == 422
    assert export(client, orders["dataset_id"], unknown, "csv").status_code == 404
    assert export(client, unknown, orders["version_id"], "csv").status_code == 404
    assert export(client, orders["dataset_id"], orders["version_id"], "xlsx").status_code == 422
    path = f"/api/v1/datasets/{orders['dataset_id']}/versions/{orders['version_id']}/export"
    assert client.post(path, json={"format": "csv", "path": "../x.csv"}).status_code == 422

    assert client.post(f"/api/v1/datasets/{orders['dataset_id']}/archive").status_code == 204
    assert download(client, created["id"]).status_code == 404
    assert export(client, orders["dataset_id"], orders["version_id"], "csv").status_code == 404
    assert (
        client.get(
            "/api/v1/exports", params={"dataset_version_id": orders["version_id"]}
        ).status_code
        == 404
    )


def test_requests_from_other_origins_are_refused(
    client: TestClient, orders: dict[str, Any]
) -> None:
    created = made(client, orders, "csv")
    path = f"/api/v1/datasets/{orders['dataset_id']}/versions/{orders['version_id']}/export"

    posted = client.post(path, json={"format": "csv"}, headers={"Origin": "http://evil.example"})
    fetched = client.get(
        f"/api/v1/exports/{created['id']}", headers={"Sec-Fetch-Site": "cross-site"}
    )

    assert posted.status_code == 403
    assert fetched.status_code == 403
