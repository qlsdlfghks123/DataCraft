"""Import flow: published immutable versions, compensation and restart."""

from __future__ import annotations

import polars as pl
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.analytics_store import AnalyticsStore
from app.db.models import (
    AuditEvent,
    Dataset,
    DatasetVersion,
    FileAsset,
    Job,
    VersionStatus,
)
from app.db.types import new_id, new_physical_table_name
from app.main import create_app
from app.schemas.common import ErrorResponse
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN

IMPORT_URL = "/api/v1/datasets/import"
SALES_CSV = "id,name,amount\n1,사과,1200\n2,배,\n3,감,900\n".encode()


def do_import(
    client: TestClient,
    content: bytes = SALES_CSV,
    filename: str = "sales.csv",
    **fields: str,
) -> Response:
    return client.post(
        # Most tests import the same small file repeatedly; the duplicate policy
        # has its own tests in test_reliability.py.
        IMPORT_URL,
        files={"file": (filename, content, "text/csv")},
        data={"duplicate": "allow", **fields},
    )


def boot(settings: Settings) -> TestClient:
    return TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS)


def store_of(app: FastAPI) -> AnalyticsStore:
    store: AnalyticsStore = app.state.analytics_store
    return store


def session_of(app: FastAPI) -> Session:
    session: Session = app.state.session_factory()
    return session


def uploaded_files(settings: Settings) -> list[str]:
    uploads = settings.storage_dir / "uploads"
    return sorted(p.name for p in uploads.rglob("*") if p.is_file())


def assert_nothing_published(app: FastAPI, settings: Settings) -> None:
    with session_of(app) as session:
        assert session.execute(select(Dataset)).scalars().all() == []
        assert session.execute(select(DatasetVersion)).scalars().all() == []
        assert session.execute(select(FileAsset)).scalars().all() == []
    assert store_of(app).list_tables() == []
    assert uploaded_files(settings) == []


# --- publishing -------------------------------------------------------------


def test_import_publishes_a_ready_version(client: TestClient, app: FastAPI) -> None:
    response = do_import(client)

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["dataset"]["name"] == "sales"
    version = body["version"]
    assert (version["version_number"], version["row_count"], version["column_count"]) == (1, 3, 3)
    assert [(c["name"], c["type"], c["null_count"]) for c in version["columns"]] == [
        ("id", "integer", 0),
        ("name", "string", 0),
        ("amount", "integer", 1),
    ]
    assert version["source"] == {"format": "csv", "encoding": "utf-8", "delimiter": ","}
    assert version["source_file"]["id"] == body["file"]["id"]
    assert len(version["content_sha256"]) == 64
    # Internal names and paths never appear in the response.
    assert "ds_" not in response.text
    assert "physical_table" not in response.text
    assert "uploads" not in response.text

    with session_of(app) as session:
        row = session.get(DatasetVersion, version["id"])
        assert row is not None
        assert row.status == VersionStatus.READY.value
        job = session.get(Job, body["job_id"])
        assert job is not None
        assert (job.kind, job.status, job.progress) == ("import", "succeeded", 100)
        assert job.result_json == {"dataset_id": body["dataset"]["id"], "version_id": row.id}
        events = session.execute(select(AuditEvent.event_type)).scalars().all()
        assert events == ["file.uploaded", "dataset.version_published"]
        table = row.physical_table

    store = store_of(app)
    assert store.list_tables() == [table]
    assert store.fetch_page(table, offset=0, limit=10) == [
        (1, "사과", 1200),
        (2, "배", None),
        (3, "감", 900),
    ]


