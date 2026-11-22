"""Every route of the API, swept: the request guard and id checks have no gaps.

Individual features test their own refusals. This sweep enumerates the
routes the app actually serves, so a route added later without the same
protection fails here: cross-site and forged requests are refused before any
handler runs, path ids shaped like file paths never reach storage, and no
error response carries a storage path or a stack trace.
"""

from __future__ import annotations

import re
from pathlib import Path

import httpx2
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.services.assistant import RelayClient
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN

UUID = "00000000-0000-4000-8000-000000000000"
MUTATIONS = {"POST", "PUT", "DELETE", "PATCH"}
TRAVERSALS = ["..%2F..%2Fmetadata.sqlite", "..", "%2e%2e", "C:%5CWindows", "x" * 36]


def routes(app: FastAPI) -> list[tuple[str, str]]:
    """Every operation the app serves, from its own OpenAPI document.

    (Included routers are mounted lazily, so ``app.routes`` does not list
    them; the OpenAPI document is generated from the same routes.)
    """
    found = []
    for path, operations in app.openapi()["paths"].items():
        for method in operations:
            if method.upper() in {"GET", "POST", "PUT", "DELETE", "PATCH"}:
                found.append((method.upper(), path))
    return sorted(found)


def concrete(path: str, value: str = UUID) -> str:
    return re.sub(r"\{[^}]+\}", value, path)


def _relay_is_off(request: httpx2.Request) -> httpx2.Response:
    raise httpx2.ConnectError("no relay in tests")


@pytest.fixture(scope="module")
def sweep_app(tmp_path_factory: pytest.TempPathFactory) -> FastAPI:
    storage = tmp_path_factory.mktemp("sweep") / "storage"
    app = create_app(Settings(storage_dir=storage))
    # The sweep reaches every handler; the assistant's must not try the network.
    app.state.assistant_relay = RelayClient(
        "http://ai-relay:8100", 5.0, transport=httpx2.MockTransport(_relay_is_off)
    )
    return app


def test_the_sweep_sees_every_feature(sweep_app: FastAPI) -> None:
    paths = {path for _method, path in routes(sweep_app)}
    for expected in (
        "/api/v1/datasets/import",
        "/api/v1/sql/query",
        "/api/v1/pipelines/{pipeline_id}/run",
        "/api/v1/charts/{chart_id}",
        "/api/v1/dashboards/{dashboard_id}",
        "/api/v1/quality-reports",
        "/api/v1/exports/{export_id}",
        "/api/v1/datasets/{dataset_id}/compare",
        "/api/v1/archive",
        "/api/v1/assistant/status",
        "/api/v1/assistant/sql",
        "/api/v1/assistant/pipeline",
    ):
        assert expected in paths
    assert "/docs" not in paths
    assert "/redoc" not in paths


def test_every_mutation_needs_the_app_origin_and_csrf_header(sweep_app: FastAPI) -> None:
    mutations = [(m, p) for m, p in routes(sweep_app) if m in MUTATIONS]
    assert len(mutations) >= 20
    with TestClient(sweep_app, base_url=WEB_ORIGIN) as client:
        for method, path in mutations:
            url = concrete(path)
            for headers in (
                {},
                {"Origin": WEB_ORIGIN},
                {"X-Requested-With": "datacraft-web"},
                {"Origin": "http://evil.example", "X-Requested-With": "datacraft-web"},
                {"Origin": "null", "X-Requested-With": "datacraft-web"},
                {**BROWSER_HEADERS, "Sec-Fetch-Site": "cross-site"},
                {**BROWSER_HEADERS, "Host": "evil.example"},
            ):
                response = client.request(method, url, headers=headers, json={})
                assert response.status_code == 403, (method, path, headers, response.text)
                assert response.json()["error"]["code"] == "FORBIDDEN_ORIGIN"


def test_every_read_refuses_cross_site_and_foreign_hosts(sweep_app: FastAPI) -> None:
    reads = [(m, p) for m, p in routes(sweep_app) if m == "GET"]
    with TestClient(sweep_app, base_url=WEB_ORIGIN) as client:
        for _method, path in reads:
            url = concrete(path)
            for headers in (
                {"Sec-Fetch-Site": "cross-site"},
                {"Origin": "http://evil.example"},
                {"Host": "evil.example"},
                {"X-Forwarded-Host": "evil.example"},
            ):
                response = client.get(url, headers=headers)
                assert response.status_code == 403, (path, headers)


@pytest.mark.parametrize("value", TRAVERSALS)
def test_path_shaped_ids_never_reach_a_handler(
    sweep_app: FastAPI, value: str, tmp_path: Path
) -> None:
    with TestClient(sweep_app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS) as client:
        for method, path in routes(sweep_app):
            if "{" not in path:
                continue
            response = client.request(method, concrete(path, value), json={})
            # Refused as malformed or unknown; never served, never a crash.
            assert response.status_code in (404, 405, 422), (
                method,
                path,
                value,
                response.status_code,
            )


def test_error_bodies_never_carry_paths_or_traces(sweep_app: FastAPI) -> None:
    storage = str(sweep_app.state.settings.storage_dir)
    with TestClient(sweep_app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS) as client:
        for method, path in routes(sweep_app):
            response = client.request(method, concrete(path), json={"unexpected": "field"})
            if response.status_code < 400:
                continue
            body = response.text
            assert storage not in body, (method, path)
            assert "Traceback" not in body, (method, path)
            assert "\\storage" not in body, (method, path)
            assert "/app/storage" not in body, (method, path)
            assert response.json()["error"]["request_id"]
