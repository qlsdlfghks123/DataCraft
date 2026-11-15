"""A copied storage folder is a complete, consistent installation (what backup.ps1 relies on).

backup.ps1 archives the storage volume while the API is stopped and
restore.ps1 unpacks it into a clean volume. This test does the same with
folders: stop the app, copy the storage folder the way the archive does
(without the engine's temporary files and half-written uploads/exports),
start a new app on the copy and compare everything the API reports.
"""

from __future__ import annotations

import hashlib
import itertools
import shutil
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.core.config import Settings
from tests.test_pipelines import boot, create_pipeline, import_sales, run

SALES_CSV = (
    "order_id,region,amount,sold_on\n"
    "1,서울,1200,2026-01-03\n"
    "2,부산,800,2026-01-20\n"
    "2,부산,800,2026-01-20\n"
    "3,,,2026-02-01\n"
    "4,서울,=1+1,2026-02-11\n"
).encode()

#: What backup.ps1 leaves out of the archive.
EXCLUDED = ("duckdb-tmp", "uploads/.staging", "exports/.staging")


def seed(client: TestClient) -> None:
    imported = import_sales(client, SALES_CSV, "sales.csv")
    version_id = imported["version"]["id"]
    nodes = [
        {"id": "src", "type": "source", "params": {"dataset_version_id": version_id}},
        {"id": "dedupe", "type": "drop_duplicates", "params": {}},
        {"id": "out", "type": "output", "params": {"dataset_name": "clean sales"}},
    ]
    edges = [
        {"source": a, "target": b, "target_handle": "input"}
        for a, b in itertools.pairwise(["src", "dedupe", "out"])
    ]
    pipeline = create_pipeline(
        client, {"schema_version": 1, "nodes": nodes, "edges": edges, "settings": {}}
    )
    finished = run(client, pipeline["id"])
    assert finished["status"] == "succeeded"
    chart = client.post(
        "/api/v1/charts",
        json={
            "name": "by region",
            "dataset_version_id": finished["output_version_id"],
            "config": {"chart_type": "bar", "x": "region", "y": {"function": "count"}},
        },
    ).json()
    dashboard = client.post("/api/v1/dashboards", json={"name": "board"}).json()
    placed = client.put(
        f"/api/v1/dashboards/{dashboard['id']}",
        json={"widgets": [{"chart_id": chart["id"], "x": 0, "y": 0, "w": 6, "h": 4}]},
    )
    assert placed.status_code == 200, placed.text
    assert (
        client.post("/api/v1/quality-reports", json={"dataset_version_id": version_id}).status_code
        == 200
    )
    exported = client.post(
        f"/api/v1/datasets/{imported['dataset']['id']}/versions/{version_id}/export",
        json={"format": "csv"},
    )
    assert exported.status_code == 200, exported.text


def fingerprint(client: TestClient) -> dict[str, Any]:
    """Everything the API reports about the stored work."""
    found: dict[str, Any] = {}
    for item in client.get("/api/v1/datasets", params={"limit": 1000}).json()["items"]:
        detail = client.get(f"/api/v1/datasets/{item['id']}").json()
        for version in detail["versions"]:
            prefix = f"/api/v1/datasets/{item['id']}/versions/{version['id']}"
            found[f"version {version['id']}"] = {
                "version": version,
                "preview": client.get(f"{prefix}/preview", params={"limit": 100}).json(),
                "provenance": client.get(f"{prefix}/provenance").json(),
                "quality": [
                    client.get(f"/api/v1/quality-reports/{report['id']}").json()
                    for report in client.get(
                        "/api/v1/quality-reports", params={"dataset_version_id": version["id"]}
                    ).json()["items"]
                ],
                "exports": [
                    (
                        export["sha256"],
                        hashlib.sha256(
                            client.get(f"/api/v1/exports/{export['id']}").content
                        ).hexdigest(),
                    )
                    for export in client.get(
                        "/api/v1/exports", params={"dataset_version_id": version["id"]}
                    ).json()["items"]
                ],
            }
    for item in client.get("/api/v1/pipelines", params={"limit": 1000}).json()["items"]:
        found[f"pipeline {item['id']}"] = {
            "pipeline": client.get(f"/api/v1/pipelines/{item['id']}").json(),
            "runs": client.get(f"/api/v1/pipelines/{item['id']}/runs").json(),
        }
    for item in client.get("/api/v1/charts", params={"limit": 1000}).json()["items"]:
        found[f"chart {item['id']}"] = {
            "chart": item,
            "data": client.get(f"/api/v1/charts/{item['id']}/data").json(),
        }
    for item in client.get("/api/v1/dashboards", params={"limit": 1000}).json()["items"]:
        found[f"dashboard {item['id']}"] = client.get(f"/api/v1/dashboards/{item['id']}").json()
    return found


def copy_like_the_backup(source: Path, target: Path) -> None:
    def ignored(folder: str, names: list[str]) -> set[str]:
        relative = Path(folder).relative_to(source).as_posix()
        return {
            name
            for name in names
            if (name if relative == "." else f"{relative}/{name}") in EXCLUDED
        }

    shutil.copytree(source, target, ignore=ignored)


def test_a_copied_storage_folder_restores_everything(tmp_path: Path) -> None:
    original = Settings(storage_dir=tmp_path / "original")
    with boot(original) as client:
        seed(client)
        before = fingerprint(client)

    assert len([key for key in before if key.startswith("version")]) == 2
    restored = Settings(storage_dir=tmp_path / "restored")
    copy_like_the_backup(original.storage_dir, restored.storage_dir)
    assert not (restored.storage_dir / "duckdb-tmp").exists()

    with boot(restored) as client:
        health = client.get("/api/v1/health").json()
        after = fingerprint(client)
        # The restored copy is usable, not only readable.
        query = client.post(
            "/api/v1/sql/query",
            json={
                "query_id": "11111111-1111-4111-8111-111111111111",
                "sql": 'SELECT count(*) AS n FROM "clean sales"',
            },
        )

    assert health["status"] == "ok"
    assert health["checks"]["consistency"] == "ok"
    assert after == before
    assert query.json()["rows"] == [[4]]
