from __future__ import annotations

import uuid

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import __version__
from app.core.config import Settings


def test_health_reports_ok(client: TestClient) -> None:
    response = client.get("/api/v1/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "service": "datacraft-api",
        "version": __version__,
        "checks": {"storage": "ok", "database": "ok", "analytics": "ok", "consistency": "ok"},
    }


def test_startup_creates_storage_directory(client: TestClient, settings: Settings) -> None:
    assert settings.storage_dir.is_dir()


def test_health_reports_degraded_without_exposing_paths(
    client: TestClient, app: FastAPI, settings: Settings
) -> None:
    # Simulate a lost database connection after startup.
    app.state.engine.dispose()
    app.state.engine = None

    response = client.get("/api/v1/health")

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "degraded"
    assert body["checks"] == {
        "storage": "ok",
        "database": "unavailable",
        "analytics": "ok",
        "consistency": "ok",
    }
    assert str(settings.storage_dir) not in response.text
    assert settings.storage_dir.parent.name not in response.text


def test_request_id_is_server_generated_and_unique(client: TestClient) -> None:
    first = client.get("/api/v1/health", headers={"X-Request-ID": "<script>alert(1)</script>"})
    second = client.get("/api/v1/health")

    first_id = first.headers["X-Request-ID"]
    second_id = second.headers["X-Request-ID"]
    assert uuid.UUID(hex=first_id).hex == first_id
    assert uuid.UUID(hex=second_id).hex == second_id
    assert first_id != second_id


def test_interactive_docs_are_disabled_but_openapi_is_served(client: TestClient) -> None:
    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404

    schema = client.get("/api/v1/openapi.json")
    assert schema.status_code == 200
    assert "/api/v1/health" in schema.json()["paths"]
