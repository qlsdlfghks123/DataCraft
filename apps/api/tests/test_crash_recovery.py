"""Crash recovery: a process killed mid-import must not corrupt or strand anything.

Each test runs imports in a real child process that terminates abruptly at a
specific step, then boots the application again on the same storage.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.config import Settings
from app.db.models import Dataset, DatasetVersion, FileAsset, Job
from app.main import create_app
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN
from tests.crash_helper import CRASH_EXIT_CODE

API_ROOT = Path(__file__).resolve().parents[1]
MID_IMPORT_POINTS = ["after_file_stored", "after_pending_version", "after_table_loaded"]


def run_child(storage_dir: Path, crash_point: str, file_name: str) -> int:
    completed = subprocess.run(  # noqa: S603 - fixed interpreter and module, test-only
        [sys.executable, "-m", "tests.crash_helper", str(storage_dir), crash_point, file_name],
        cwd=API_ROOT,
        capture_output=True,
        timeout=120,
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
