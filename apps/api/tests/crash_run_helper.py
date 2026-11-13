"""Child process for crash tests: start one pipeline run and die at a chosen point.

Usage: ``python -m tests.crash_run_helper <storage_dir> <crash_point>``

The first call on a storage directory imports the data and saves the
pipeline; later calls reuse them. The process ends with ``os._exit`` on the
job-runner thread, so nothing is flushed, closed or rolled back - the state an
abrupt kill or power loss leaves behind.
"""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path
from typing import Any, NoReturn

CRASH_EXIT_CODE = 77
CRASH_POINTS = (
    "none",
    "while_queued",
    "while_computing",
    "after_pending_version",
    "after_table_loaded",
)
PIPELINE_NAME = "crash-test"
OUTPUT_NAME = "crash-result"
ORDERS = b"order_id,product_id,qty\n1,10,2\n2,20,1\n3,20,5\n4,,3\n"
PRODUCTS = "product_id,name\n10,공책\n20,펜\n".encode()


def _die(*_args: Any, **_kwargs: Any) -> NoReturn:
    os._exit(CRASH_EXIT_CODE)


def _pipeline_id(client: Any) -> str:
    existing = client.get("/api/v1/pipelines").json()["items"]
    if existing:
        return str(existing[0]["id"])

    def import_file(name: str, content: bytes) -> str:
        response = client.post(
            "/api/v1/datasets/import", files={"file": (name, content, "text/csv")}
        )
        if response.status_code != 201:
            raise SystemExit(f"import failed: {response.status_code}")
        return str(response.json()["version"]["id"])

    orders, products = import_file("orders.csv", ORDERS), import_file("products.csv", PRODUCTS)
    graph = {
        "schema_version": 1,
        "nodes": [
            {"id": "orders", "type": "source", "params": {"dataset_version_id": orders}},
            {"id": "products", "type": "source", "params": {"dataset_version_id": products}},
            {
                "id": "joined",
                "type": "join",
                "params": {"how": "inner", "keys": [{"left": "product_id", "right": "product_id"}]},
            },
            {"id": "out", "type": "output", "params": {"dataset_name": OUTPUT_NAME}},
        ],
        "edges": [
            {"source": "orders", "target": "joined", "target_handle": "left"},
            {"source": "products", "target": "joined", "target_handle": "right"},
            {"source": "joined", "target": "out", "target_handle": "input"},
        ],
    }
    response = client.post("/api/v1/pipelines", json={"name": PIPELINE_NAME, "graph": graph})
    if response.status_code != 201:
        raise SystemExit(f"pipeline not created: {response.status_code}")
    return str(response.json()["id"])


def main() -> None:
    storage_dir, crash_point = Path(sys.argv[1]), sys.argv[2]
    if crash_point not in CRASH_POINTS:
        raise SystemExit(f"unknown crash point: {crash_point}")

    from fastapi.testclient import TestClient

    from app.core.config import Settings
    from app.db.analytics_store import AnalyticsStore
    from app.main import create_app
    from app.services import transformations

    origin = "http://localhost:3000"
    with TestClient(
        create_app(Settings(storage_dir=storage_dir)),
        base_url=origin,
        headers={"Origin": origin, "X-Requested-With": "datacraft-web"},
    ) as client:
        pipeline_id = _pipeline_id(client)

        # Patched only now: the imports above must complete normally.
        if crash_point == "while_queued":
            # The run is committed as queued; the worker never claims it.
            vars(transformations)["execute_run"] = _die
        elif crash_point == "while_computing":
            # The run is running and its inputs are read; nothing is stored yet.
            vars(transformations)["collect"] = _die
        elif crash_point == "after_pending_version":
            # The pending output version is committed; its table was never created.
            AnalyticsStore.create_table = _die  # type: ignore[method-assign]
        elif crash_point == "after_table_loaded":
            # DuckDB committed the table; SQLite never published the version.
            original = AnalyticsStore.create_table

            def create_then_die(self: AnalyticsStore, *args: Any, **kwargs: Any) -> NoReturn:
                original(self, *args, **kwargs)
                os._exit(CRASH_EXIT_CODE)

            AnalyticsStore.create_table = create_then_die  # type: ignore[method-assign]

        response = client.post(f"/api/v1/pipelines/{pipeline_id}/run")
        if response.status_code != 202:
            raise SystemExit(f"run not accepted: {response.status_code}")
        run_id = response.json()["id"]
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            status = client.get(f"/api/v1/pipeline-runs/{run_id}").json()["status"]
            if status == "succeeded":
                return
            if status not in {"queued", "running"}:
                raise SystemExit(f"run ended as {status}")
            time.sleep(0.02)
        raise SystemExit("run did not finish")


if __name__ == "__main__":
    main()
