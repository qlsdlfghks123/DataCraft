"""Crash recovery: a process killed mid-import or mid-run must not corrupt or strand anything.

Each test runs an import or a pipeline run in a real child process that
terminates abruptly at a specific step, then boots the application again on
the same storage.
"""

from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.config import Settings
from app.db.models import Dataset, DatasetVersion, FileAsset, Job, PipelineRun
from app.main import create_app
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN
from tests.crash_helper import CRASH_EXIT_CODE
from tests.crash_run_helper import OUTPUT_NAME

API_ROOT = Path(__file__).resolve().parents[1]
MID_IMPORT_POINTS = ["after_file_stored", "after_pending_version", "after_table_loaded"]
MID_RUN_POINTS = ["while_queued", "while_computing", "after_pending_version", "after_table_loaded"]


def run_child(storage_dir: Path, crash_point: str, file_name: str) -> int:
    completed = subprocess.run(  # noqa: S603 - fixed interpreter and module, test-only
        [sys.executable, "-m", "tests.crash_helper", str(storage_dir), crash_point, file_name],
        cwd=API_ROOT,
        capture_output=True,
        timeout=120,
        check=False,
    )
    return completed.returncode


def run_pipeline_child(storage_dir: Path, crash_point: str) -> int:
    completed = subprocess.run(  # noqa: S603 - fixed interpreter and module, test-only
        [sys.executable, "-m", "tests.crash_run_helper", str(storage_dir), crash_point],
        cwd=API_ROOT,
        capture_output=True,
        timeout=180,
        check=False,
    )
    return completed.returncode


def boot(settings: Settings) -> TestClient:
    return TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS)


def uploaded_files(settings: Settings) -> list[Path]:
    return sorted(p for p in (settings.storage_dir / "uploads").rglob("*") if p.is_file())


@pytest.mark.parametrize("crash_point", MID_IMPORT_POINTS)
def test_crash_mid_import_leaves_published_data_intact(
    settings: Settings, crash_point: str
) -> None:
    assert run_child(settings.storage_dir, "none", "kept.csv") == 0
    assert run_child(settings.storage_dir, crash_point, "crashed.csv") == CRASH_EXIT_CODE

    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]

        # The service is healthy and both stores agree.
        health = client.get("/api/v1/health").json()
        assert health["status"] == "ok"
        assert health["checks"]["consistency"] == "ok"

        with app.state.session_factory() as session:
            datasets = session.execute(select(Dataset.name)).scalars().all()
            versions = session.execute(select(DatasetVersion)).scalars().all()
            files = session.execute(select(FileAsset.display_name)).scalars().all()
            jobs = session.execute(select(Job).order_by(Job.created_at)).scalars().all()

        # Only the import that completed is visible; nothing is half-published.
        assert datasets == ["kept"]
        assert [(v.version_number, v.status) for v in versions] == [(1, "ready")]
        assert files == ["kept.csv"]
        assert app.state.analytics_store.list_tables() == [versions[0].physical_table]
        assert [p.parent.name for p in uploaded_files(settings)] == [versions[0].source_file_id]

        # No job is left running forever.
        assert [(j.status, j.error_code) for j in jobs] == [
            ("succeeded", None),
            ("interrupted", "INTERRUPTED"),
        ]

        # The published data is readable and unchanged.
        listing = client.get("/api/v1/datasets").json()
        dataset_id = listing["items"][0]["id"]
        version_id = listing["items"][0]["latest_version"]["id"]
        preview = client.get(f"/api/v1/datasets/{dataset_id}/versions/{version_id}/preview").json()
        assert preview["rows"] == [[1, "kept.csv"], [2, "b"]]

        # The interrupted import can simply be repeated.
        retry = client.post(
            "/api/v1/datasets/import",
            files={"file": ("crashed.csv", b"id,name\n1,crashed.csv\n2,b\n", "text/csv")},
        )
        assert retry.status_code == 201, retry.text
        assert retry.json()["dataset"]["name"] == "crashed"


def test_crash_during_upload_leaves_no_partial_file(settings: Settings) -> None:
    assert run_child(settings.storage_dir, "during_upload", "partial.csv") == CRASH_EXIT_CODE
    staging = settings.storage_dir / "uploads" / ".staging"
    assert len(list(staging.iterdir())) == 1  # the kill really left a partial upload

    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        assert list(staging.iterdir()) == []
        assert uploaded_files(settings) == []
        with app.state.session_factory() as session:
            assert session.execute(select(Dataset)).scalars().all() == []
            assert session.execute(select(Job)).scalars().all() == []
        assert app.state.analytics_store.list_tables() == []
        assert client.get("/api/v1/health").json()["status"] == "ok"


