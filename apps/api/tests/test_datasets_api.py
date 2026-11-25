"""Dataset read API: list, detail, schema and preview contracts."""

from __future__ import annotations

import datetime as dt
import math
from pathlib import Path
from typing import Any

import polars as pl
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import Dataset, DatasetVersion
from app.db.types import new_id, new_physical_table_name, utcnow
from app.main import create_app
from app.schemas.common import ErrorResponse
from app.services.datasets import MAX_SAFE_INTEGER, to_json_cell
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN
from tests.fixtures import parquet_bytes

IMPORT_URL = "/api/v1/datasets/import"
SALES_CSV = "id,name,amount\n1,사과,1200\n2,배,\n3,감,900\n".encode()

VERSION_KEYS = {
    "id",
    "dataset_id",
    "version_number",
    "row_count",
    "column_count",
    "columns",
    "warnings",
    "source",
    "content_sha256",
    "source_file",
    "parent_version_id",
    "created_at",
}


def import_csv(
    client: TestClient, content: bytes = SALES_CSV, name: str = "sales.csv", **fields: str
) -> dict[str, Any]:
    response = client.post(
        IMPORT_URL,
        files={"file": (name, content, "text/csv")},
        data={"duplicate": "allow", **fields},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def session_of(app: FastAPI) -> Session:
    session: Session = app.state.session_factory()
    return session


# --- list -------------------------------------------------------------------


def test_empty_list(client: TestClient) -> None:
    assert client.get("/api/v1/datasets").json() == {
        "items": [],
        "total": 0,
        "offset": 0,
        "limit": 50,
    }


def test_list_contract_and_order(client: TestClient) -> None:
    first = import_csv(client, name="first.csv")
    second = import_csv(client, name="second.csv")
    import_csv(client, b"id\n7\n", dataset_id=first["dataset"]["id"])

    body = client.get("/api/v1/datasets").json()

    assert (body["total"], body["offset"], body["limit"]) == (2, 0, 50)
    assert [item["name"] for item in body["items"]] == ["second", "first"]
    newest, oldest = body["items"]
    assert set(newest) == {
        "id",
        "name",
        "description",
        "created_at",
        "version_count",
        "latest_version",
    }
    assert set(newest["latest_version"]) == VERSION_KEYS
    assert newest["id"] == second["dataset"]["id"]
    assert (oldest["version_count"], oldest["latest_version"]["version_number"]) == (2, 2)
    assert oldest["latest_version"]["row_count"] == 1


def test_list_pagination_is_capped(client: TestClient, settings: Settings) -> None:
    for index in range(5):
        import_csv(client, name=f"d{index}.csv")

    page = client.get("/api/v1/datasets", params={"offset": 1, "limit": 2}).json()
    assert [item["name"] for item in page["items"]] == ["d3", "d2"]
    assert (page["total"], page["offset"], page["limit"]) == (5, 1, 2)

    huge = client.get("/api/v1/datasets", params={"limit": 10**9}).json()
    assert huge["limit"] == settings.api_max_rows
    assert client.get("/api/v1/datasets", params={"offset": 99}).json()["items"] == []


@pytest.mark.parametrize("params", [{"offset": -1}, {"limit": 0}, {"limit": "abc"}])
def test_list_rejects_invalid_paging(client: TestClient, params: dict[str, str | int]) -> None:
    response = client.get("/api/v1/datasets", params=params)

    assert response.status_code == 422
    assert ErrorResponse.model_validate(response.json()).error.code == "VALIDATION_ERROR"


def test_unpublished_and_archived_datasets_are_invisible(client: TestClient, app: FastAPI) -> None:
    visible = import_csv(client, name="visible.csv")
    archived = import_csv(client, name="archived.csv")
    with session_of(app) as session:
        session.get(Dataset, archived["dataset"]["id"]).archived_at = utcnow()  # type: ignore[union-attr]
        pending_dataset = Dataset(id=new_id(), name="pending-only")
        session.add(pending_dataset)
        session.flush()
        pending = DatasetVersion(
            dataset_id=pending_dataset.id,
            version_number=1,
            physical_table=new_physical_table_name(),
        )
        pending_v2 = DatasetVersion(
            dataset_id=visible["dataset"]["id"],
            version_number=2,
            physical_table=new_physical_table_name(),
        )
        session.add_all([pending, pending_v2])
        session.commit()
        pending_ids = (pending_dataset.id, pending.id, pending_v2.id)

    listing = client.get("/api/v1/datasets").json()
    assert [item["name"] for item in listing["items"]] == ["visible"]
    assert listing["items"][0]["version_count"] == 1

    visible_id = visible["dataset"]["id"]
    detail = client.get(f"/api/v1/datasets/{visible_id}").json()
    assert [v["version_number"] for v in detail["versions"]] == [1]
    for url in (
        f"/api/v1/datasets/{archived['dataset']['id']}",
        f"/api/v1/datasets/{pending_ids[0]}",
        f"/api/v1/datasets/{pending_ids[0]}/versions/{pending_ids[1]}/preview",
        f"/api/v1/datasets/{visible_id}/versions/{pending_ids[2]}/schema",
        f"/api/v1/datasets/{visible_id}/versions/{pending_ids[2]}/preview",
        f"/api/v1/datasets/{archived['dataset']['id']}/versions/{archived['version']['id']}/preview",
    ):
        response = client.get(url)
        assert response.status_code == 404, url
        assert ErrorResponse.model_validate(response.json()).error.code == "NOT_FOUND"


# --- detail and schema ------------------------------------------------------


def test_detail_lists_versions_newest_first(client: TestClient) -> None:
    first = import_csv(client)
    dataset_id = first["dataset"]["id"]
    import_csv(client, b"id\n7\n8\n", dataset_id=dataset_id)

    body = client.get(f"/api/v1/datasets/{dataset_id}").json()

    assert set(body) == {"id", "name", "description", "created_at", "versions"}
    assert [(v["version_number"], v["row_count"]) for v in body["versions"]] == [(2, 2), (1, 3)]
    assert all(set(v) == VERSION_KEYS for v in body["versions"])
    assert "ds_" not in str(body)


def test_schema_contract(client: TestClient) -> None:
    imported = import_csv(client, b"Unit Price,qty,qty\n1.5,2,3\n,4,5\n")
    dataset_id, version_id = imported["dataset"]["id"], imported["version"]["id"]

    body = client.get(f"/api/v1/datasets/{dataset_id}/versions/{version_id}/schema").json()

    assert set(body) == VERSION_KEYS
    assert body["columns"] == [
        {
            "name": "Unit_Price",
            "original_name": "Unit Price",
            "position": 1,
            "type": "float",
            "null_count": 1,
        },
        {"name": "qty", "original_name": "qty", "position": 2, "type": "integer", "null_count": 0},
        {
            "name": "qty_2",
            "original_name": "qty",
            "position": 3,
            "type": "integer",
            "null_count": 0,
        },
    ]
    assert [w["code"] for w in body["warnings"]] == ["COLUMNS_RENAMED"]
    assert set(body["source_file"]) == {
        "id",
        "display_name",
        "format",
        "size_bytes",
        "sha256",
        "created_at",
    }


def test_version_must_belong_to_the_dataset(client: TestClient) -> None:
    first = import_csv(client, name="a.csv")
    second = import_csv(client, name="b.csv")

    response = client.get(
        f"/api/v1/datasets/{first['dataset']['id']}/versions/{second['version']['id']}/preview"
    )

    assert response.status_code == 404


@pytest.mark.parametrize(
    "bad_id",
    ["not-a-uuid", "1", "ds_" + "a" * 32, "..%2F..%2Fetc", "' OR 1=1 --", "A" * 36],
)
def test_malformed_ids_are_rejected(client: TestClient, bad_id: str) -> None:
    valid = new_id()
    for url in (
        f"/api/v1/datasets/{bad_id}",
        f"/api/v1/datasets/{valid}/versions/{bad_id}/schema",
        f"/api/v1/datasets/{bad_id}/versions/{valid}/preview",
    ):
        response = client.get(url)
        assert response.status_code in {404, 422}, url
        assert "error" in response.json()


def test_unknown_ids_return_not_found(client: TestClient) -> None:
    imported = import_csv(client)
    for url in (
        f"/api/v1/datasets/{new_id()}",
        f"/api/v1/datasets/{imported['dataset']['id']}/versions/{new_id()}/schema",
        f"/api/v1/datasets/{new_id()}/versions/{imported['version']['id']}/preview",
    ):
        assert client.get(url).status_code == 404


# --- preview ----------------------------------------------------------------


def test_preview_contract(client: TestClient) -> None:
    imported = import_csv(client)
    url = (
        f"/api/v1/datasets/{imported['dataset']['id']}/versions/{imported['version']['id']}/preview"
    )

    body = client.get(url).json()

    assert body == {
        "columns": [
            {"name": "id", "type": "integer"},
            {"name": "name", "type": "string"},
            {"name": "amount", "type": "integer"},
        ],
        "rows": [[1, "사과", 1200], [2, "배", None], [3, "감", 900]],
        "offset": 0,
        "limit": 50,
        "total_rows": 3,
    }


def test_preview_pages_and_row_cap(client: TestClient, settings: Settings) -> None:
    rows = "\n".join(str(i) for i in range(250))
    imported = import_csv(client, f"n\n{rows}\n".encode())
    url = (
        f"/api/v1/datasets/{imported['dataset']['id']}/versions/{imported['version']['id']}/preview"
    )

    default = client.get(url).json()
    assert (default["limit"], len(default["rows"]), default["total_rows"]) == (50, 50, 250)
    assert default["rows"][0] == [0]

    capped = client.get(url, params={"limit": 100000}).json()
    assert capped["limit"] == settings.preview_max_rows == 100
    assert len(capped["rows"]) == 100

    last = client.get(url, params={"offset": 240, "limit": 100}).json()
    assert [row[0] for row in last["rows"]] == list(range(240, 250))
    assert client.get(url, params={"offset": 250}).json()["rows"] == []
    assert client.get(url, params={"offset": -1}).status_code == 422
    assert client.get(url, params={"limit": 0}).status_code == 422


def test_preview_serializes_every_type_safely(client: TestClient) -> None:
    frame = pl.DataFrame(
        {
            "i": [1, MAX_SAFE_INTEGER + 2, None],
            "f": [1.5, math.nan, math.inf],
            "b": [True, False, None],
            "s": ["<script>alert(1)</script>", "=1+1", None],
            "d": [dt.date(2026, 1, 31), None, dt.date(1999, 12, 31)],
            "ts": [dt.datetime(2026, 1, 31, 9, 30), dt.datetime(2026, 1, 31, 9, 30, 0, 250), None],
            "t": [dt.time(9, 30), None, dt.time(23, 59, 59)],
        }
    )
    response = client.post(
        IMPORT_URL,
        files={"file": ("types.parquet", parquet_bytes(frame), "application/octet-stream")},
    )
    assert response.status_code == 201, response.text
    imported = response.json()

    body = client.get(
        f"/api/v1/datasets/{imported['dataset']['id']}/versions/{imported['version']['id']}/preview"
    ).json()

    assert body["rows"] == [
        [
            1,
            1.5,
            True,
            "<script>alert(1)</script>",
            "2026-01-31",
            "2026-01-31 09:30:00",
            "09:30:00",
        ],
        [str(MAX_SAFE_INTEGER + 2), "NaN", False, "=1+1", None, "2026-01-31 09:30:00.000250", None],
        [None, "Infinity", None, None, "1999-12-31", None, "23:59:59"],
    ]


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, None),
        (True, True),
        (0, 0),
        (MAX_SAFE_INTEGER, MAX_SAFE_INTEGER),
        (-MAX_SAFE_INTEGER - 1, str(-MAX_SAFE_INTEGER - 1)),
        (-math.inf, "-Infinity"),
        (0.1, 0.1),
        ("text", "text"),
    ],
)
def test_to_json_cell(value: object, expected: object) -> None:
    assert to_json_cell(value) == expected