def test_same_content_gets_the_same_digest_in_separate_tables(
    client: TestClient, app: FastAPI
) -> None:
    first = do_import(client).json()
    second = do_import(client).json()
    # Same table, different file format and column order of bytes on disk.
    as_json = client.post(
        IMPORT_URL,
        files={
            "file": (
                "sales.json",
                b'[{"id":1,"name":"\xec\x82\xac\xea\xb3\xbc","amount":1200},'
                b'{"id":2,"name":"\xeb\xb0\xb0","amount":null},'
                b'{"id":3,"name":"\xea\xb0\x90","amount":900}]',
                "application/json",
            )
        },
    ).json()
    changed = do_import(client, SALES_CSV.replace(b"900", b"901")).json()

    assert first["version"]["content_sha256"] == second["version"]["content_sha256"]
    assert first["version"]["content_sha256"] == as_json["version"]["content_sha256"]
    assert first["version"]["content_sha256"] != changed["version"]["content_sha256"]
    assert first["version"]["id"] != second["version"]["id"]
    assert len(store_of(app).list_tables()) == 4


def test_default_names_are_made_unique(client: TestClient) -> None:
    names = [do_import(client).json()["dataset"]["name"] for _ in range(3)]

    assert names == ["sales", "sales (2)", "sales (3)"]


def test_explicit_name_is_used_and_must_be_unique(client: TestClient, app: FastAPI) -> None:
    first = do_import(client, name="  2026 매출  ")
    assert first.json()["dataset"]["name"] == "2026 매출"

    duplicate = do_import(client, name="2026 매출")

    assert duplicate.status_code == 409
    assert ErrorResponse.model_validate(duplicate.json()).error.code == "CONFLICT"
    assert len(store_of(app).list_tables()) == 1
    with session_of(app) as session:
        assert len(session.execute(select(FileAsset)).scalars().all()) == 1


@pytest.mark.parametrize(
    ("fields", "field"),
    [
        ({"name": "   "}, "name"),
        ({"name": "x" * 201}, "name"),
        ({"name": "bad\x00name"}, "name"),
        ({"name": "rtl‮name"}, "name"),
        ({"encoding": "latin-1"}, "encoding"),
        ({"dataset_id": "not-a-uuid"}, "dataset_id"),
        ({"dataset_id": "../../etc"}, "dataset_id"),
    ],
)
def test_invalid_options_are_rejected_before_anything_is_stored(
    client: TestClient, app: FastAPI, settings: Settings, fields: dict[str, str], field: str
) -> None:
    response = do_import(client, SALES_CSV, "sales.csv", **fields)

    assert response.status_code == 422, response.text
    error = ErrorResponse.model_validate(response.json()).error
    assert error.code == "VALIDATION_ERROR"
    assert [d.field for d in error.details] == [field]
    assert_nothing_published(app, settings)
    assert list((settings.storage_dir / "uploads" / ".staging").iterdir()) == []


def test_cp949_encoding_option(client: TestClient) -> None:
    content = "이름,금액\n홍길동,1000\n".encode("cp949")

    assert do_import(client, content, "kr.csv").status_code == 400
    response = do_import(client, content, "kr.csv", encoding="cp949")

    assert response.status_code == 201
    assert [c["name"] for c in response.json()["version"]["columns"]] == ["이름", "금액"]


# --- versions ---------------------------------------------------------------


def test_new_upload_becomes_next_version_and_old_version_is_untouched(
    client: TestClient, app: FastAPI
) -> None:
    first = do_import(client).json()
    dataset_id = first["dataset"]["id"]
    with session_of(app) as session:
        v1 = session.get(DatasetVersion, first["version"]["id"])
        assert v1 is not None
        v1_table = v1.physical_table
        v1_snapshot = (v1.row_count, v1.content_sha256, v1.schema_json, v1.created_at)
    v1_rows = store_of(app).fetch_page(v1_table, offset=0, limit=10)

    second = do_import(client, b"id,name,amount\n9,new,1\n", dataset_id=dataset_id)

    assert second.status_code == 201, second.text
    assert second.json()["dataset"]["id"] == dataset_id
    assert second.json()["version"]["version_number"] == 2
    with session_of(app) as session:
        v1 = session.get(DatasetVersion, first["version"]["id"])
        v2 = session.get(DatasetVersion, second.json()["version"]["id"])
        assert v1 is not None
        assert v2 is not None
        assert (v1.row_count, v1.content_sha256, v1.schema_json, v1.created_at) == v1_snapshot
        assert v2.physical_table != v1_table
        assert len(session.execute(select(Dataset)).scalars().all()) == 1
    assert store_of(app).fetch_page(v1_table, offset=0, limit=10) == v1_rows