def test_repeated_crashes_do_not_accumulate_leftovers(settings: Settings) -> None:
    for attempt in range(3):
        point = MID_IMPORT_POINTS[attempt % len(MID_IMPORT_POINTS)]
        assert run_child(settings.storage_dir, point, f"try{attempt}.csv") == CRASH_EXIT_CODE

    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        with app.state.session_factory() as session:
            assert session.execute(select(Dataset)).scalars().all() == []
            assert session.execute(select(DatasetVersion)).scalars().all() == []
            assert session.execute(select(FileAsset)).scalars().all() == []
            statuses = session.execute(select(Job.status)).scalars().all()
        assert statuses == ["interrupted"] * 3
        assert app.state.analytics_store.list_tables() == []
        assert uploaded_files(settings) == []
        assert client.get("/api/v1/datasets").json()["total"] == 0


# --- pipeline runs ----------------------------------------------------------


def wait_for_run(client: TestClient, run_id: str) -> dict[str, object]:
    for _ in range(3000):
        body: dict[str, object] = client.get(f"/api/v1/pipeline-runs/{run_id}").json()
        if body["status"] not in {"queued", "running"}:
            return body
        time.sleep(0.02)
    raise AssertionError("run did not finish")


@pytest.mark.parametrize("crash_point", MID_RUN_POINTS)
def test_crash_mid_run_leaves_inputs_intact_and_the_run_can_be_retried(
    settings: Settings, crash_point: str
) -> None:
    assert run_pipeline_child(settings.storage_dir, crash_point) == CRASH_EXIT_CODE

    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]

        health = client.get("/api/v1/health").json()
        assert health["status"] == "ok"
        assert health["checks"]["consistency"] == "ok"

        # Only the two inputs exist: no half-written result is visible or stored.
        with app.state.session_factory() as session:
            names = session.execute(select(Dataset.name).order_by(Dataset.name)).scalars().all()
            versions = session.execute(select(DatasetVersion)).scalars().all()
            runs = session.execute(select(PipelineRun)).scalars().all()
        assert names == ["orders", "products"]
        assert [version.status for version in versions] == ["ready", "ready"]
        assert sorted(app.state.analytics_store.list_tables()) == sorted(
            version.physical_table for version in versions
        )

        # The run is not left queued or running forever.
        assert [(run.status, run.error_code, run.output_version_id) for run in runs] == [
            ("interrupted", "INTERRUPTED", None)
        ]
        assert runs[0].ended_at is not None

        # The inputs are readable and unchanged.
        listing = {item["name"]: item for item in client.get("/api/v1/datasets").json()["items"]}
        orders = listing["orders"]
        preview = client.get(
            f"/api/v1/datasets/{orders['id']}/versions/{orders['latest_version']['id']}/preview"
        ).json()
        assert preview["rows"] == [[1, 10, 2], [2, 20, 1], [3, 20, 5], [4, None, 3]]

        # The interrupted run can be retried and now completes.
        retry = client.post(f"/api/v1/pipeline-runs/{runs[0].id}/retry")
        assert retry.status_code == 202, retry.text
        finished = wait_for_run(client, retry.json()["id"])
        assert (finished["status"], finished["row_count"], finished["retry_of"]) == (
            "succeeded",
            3,
            runs[0].id,
        )
        result = client.get(
            f"/api/v1/datasets/{finished['output_dataset_id']}"
            f"/versions/{finished['output_version_id']}/preview"
        ).json()
        assert result["rows"] == [[1, 10, 2, "공책"], [2, 20, 1, "펜"], [3, 20, 5, "펜"]]
        assert client.get(f"/api/v1/datasets/{finished['output_dataset_id']}").json()["name"] == (
            OUTPUT_NAME
        )


def test_repeated_run_crashes_do_not_accumulate_leftovers(settings: Settings) -> None:
    for crash_point in MID_RUN_POINTS:
        assert run_pipeline_child(settings.storage_dir, crash_point) == CRASH_EXIT_CODE
    # A run that is not interrupted still works on the same storage afterwards.
    assert run_pipeline_child(settings.storage_dir, "none") == 0

    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        with app.state.session_factory() as session:
            statuses = (
                session.execute(select(PipelineRun.status).order_by(PipelineRun.started_at))
                .scalars()
                .all()
            )
            versions = session.execute(select(DatasetVersion.status)).scalars().all()
        assert statuses == ["interrupted"] * len(MID_RUN_POINTS) + ["succeeded"]
        assert versions == ["ready"] * 3
        assert len(app.state.analytics_store.list_tables()) == 3
        assert client.get("/api/v1/datasets").json()["total"] == 3
        assert client.get("/api/v1/health").json()["checks"]["consistency"] == "ok"
