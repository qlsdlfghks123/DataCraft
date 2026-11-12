"""Duplicate policy, job state, limits and consistency reporting."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select

from app.core.config import Settings
from app.db.models import Dataset, DatasetVersion, FileAsset, Job, JobStatus
from app.db.types import new_id, utcnow
from app.main import create_app
from app.schemas.common import ErrorResponse
from app.services import imports
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN

IMPORT_URL = "/api/v1/datasets/import"
SALES_CSV = b"id,name,amount\n1,a,1200\n2,b,\n3,c,900\n"
OTHER_CSV = b"id,name,amount\n9,z,1\n"
SALES_JSON = (
    b'[{"id":1,"name":"a","amount":1200},{"id":2,"name":"b","amount":null},'
    b'{"id":3,"name":"c","amount":900}]'
)
JOB_KEYS = {
    "id",
    "kind",
    "status",
    "progress",
    "error_code",
    "error_message",
    "result",
    "created_at",
    "updated_at",
}


def post(
    client: TestClient,
    content: bytes = SALES_CSV,
    filename: str = "sales.csv",
    content_type: str = "text/csv",
    **fields: str,
) -> Response:
    """Import with the server's default options (duplicates are refused)."""
    return client.post(
        IMPORT_URL, files={"file": (filename, content, content_type)}, data=fields or None
    )


def boot(settings: Settings) -> TestClient:
    return TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS)


def counts(app: FastAPI) -> dict[str, int]:
    with app.state.session_factory() as session:
        return {
            "datasets": len(session.execute(select(Dataset)).scalars().all()),
            "versions": len(session.execute(select(DatasetVersion)).scalars().all()),
            "files": len(session.execute(select(FileAsset)).scalars().all()),
            "tables": len(app.state.analytics_store.list_tables()),
        }


def stored_upload_count(settings: Settings) -> int:
    return sum(1 for p in (settings.storage_dir / "uploads").rglob("*") if p.is_file())


def assert_duplicate(response: Response, dataset_id: str, version_id: str) -> None:
    assert response.status_code == 409, response.text
    error = ErrorResponse.model_validate(response.json()).error
    assert error.code == "DUPLICATE_DATA"
    assert {d.field: d.message for d in error.details} == {
        "existing_dataset_id": dataset_id,
        "existing_version_id": version_id,
    }


# --- duplicate uploads ------------------------------------------------------


