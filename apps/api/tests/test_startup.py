"""Application boot: automatic migration and persistence across restarts."""

from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.config import Settings
from app.db.models import Dataset
from app.db.sqlite import METADATA_FILENAME, current_revision, head_revision
from app.main import create_app
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN
from tests.fixtures import CSV_BYTES


def boot(settings: Settings) -> TestClient:
    return TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS)


def test_first_boot_migrates_catalog_automatically(settings: Settings) -> None:
    assert not settings.storage_dir.exists()

    with boot(settings) as client:
        assert (settings.storage_dir / METADATA_FILENAME).is_file()
        assert current_revision(client.app.state.engine) == head_revision()  # type: ignore[attr-defined]
        assert client.get("/api/v1/health").json()["checks"]["database"] == "ok"


def test_catalog_rows_survive_application_restart(settings: Settings) -> None:
    with boot(settings) as client:
        response = client.post(
            "/api/v1/datasets/import", files={"file": ("sales.csv", CSV_BYTES, "text/csv")}
        )
        assert response.status_code == 201

    with boot(settings) as client:
        with client.app.state.session_factory() as session:  # type: ignore[attr-defined]
            names = session.execute(select(Dataset.name)).scalars().all()
        assert names == ["sales"]
        assert client.get("/api/v1/health").json()["status"] == "ok"
    # A second boot of an up-to-date catalog must not create backups.
    assert not (settings.storage_dir / "backups").exists()
