from __future__ import annotations

import logging
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.errors import AppError, ErrorCode
from app.schemas.common import ErrorResponse
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN

SECRET_PATH = str(Path("C:/Users/someone/private/sales.csv"))
SENSITIVE_TEXT = "resident-number=900101-1234567"


@pytest.fixture
def failing_app(app: FastAPI) -> FastAPI:
    """App with extra routes that fail in controlled ways."""

    @app.get("/api/v1/_test/boom")
    def boom() -> None:
        raise RuntimeError(f"cannot read {SECRET_PATH} ({SENSITIVE_TEXT})")

    @app.get("/api/v1/_test/app-error")
    def app_error() -> None:
        raise AppError(ErrorCode.RESOURCE_LIMIT, "파일이 너무 큽니다.", status_code=413)

    @app.get("/api/v1/_test/typed")
    def typed(limit: int) -> dict[str, int]:
        return {"limit": limit}

    return app


@pytest.fixture
def failing_client(failing_app: FastAPI) -> TestClient:
    return TestClient(
        failing_app,
        base_url=WEB_ORIGIN,
        headers=BROWSER_HEADERS,
        raise_server_exceptions=False,
    )


def assert_error_shape(response_json: dict[str, object], request_id: str) -> ErrorResponse:
    parsed = ErrorResponse.model_validate(response_json)
    assert parsed.error.request_id == request_id
    return parsed


def test_unexpected_error_hides_internal_details(failing_client: TestClient) -> None:
    response = failing_client.get("/api/v1/_test/boom")

    assert response.status_code == 500
    parsed = assert_error_shape(response.json(), response.headers["X-Request-ID"])
    assert parsed.error.code == "INTERNAL_ERROR"
    for leaked in (SECRET_PATH, "private", SENSITIVE_TEXT, "Traceback", "RuntimeError", ".py"):
        assert leaked not in response.text


def test_unexpected_error_log_omits_exception_message(
    failing_client: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.ERROR, logger="datacraft"):
        failing_client.get("/api/v1/_test/boom")

    records = [r for r in caplog.records if r.name == "datacraft.errors"]
    assert len(records) == 1
    record = records[0]
    assert record.__dict__["exception_type"] == "RuntimeError"
    logged = f"{record.getMessage()} {record.__dict__}"
    assert SENSITIVE_TEXT not in logged
    assert "sales.csv" not in logged


def test_app_error_uses_declared_code_and_status(failing_client: TestClient) -> None:
    response = failing_client.get("/api/v1/_test/app-error")

    assert response.status_code == 413
    parsed = assert_error_shape(response.json(), response.headers["X-Request-ID"])
    assert parsed.error.code == "RESOURCE_LIMIT"
    assert parsed.error.message == "파일이 너무 큽니다."


def test_validation_error_does_not_echo_input(failing_client: TestClient) -> None:
    response = failing_client.get("/api/v1/_test/typed", params={"limit": "DROP-TABLE-x"})

    assert response.status_code == 422
    parsed = assert_error_shape(response.json(), response.headers["X-Request-ID"])
    assert parsed.error.code == "VALIDATION_ERROR"
    assert [d.field for d in parsed.error.details] == ["query.limit"]
    assert "DROP-TABLE-x" not in response.text


def test_unknown_route_returns_not_found_error(failing_client: TestClient) -> None:
    response = failing_client.get("/api/v1/does-not-exist")

    assert response.status_code == 404
    parsed = assert_error_shape(response.json(), response.headers["X-Request-ID"])
    assert parsed.error.code == "NOT_FOUND"


def test_wrong_method_returns_method_not_allowed_error(failing_client: TestClient) -> None:
    response = failing_client.post("/api/v1/health")

    assert response.status_code == 405
    parsed = assert_error_shape(response.json(), response.headers["X-Request-ID"])
    assert parsed.error.code == "METHOD_NOT_ALLOWED"