def test_reads_do_not_change_stored_data(client: TestClient, app: FastAPI) -> None:
    imported = import_csv(client)
    dataset_id, version_id = imported["dataset"]["id"], imported["version"]["id"]
    with session_of(app) as session:
        table = session.get(DatasetVersion, version_id).physical_table  # type: ignore[union-attr]
    before = app.state.analytics_store.read_frame(table)

    for _ in range(3):
        client.get("/api/v1/datasets")
        client.get(f"/api/v1/datasets/{dataset_id}")
        client.get(f"/api/v1/datasets/{dataset_id}/versions/{version_id}/schema")
        client.get(f"/api/v1/datasets/{dataset_id}/versions/{version_id}/preview")

    assert app.state.analytics_store.read_frame(table).equals(before)
    assert app.state.analytics_store.list_tables() == [table]


def test_reads_work_after_restart(settings: Settings) -> None:
    with TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS) as client:
        imported = import_csv(client)

    with TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS) as client:
        listing = client.get("/api/v1/datasets").json()
        assert [item["id"] for item in listing["items"]] == [imported["dataset"]["id"]]
        preview = client.get(
            f"/api/v1/datasets/{imported['dataset']['id']}"
            f"/versions/{imported['version']['id']}/preview"
        ).json()
        assert preview["rows"][0] == [1, "사과", 1200]