def test_importing_the_same_file_again_is_refused(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    first = post(client).json()

    second = post(client, filename="renamed-copy.csv")

    assert_duplicate(second, first["dataset"]["id"], first["version"]["id"])
    assert "sales" in second.json()["error"]["message"]
    assert counts(app) == {"datasets": 1, "versions": 1, "files": 1, "tables": 1}
    assert stored_upload_count(settings) == 1


def test_retrying_an_import_is_idempotent(client: TestClient, app: FastAPI) -> None:
    statuses = [post(client).status_code for _ in range(5)]

    assert statuses == [201, 409, 409, 409, 409]
    assert counts(app) == {"datasets": 1, "versions": 1, "files": 1, "tables": 1}
    assert client.get("/api/v1/datasets").json()["total"] == 1


def test_duplicate_can_be_kept_on_request(client: TestClient, app: FastAPI) -> None:
    post(client)

    copy = post(client, duplicate="allow")

    assert copy.status_code == 201
    assert copy.json()["dataset"]["name"] == "sales (2)"
    assert counts(app) == {"datasets": 2, "versions": 2, "files": 2, "tables": 2}


def test_archived_dataset_does_not_block_a_new_import(client: TestClient, app: FastAPI) -> None:
    first = post(client).json()
    with app.state.session_factory() as session:
        session.get(Dataset, first["dataset"]["id"]).archived_at = utcnow()
        session.commit()

    assert post(client).status_code == 201


def test_different_content_is_not_a_duplicate(client: TestClient) -> None:
    assert post(client).status_code == 201
    assert post(client, OTHER_CSV).status_code == 201


def test_new_version_identical_to_latest_file_is_refused(client: TestClient, app: FastAPI) -> None:
    first = post(client).json()
    dataset_id = first["dataset"]["id"]

    again = post(client, dataset_id=dataset_id)

    assert_duplicate(again, dataset_id, first["version"]["id"])
    assert counts(app) == {"datasets": 1, "versions": 1, "files": 1, "tables": 1}


def test_new_version_with_same_data_in_another_format_is_refused(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    first = post(client).json()
    dataset_id = first["dataset"]["id"]

    as_json = post(client, SALES_JSON, "sales.json", "application/json", dataset_id=dataset_id)

    assert_duplicate(as_json, dataset_id, first["version"]["id"])
    assert counts(app) == {"datasets": 1, "versions": 1, "files": 1, "tables": 1}
    assert stored_upload_count(settings) == 1
    with app.state.session_factory() as session:
        failed = session.execute(select(Job).where(Job.status == "failed")).scalars().all()
    assert [job.error_code for job in failed] == ["DUPLICATE_DATA"]


def test_restoring_an_older_versions_content_is_allowed(client: TestClient) -> None:
    dataset_id = post(client).json()["dataset"]["id"]
    assert post(client, OTHER_CSV, dataset_id=dataset_id).json()["version"]["version_number"] == 2

    restored = post(client, dataset_id=dataset_id)

    assert restored.status_code == 201
    assert restored.json()["version"]["version_number"] == 3


def test_forced_duplicate_version(client: TestClient) -> None:
    dataset_id = post(client).json()["dataset"]["id"]

    forced = post(client, dataset_id=dataset_id, duplicate="allow")

    assert forced.status_code == 201
    assert forced.json()["version"]["version_number"] == 2


@pytest.mark.parametrize("value", ["yes", "", "overwrite", "ALLOW "])
def test_duplicate_option_is_validated(client: TestClient, app: FastAPI, value: str) -> None:
    response = post(client, duplicate=value)

    if value.strip().lower() == "allow":
        assert response.status_code == 201
        return
    assert response.status_code == 422
    assert [d.field for d in ErrorResponse.model_validate(response.json()).error.details] == [
        "duplicate"
    ]
    assert counts(app) == {"datasets": 0, "versions": 0, "files": 0, "tables": 0}


# --- concurrent name conflict -----------------------------------------------


def test_losing_a_name_race_is_a_conflict_without_leftovers(
    client: TestClient, app: FastAPI, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert post(client, name="report").status_code == 201
    # Simulate two imports that both saw the name as free.
    monkeypatch.setattr(imports, "_name_in_use", lambda session, name: False)

    loser = post(client, OTHER_CSV, name="report")

    assert loser.status_code == 409
    assert ErrorResponse.model_validate(loser.json()).error.code == "CONFLICT"
    assert counts(app) == {"datasets": 1, "versions": 1, "files": 1, "tables": 1}
    assert stored_upload_count(settings) == 1


# --- limits through the API -------------------------------------------------


@pytest.fixture
def tight(tmp_path: Path) -> Iterator[tuple[TestClient, FastAPI]]:
    settings = Settings(storage_dir=tmp_path / "storage", max_import_rows=2, max_import_columns=2)
    app = create_app(settings)
    with TestClient(app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS) as client:
        yield client, app


@pytest.mark.parametrize(
    "content",
    [b"a,b\n1,2\n3,4\n5,6\n", b"a,b,c\n1,2,3\n"],
    ids=["too-many-rows", "too-many-columns"],
)
def test_shape_limits_are_enforced(tight: tuple[TestClient, FastAPI], content: bytes) -> None:
    client, app = tight

    response = post(client, content)

    assert response.status_code == 413
    assert ErrorResponse.model_validate(response.json()).error.code == "RESOURCE_LIMIT"
    assert counts(app) == {"datasets": 0, "versions": 0, "files": 0, "tables": 0}
    with app.state.session_factory() as session:
        (job,) = session.execute(select(Job)).scalars().all()
    assert (job.status, job.error_code) == ("failed", "RESOURCE_LIMIT")


def test_table_at_the_shape_limit_is_accepted(tight: tuple[TestClient, FastAPI]) -> None:
    client, _app = tight

    assert post(client, b"a,b\n1,2\n3,4\n").status_code == 201


# --- jobs -------------------------------------------------------------------


def test_job_endpoints_contract(client: TestClient) -> None:
    ok = post(client).json()
    failed = post(client, b"a,b\n1,2,3\n", "ragged.csv")
    assert failed.status_code == 400

    listing = client.get("/api/v1/jobs").json()

    assert (listing["total"], listing["offset"], listing["limit"]) == (2, 0, 50)
    newest, oldest = listing["items"]
    assert set(newest) == set(oldest) == JOB_KEYS
    assert (oldest["id"], oldest["kind"], oldest["status"], oldest["progress"]) == (
        ok["job_id"],
        "import",
        "succeeded",
        100,
    )
    assert oldest["result"] == {
        "dataset_id": ok["dataset"]["id"],
        "version_id": ok["version"]["id"],
    }
    assert (newest["status"], newest["error_code"], newest["result"]) == (
        "failed",
        "INVALID_FORMAT",
        None,
    )
    assert newest["error_message"]

    assert client.get(f"/api/v1/jobs/{ok['job_id']}").json() == oldest
    assert client.get("/api/v1/jobs", params={"limit": 1}).json()["items"] == [newest]


def test_job_errors_never_contain_internal_details(
    app: FastAPI, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    def explode(*args: object, **kwargs: object) -> None:
        raise RuntimeError(f"cannot write {settings.storage_dir} ds_secret_table")

    with TestClient(
        app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS, raise_server_exceptions=False
    ) as client:
        monkeypatch.setattr(imports, "parse_file", explode)
        assert post(client).status_code == 500
        monkeypatch.undo()

        (job,) = client.get("/api/v1/jobs").json()["items"]

    assert (job["status"], job["error_code"]) == ("failed", "INTERNAL_ERROR")
    for leaked in (str(settings.storage_dir), "ds_secret_table", "RuntimeError", "Traceback"):
        assert leaked not in str(job)


def test_unknown_and_malformed_job_ids(client: TestClient) -> None:
    assert client.get(f"/api/v1/jobs/{new_id()}").status_code == 404
    assert client.get("/api/v1/jobs/not-a-uuid").status_code == 422
    assert client.get("/api/v1/jobs", params={"offset": -1}).status_code == 422


def test_startup_interrupts_unfinished_jobs_only(settings: Settings) -> None:
    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        with app.state.session_factory() as session:
            session.add_all(
                [
                    Job(id=new_id(), kind="import", status=JobStatus.RUNNING.value, progress=40),
                    Job(id=new_id(), kind="import", status=JobStatus.QUEUED.value),
                    Job(id=new_id(), kind="import", status=JobStatus.SUCCEEDED.value, progress=100),
                    Job(
                        id=new_id(),
                        kind="import",
                        status=JobStatus.FAILED.value,
                        error_code="INVALID_FORMAT",
                        error_message="x",
                    ),
                    Job(id=new_id(), kind="import", status=JobStatus.CANCELLED.value),
                ]
            )
            session.commit()

    with boot(settings) as client:
        jobs = client.get("/api/v1/jobs").json()["items"]

    by_status: dict[str, list[dict[str, object]]] = {}
    for job in jobs:
        by_status.setdefault(str(job["status"]), []).append(job)
    assert {status: len(items) for status, items in by_status.items()} == {
        "interrupted": 2,
        "succeeded": 1,
        "failed": 1,
        "cancelled": 1,
    }
    assert all(job["error_code"] == "INTERRUPTED" for job in by_status["interrupted"])
    assert all(job["error_message"] for job in by_status["interrupted"])
    assert by_status["failed"][0]["error_code"] == "INVALID_FORMAT"
    assert by_status["succeeded"][0]["error_code"] is None

    # A further restart changes nothing more.
    with boot(settings) as client:
        again = client.get("/api/v1/jobs").json()["items"]
    assert [(j["id"], j["status"]) for j in again] == [(j["id"], j["status"]) for j in jobs]


# --- consistency reporting --------------------------------------------------


def test_lost_table_is_reported_and_fails_safely(settings: Settings) -> None:
    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        imported = post(client).json()
        with app.state.session_factory() as session:
            table = session.get(DatasetVersion, imported["version"]["id"]).physical_table
        # Remove the data behind the catalog's back.
        app.state.analytics_store.drop_table(table)

    with TestClient(
        create_app(settings),
        base_url=WEB_ORIGIN,
        headers=BROWSER_HEADERS,
        raise_server_exceptions=False,
    ) as client:
        health = client.get("/api/v1/health").json()
        assert health["status"] == "degraded"
        assert health["checks"]["consistency"] == "unavailable"

        # The catalog entry is kept (never deleted automatically) and reads fail cleanly.
        assert client.get("/api/v1/datasets").json()["total"] == 1
        preview = client.get(
            f"/api/v1/datasets/{imported['dataset']['id']}"
            f"/versions/{imported['version']['id']}/preview"
        )
        assert preview.status_code == 500
        assert ErrorResponse.model_validate(preview.json()).error.code == "INTERNAL_ERROR"
        assert table not in preview.text
        assert str(settings.storage_dir) not in preview.text