def test_new_version_for_unknown_dataset_is_rejected(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    response = do_import(client, dataset_id=new_id())

    assert response.status_code == 404
    assert_nothing_published(app, settings)


def test_name_cannot_be_combined_with_dataset_id(client: TestClient, app: FastAPI) -> None:
    dataset_id = do_import(client).json()["dataset"]["id"]

    response = do_import(client, dataset_id=dataset_id, name="renamed")

    assert response.status_code == 422
    assert len(store_of(app).list_tables()) == 1


# --- failures leave nothing published ---------------------------------------


def test_unparseable_file_publishes_nothing_and_records_a_failed_job(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    response = do_import(client, b"a,b\n1,2,3\n", "ragged.csv")

    assert response.status_code == 400
    assert_nothing_published(app, settings)
    with session_of(app) as session:
        (job,) = session.execute(select(Job)).scalars().all()
        assert (job.status, job.error_code) == ("failed", "INVALID_FORMAT")
        assert job.error_message
        assert str(settings.storage_dir) not in job.error_message


def test_load_failure_is_compensated(
    app: FastAPI, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    def failing_create(self: AnalyticsStore, *args: object, **kwargs: object) -> int:
        raise RuntimeError("simulated DuckDB failure")

    with TestClient(
        app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS, raise_server_exceptions=False
    ) as client:
        monkeypatch.setattr(AnalyticsStore, "create_table", failing_create)
        response = do_import(client)
        monkeypatch.undo()

        assert response.status_code == 500
        assert_nothing_published(app, settings)
        with session_of(app) as session:
            (job,) = session.execute(select(Job)).scalars().all()
            assert (job.status, job.error_code) == ("failed", "INTERNAL_ERROR")
        # The app keeps working after the failure.
        assert do_import(client).status_code == 201


def test_publish_failure_drops_the_loaded_table(
    app: FastAPI, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DuckDB committed but SQLite could not publish: the table must not stay."""
    original_create = AnalyticsStore.create_table
    original_commit = Session.commit
    state = {"armed": False, "fired": False}

    def create_then_arm(self: AnalyticsStore, *args: object, **kwargs: object) -> int:
        rows = original_create(self, *args, **kwargs)  # type: ignore[arg-type]
        state["armed"] = True
        return rows

    def commit_failing_once(self: Session) -> None:
        if state["armed"] and not state["fired"]:
            state["fired"] = True
            raise RuntimeError("simulated catalog failure during publish")
        original_commit(self)

    with TestClient(
        app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS, raise_server_exceptions=False
    ) as client:
        monkeypatch.setattr(AnalyticsStore, "create_table", create_then_arm)
        monkeypatch.setattr(Session, "commit", commit_failing_once)
        response = do_import(client)
        monkeypatch.undo()

        assert response.status_code == 500
        assert state["fired"]
        assert_nothing_published(app, settings)


def test_failed_new_version_keeps_the_existing_dataset(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    def failing_create(self: AnalyticsStore, *args: object, **kwargs: object) -> int:
        raise RuntimeError("simulated DuckDB failure")

    with TestClient(
        app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS, raise_server_exceptions=False
    ) as client:
        first = do_import(client).json()
        monkeypatch.setattr(AnalyticsStore, "create_table", failing_create)
        response = do_import(client, dataset_id=first["dataset"]["id"])
        monkeypatch.undo()

        assert response.status_code == 500
        with session_of(app) as session:
            versions = session.execute(select(DatasetVersion)).scalars().all()
            assert [(v.version_number, v.status) for v in versions] == [(1, "ready")]
            assert len(session.execute(select(Dataset)).scalars().all()) == 1
            assert len(session.execute(select(FileAsset)).scalars().all()) == 1
        assert len(store_of(app).list_tables()) == 1
        # The failed attempt did not burn version number 2.
        retry = do_import(client, dataset_id=first["dataset"]["id"])
        assert retry.json()["version"]["version_number"] == 2


# --- restart and reconciliation ---------------------------------------------


def test_published_data_survives_restart(settings: Settings) -> None:
    with boot(settings) as client:
        body = do_import(client).json()

    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        with session_of(app) as session:
            version = session.get(DatasetVersion, body["version"]["id"])
            assert version is not None
            assert version.status == "ready"
            table = version.physical_table
        assert store_of(app).count_rows(table) == 3
        assert (
            store_of(app)
            .read_frame(table)
            .equals(
                pl.DataFrame(
                    {"id": [1, 2, 3], "name": ["사과", "배", "감"], "amount": [1200, None, 900]}
                )
            )
        )
        assert client.get("/api/v1/health").json()["checks"]["analytics"] == "ok"


def test_startup_removes_versions_that_were_never_published(settings: Settings) -> None:
    """Simulates a crash after the DuckDB load but before the SQLite publish."""
    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        published = do_import(client).json()
        with session_of(app) as session:
            published_table = session.get(DatasetVersion, published["version"]["id"]).physical_table  # type: ignore[union-attr]

            # A second import that "crashed": file stored, pending row, table loaded.
            stale_file = FileAsset(
                id=new_id(),
                display_name="crashed.csv",
                stored_path="",
                sha256="a" * 64,
                size_bytes=4,
                format="csv",
            )
            stale_file.stored_path = settings.storage.upload_relative_path(stale_file.id, "csv")
            stale_path = settings.storage.resolve(stale_file.stored_path)
            stale_path.parent.mkdir(parents=True)
            stale_path.write_bytes(b"a\n1\n")
            crashed_dataset = Dataset(id=new_id(), name="crashed")
            session.add_all([stale_file, crashed_dataset])
            session.flush()
            pending_table = new_physical_table_name()
            session.add(
                DatasetVersion(
                    dataset_id=crashed_dataset.id,
                    version_number=1,
                    physical_table=pending_table,
                    source_file_id=stale_file.id,
                )
            )
            # A pending second version of the published dataset as well.
            pending_v2_table = new_physical_table_name()
            session.add(
                DatasetVersion(
                    dataset_id=published["dataset"]["id"],
                    version_number=2,
                    physical_table=pending_v2_table,
                )
            )
            session.commit()
        store_of(app).create_table(pending_table, pl.DataFrame({"a": [1]}), [("a", "integer")])

    with boot(settings) as client:
        app = client.app  # type: ignore[assignment]
        with session_of(app) as session:
            datasets = session.execute(select(Dataset.name)).scalars().all()
            versions = session.execute(select(DatasetVersion)).scalars().all()
            files = session.execute(select(FileAsset.display_name)).scalars().all()
        assert datasets == ["sales"]
        assert [(v.version_number, v.status) for v in versions] == [(1, "ready")]
        assert files == ["sales.csv"]
        assert store_of(app).list_tables() == [published_table]
        assert not stale_path.exists()
        assert not stale_path.parent.exists()
        assert store_of(app).count_rows(published_table) == 3


def test_startup_reports_but_never_deletes_unknown_tables(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    unknown = new_physical_table_name()
    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        store_of(app).create_table(unknown, pl.DataFrame({"a": [1, 2]}), [("a", "integer")])

    with boot(settings) as client:
        app = client.app  # type: ignore[assignment]
        assert store_of(app).list_tables() == [unknown]
        assert store_of(app).count_rows(unknown) == 2
    records = [r for r in caplog.records if r.name == "datacraft.recovery"]
    assert any(r.__dict__.get("unknown_tables") == 1 for r in records)
