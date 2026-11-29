"""Resetting the stored data from the settings screen (ADR-032).

A reset removes every original file, the analytics data and everything built
on them, after writing an archive that restores all of it. The backups folder
is never touched, and nothing changes when the reset is refused.
"""

from __future__ import annotations

import hashlib
import tarfile
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.storage import RESET_BACKUP_DIRNAME, StorageLayout
from app.db.sqlite import BACKUP_DIRNAME
from tests.test_pipeline_runs import Gate
from tests.test_pipelines import boot, create_pipeline, import_sales, start
from tests.test_restore_integrity import SALES_CSV, fingerprint, seed

URL = "/api/v1/settings/storage/reset"
CONFIRMATION = "데이터 초기화"


def reset(client: TestClient, *, backup: bool = True, text: str = CONFIRMATION) -> Any:
    return client.post(URL, json={"confirmation": text, "backup": backup})


def preview_counts(client: TestClient) -> dict[str, int]:
    response = client.get(URL)
    assert response.status_code == 200, response.text
    counts: dict[str, int] = response.json()["counts"]
    return counts


def files_under(folder: Path) -> list[str]:
    return sorted(
        path.relative_to(folder).as_posix() for path in folder.rglob("*") if path.is_file()
    )


def user_files(storage: StorageLayout) -> list[str]:
    """Originals and exports, without the folders the app keeps for itself."""
    return [
        name
        for name in files_under(storage.uploads) + files_under(storage.exports)
        if not name.startswith((".staging", ".sql-results"))
    ]


EMPTY = {
    "datasets": 0,
    "dataset_versions": 0,
    "uploaded_files": 0,
    "pipelines": 0,
    "charts": 0,
    "dashboards": 0,
    "saved_queries": 0,
    "exports": 0,
}


@pytest.fixture
def seeded(client: TestClient) -> dict[str, Any]:
    seed(client)
    saved = client.post("/api/v1/sql/saved-queries", json={"name": "q", "sql": "SELECT 1"})
    assert saved.status_code == 201, saved.text
    return fingerprint(client)


def test_the_preview_lists_what_would_be_removed(
    client: TestClient, seeded: dict[str, Any]
) -> None:
    body = client.get(URL).json()

    assert body["confirmation"] == CONFIRMATION
    assert body["counts"] == {
        "datasets": 2,
        "dataset_versions": 2,
        "uploaded_files": 1,
        "pipelines": 1,
        "charts": 1,
        "dashboards": 1,
        "saved_queries": 1,
        "exports": 1,
    }


def test_a_reset_removes_all_stored_work_and_keeps_the_backups_folder(
    client: TestClient, settings: Settings, seeded: dict[str, Any]
) -> None:
    storage = settings.storage
    kept = storage.root / BACKUP_DIRNAME / "metadata-pre-0009.sqlite"
    kept.parent.mkdir(exist_ok=True)
    kept.write_bytes(b"an earlier catalog copy")
    (storage.sql_results / "r.csv").write_bytes(b"x")
    assert user_files(storage)

    response = reset(client)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["removed"]["datasets"] == 2
    assert body["removed"]["exports"] == 1
    assert fingerprint(client) == {}
    assert preview_counts(client) == EMPTY
    assert client.get("/api/v1/sql/saved-queries").json()["items"] == []
    assert user_files(storage) == []
    assert files_under(storage.sql_results) == []
    # The analytics database is a new, empty file, not the old one with free space.
    assert storage.analytics_db.stat().st_size < 1024 * 1024
    assert kept.read_bytes() == b"an earlier catalog copy"
    archive = storage.root / BACKUP_DIRNAME / RESET_BACKUP_DIRNAME / body["backup"]["file_name"]
    assert archive.is_file()
    health = client.get("/api/v1/health").json()
    assert health["status"] == "ok"
    assert health["checks"]["consistency"] == "ok"


def test_the_app_works_as_new_after_a_reset(settings: Settings) -> None:
    with boot(settings) as client:
        seed(client)
        assert reset(client).status_code == 200

        # The same file and the same names can be used again.
        again = import_sales(client, SALES_CSV, "sales.csv")
        assert again["dataset"]["name"] == "sales"
        assert again["version"]["version_number"] == 1
        query = client.post(
            "/api/v1/sql/query",
            json={
                "query_id": "22222222-2222-4222-8222-222222222222",
                "sql": "SELECT count(*) AS n FROM sales",
            },
        )
        assert query.status_code == 200, query.text
        assert query.json()["rows"] == [[5]]

    # After a restart nothing of the old work comes back.
    with boot(settings) as restarted:
        names = [item["name"] for item in restarted.get("/api/v1/datasets").json()["items"]]
        assert names == ["sales"]
        assert restarted.get("/api/v1/health").json()["checks"]["consistency"] == "ok"


