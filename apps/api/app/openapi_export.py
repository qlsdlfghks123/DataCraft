"""OpenAPI snapshot used as the API contract for the frontend.

``python -m app.openapi_export`` rewrites ``apps/api/openapi.json``. A test
fails when the committed snapshot no longer matches the running API, and the
frontend types are generated from that file.
"""

from __future__ import annotations

import json
import tempfile
from pathlib import Path
from typing import Any

from app.core.config import Settings
from app.main import create_app

SNAPSHOT_PATH = Path(__file__).resolve().parents[1] / "openapi.json"


def build_openapi() -> dict[str, Any]:
    # Building the document does not start the app, so no storage is touched.
    app = create_app(Settings(storage_dir=Path(tempfile.gettempdir()) / "datacraft-openapi"))
    return app.openapi()


def render(document: dict[str, Any]) -> str:
    return json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def main() -> None:
    SNAPSHOT_PATH.write_text(render(build_openapi()), encoding="utf-8", newline="\n")
    print(f"wrote {SNAPSHOT_PATH.name}")


if __name__ == "__main__":
    main()
