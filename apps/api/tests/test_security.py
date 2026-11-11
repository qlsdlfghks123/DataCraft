"""Host / Origin / CSRF policy of the local request guard."""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.schemas.common import ErrorResponse
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN

HEALTH = "/api/v1/health"
MUTATE = "/api/v1/_test/mutate"


@pytest.fixture
def app(app: FastAPI) -> FastAPI:
    calls: list[str] = []
    app.state.mutation_calls = calls

    @app.api_route(MUTATE, methods=["POST", "PUT", "PATCH", "DELETE"])
    def mutate() -> dict[str, bool]:
        calls.append("called")
        return {"ok": True}

    return app


def assert_forbidden(response_status: int, body: dict[str, object]) -> None:
    assert response_status == 403
    assert ErrorResponse.model_validate(body).error.code == "FORBIDDEN_ORIGIN"


# --- Host -------------------------------------------------------------------


@pytest.mark.parametrize("host", ["localhost:3000", "127.0.0.1:3000", "LOCALHOST:3000"])
def test_public_hosts_are_accepted(bare_client: TestClient, host: str) -> None:
    assert bare_client.get(HEALTH, headers={"Host": host}).status_code == 200


@pytest.mark.parametrize("host", ["api:8000", "127.0.0.1:8000", "localhost:8000"])
def test_internal_hosts_are_accepted_for_direct_calls(bare_client: TestClient, host: str) -> None:
    assert bare_client.get(HEALTH, headers={"Host": host}).status_code == 200


@pytest.mark.parametrize(
    "host",
    [
        "evil.example:3000",
        "localhost.evil.example:3000",
        "localhost",
        "localhost:9999",
        "0.0.0.0:3000",
        "192.168.0.10:3000",
        "[::1]:3000",
        "",
    ],
)
def test_dns_rebinding_hosts_are_rejected(bare_client: TestClient, host: str) -> None:
    response = bare_client.get(HEALTH, headers={"Host": host})
    assert_forbidden(response.status_code, response.json())


def test_forwarded_host_from_proxy_is_validated(bare_client: TestClient) -> None:
    ok = bare_client.get(HEALTH, headers={"Host": "api:8000", "X-Forwarded-Host": "localhost:3000"})
    assert ok.status_code == 200

    rebound = bare_client.get(
        HEALTH, headers={"Host": "api:8000", "X-Forwarded-Host": "evil.example:3000"}
    )
    assert_forbidden(rebound.status_code, rebound.json())


def test_internal_host_is_not_a_valid_forwarded_host(bare_client: TestClient) -> None:
    response = bare_client.get(HEALTH, headers={"Host": "api:8000", "X-Forwarded-Host": "api:8000"})
    assert_forbidden(response.status_code, response.json())


def test_forwarded_host_list_is_rejected(bare_client: TestClient) -> None:
    response = bare_client.get(
        HEALTH,
        headers={"Host": "api:8000", "X-Forwarded-Host": "localhost:3000, evil.example"},
    )
    assert_forbidden(response.status_code, response.json())


# --- Origin / Sec-Fetch-Site ------------------------------------------------


@pytest.mark.parametrize("origin", ["http://localhost:3000", "http://127.0.0.1:3000"])
def test_same_origin_reads_are_accepted(bare_client: TestClient, origin: str) -> None:
    assert bare_client.get(HEALTH, headers={"Origin": origin}).status_code == 200


@pytest.mark.parametrize(
    "origin",
    [
        "http://evil.example",
        "https://localhost:3000",
        "http://localhost:3001",
        "http://localhost",
        "http://api:8000",
        "null",
        "file://",
    ],
)
def test_foreign_origin_reads_are_rejected(bare_client: TestClient, origin: str) -> None:
    response = bare_client.get(HEALTH, headers={"Origin": origin})
    assert_forbidden(response.status_code, response.json())


@pytest.mark.parametrize("site", ["cross-site", "same-site"])
def test_cross_site_fetch_metadata_is_rejected(bare_client: TestClient, site: str) -> None:
    response = bare_client.get(HEALTH, headers={"Sec-Fetch-Site": site})
    assert_forbidden(response.status_code, response.json())


@pytest.mark.parametrize("site", ["same-origin", "none"])
def test_same_origin_fetch_metadata_is_accepted(bare_client: TestClient, site: str) -> None:
    assert bare_client.get(HEALTH, headers={"Sec-Fetch-Site": site}).status_code == 200


# --- Mutations / CSRF -------------------------------------------------------


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_mutation_with_origin_and_csrf_header_reaches_route(
    bare_client: TestClient, app: FastAPI, method: str
) -> None:
    response = bare_client.request(method, MUTATE, headers=BROWSER_HEADERS)

    assert response.status_code == 200
    assert app.state.mutation_calls == ["called"]


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"X-Requested-With": "datacraft-web"},
        {"Origin": WEB_ORIGIN},
        {"Origin": WEB_ORIGIN, "X-Requested-With": "XMLHttpRequest"},
        {"Origin": "http://evil.example", "X-Requested-With": "datacraft-web"},
        {**BROWSER_HEADERS, "Sec-Fetch-Site": "cross-site"},
        {**BROWSER_HEADERS, "Host": "evil.example:3000"},
    ],
    ids=[
        "no-headers",
        "csrf-header-without-origin",
        "origin-without-csrf-header",
        "wrong-csrf-value",
        "foreign-origin",
        "cross-site-metadata",
        "rebound-host",
    ],
)
def test_forged_mutations_never_reach_route(
    bare_client: TestClient, app: FastAPI, headers: dict[str, str]
) -> None:
    response = bare_client.post(MUTATE, headers=headers)

    assert_forbidden(response.status_code, response.json())
    assert app.state.mutation_calls == []


# --- CORS -------------------------------------------------------------------


def test_preflight_is_refused_and_no_cors_headers_are_sent(bare_client: TestClient) -> None:
    preflight = bare_client.options(
        MUTATE,
        headers={
            "Origin": "http://evil.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "x-requested-with",
        },
    )
    assert preflight.status_code == 403

    for response in (preflight, bare_client.get(HEALTH, headers={"Origin": WEB_ORIGIN})):
        cors_headers = [h for h in response.headers if h.lower().startswith("access-control-")]
        assert cors_headers == []


def test_rejections_carry_a_request_id(bare_client: TestClient) -> None:
    response = bare_client.get(HEALTH, headers={"Host": "evil.example"})

    assert response.status_code == 403
    assert response.json()["error"]["request_id"] == response.headers["X-Request-ID"]