def test_the_archive_restores_everything_that_was_removed(
    client: TestClient, settings: Settings, seeded: dict[str, Any], tmp_path: Path
) -> None:
    body = reset(client).json()
    folder = settings.storage.root / BACKUP_DIRNAME / RESET_BACKUP_DIRNAME
    archive = folder / body["backup"]["file_name"]

    # The checksum file is what restore.ps1 verifies first.
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    assert (folder / f"{archive.name}.sha256").read_text(encoding="ascii") == (
        f"{digest}  {archive.name}\n"
    )
    assert body["backup"] == {
        "file_name": archive.name,
        "size_bytes": archive.stat().st_size,
        "sha256": digest,
    }
    with tarfile.open(archive) as tar:
        members = tar.getmembers()
        names = [member.name for member in members]
        # What restore.ps1 accepts: plain files and folders under "./".
        assert all(member.isfile() or member.isdir() for member in members)
        assert all(name.startswith("./") and ".." not in name.split("/") for name in names)
        assert {"./metadata.sqlite", "./analytics.duckdb"} <= set(names)
        assert not any(name.startswith(("./backups", "./uploads/.staging")) for name in names)
        # restore.ps1 empties the volume and unpacks the archive into it.
        restored = Settings(storage_dir=tmp_path / "restored")
        restored.storage_dir.mkdir()
        tar.extractall(restored.storage_dir, filter="data")

    with boot(restored) as again:
        assert again.get("/api/v1/health").json()["checks"]["consistency"] == "ok"
        assert fingerprint(again) == seeded


def test_a_reset_without_a_backup_writes_no_archive(
    client: TestClient, settings: Settings, seeded: dict[str, Any]
) -> None:
    response = reset(client, backup=False)

    assert response.status_code == 200, response.text
    assert response.json()["backup"] is None
    assert fingerprint(client) == {}
    assert not (settings.storage.root / BACKUP_DIRNAME / RESET_BACKUP_DIRNAME).exists()


@pytest.mark.parametrize("text", ["", "초기화", "데이터초기화", "DATA RESET"])
def test_a_wrong_confirmation_changes_nothing(
    client: TestClient, settings: Settings, seeded: dict[str, Any], text: str
) -> None:
    response = reset(client, text=text)

    assert response.status_code == 400, response.text
    assert CONFIRMATION in response.json()["error"]["message"]
    assert fingerprint(client) == seeded
    assert not (settings.storage.root / BACKUP_DIRNAME / RESET_BACKUP_DIRNAME).exists()


def test_without_room_for_the_backup_nothing_is_removed(
    client: TestClient, settings: Settings, seeded: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(StorageLayout, "free_bytes", lambda self: settings.min_free_disk_bytes)

    response = reset(client)

    assert response.status_code == 507, response.text
    assert "백업" in response.json()["error"]["message"]
    assert fingerprint(client) == seeded
    assert files_under(settings.storage.root / BACKUP_DIRNAME / RESET_BACKUP_DIRNAME) == []


def test_a_running_pipeline_holds_off_the_reset(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    imported = import_sales(client, SALES_CSV, "sales.csv")
    version_id = imported["version"]["id"]
    nodes = [
        {"id": "src", "type": "source", "params": {"dataset_version_id": version_id}},
        {"id": "out", "type": "output", "params": {"dataset_name": "copy"}},
    ]
    edges = [{"source": "src", "target": "out", "target_handle": "input"}]
    pipeline = create_pipeline(
        client, {"schema_version": 1, "nodes": nodes, "edges": edges, "settings": {}}
    )
    gate = Gate(monkeypatch)
    started = start(client, pipeline["id"])
    assert started.status_code == 202, started.text
    assert gate.entered.wait(30)
    try:
        response = reset(client)
        assert response.status_code == 409, response.text
        assert "파이프라인" in response.json()["error"]["message"]
        assert preview_counts(client)["datasets"] == 1
    finally:
        gate.release.set()


def test_a_reset_needs_the_apps_own_origin(bare_client: TestClient) -> None:
    response = bare_client.post(URL, json={"confirmation": CONFIRMATION, "backup": False})

    assert response.status_code == 403, response.text