# --- limits -----------------------------------------------------------------


def test_limits_endpoint_reports_enforced_values(tmp_path: Path) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", max_upload_bytes=1234, preview_max_rows=7)
    with TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS) as client:
        body = client.get("/api/v1/settings/limits").json()

    assert body == {
        "pipeline_timeout_seconds": 600.0,
        "pipeline_max_join_rows": 10_000_000,
        "max_upload_bytes": 1234,
        "max_parquet_upload_bytes": 100 * 1024 * 1024,
        "allowed_extensions": ["csv", "json", "jsonl", "ndjson", "parquet", "xlsx"],
        "csv_encodings": ["utf-8", "cp949"],
        "max_import_rows": 5_000_000,
        "max_import_columns": 1000,
        "import_timeout_seconds": 240.0,
        "import_max_concurrent": 1,
        "preview_max_rows": 7,
        "default_page_size": 50,
        "api_max_rows": 1000,
        "sql_default_rows": 200,
        "sql_max_rows": 1000,
        "sql_timeout_seconds": 15.0,
        "sql_memory_limit_mb": 512,
        "sql_max_concurrent": 2,
        "quality_timeout_seconds": 60.0,
        "export_timeout_seconds": 120.0,
        "max_export_bytes": 2048 * 1024 * 1024,
        "sql_export_max_rows": 1_000_000,
    }
    assert str(tmp_path) not in str(body)
