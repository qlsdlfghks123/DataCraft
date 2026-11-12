"""Child process for crash tests: run one import and die at a chosen point.

Usage: ``python -m tests.crash_helper <storage_dir> <crash_point> <file_name>``

The process ends with ``os._exit`` so nothing is flushed, closed or rolled
back - the same state an abrupt kill or power loss leaves behind.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any, NoReturn

CRASH_EXIT_CODE = 77
CRASH_POINTS = (
    "none",
    "during_upload",
    "after_file_stored",
    "after_pending_version",
    "after_table_loaded",
)


def _die(*_args: Any, **_kwargs: Any) -> NoReturn:
    os._exit(CRASH_EXIT_CODE)


def main() -> None:
    storage_dir, crash_point, file_name = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
    if crash_point not in CRASH_POINTS:
        raise SystemExit(f"unknown crash point: {crash_point}")

    from fastapi.testclient import TestClient

    from app.core.config import Settings
    from app.db.analytics_store import AnalyticsStore
    from app.main import create_app
    from app.services import imports

    if crash_point == "during_upload":
        # The staged file exists, nothing is recorded yet.
        vars(imports)["store_upload"] = _die
    elif crash_point == "after_file_stored":
        # File and running job are committed; parsing never happens.
        vars(imports)["parse_file"] = _die
    elif crash_point == "after_pending_version":
        # The pending version is committed; the table was never created.
        AnalyticsStore.create_table = _die  # type: ignore[method-assign]
    elif crash_point == "after_table_loaded":
        # DuckDB committed the table; SQLite never published the version.
        original = AnalyticsStore.create_table

        def create_then_die(self: AnalyticsStore, *args: Any, **kwargs: Any) -> NoReturn:
            original(self, *args, **kwargs)
            os._exit(CRASH_EXIT_CODE)

        AnalyticsStore.create_table = create_then_die  # type: ignore[method-assign]

    origin = "http://localhost:3000"
    content = f"id,name\n1,{file_name}\n2,b\n".encode()
    with TestClient(
        create_app(Settings(storage_dir=storage_dir)),
        base_url=origin,
        headers={"Origin": origin, "X-Requested-With": "datacraft-web"},
    ) as client:
        response = client.post(
            "/api/v1/datasets/import",
            files={"file": (file_name, content, "text/csv")},
        )
        if response.status_code != 201:
            raise SystemExit(f"import failed: {response.status_code}")


if __name__ == "__main__":
    main()
