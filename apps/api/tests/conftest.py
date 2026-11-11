from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

WEB_ORIGIN = "http://localhost:3000"
# Headers the app's own pages send with every API call.
BROWSER_HEADERS = {"Origin": WEB_ORIGIN, "X-Requested-With": "datacraft-web"}


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    """Settings isolated to a per-test temporary storage directory."""
    return Settings(storage_dir=tmp_path / "storage")


@pytest.fixture
def app(settings: Settings) -> FastAPI:
    return create_app(settings)


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    """Client that behaves like the app's own same-origin pages."""
    with TestClient(app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS) as test_client:
        yield test_client


@pytest.fixture
def bare_client(app: FastAPI) -> Iterator[TestClient]:
    """Client that sends only what each test specifies (no Origin / CSRF header)."""
    with TestClient(app, base_url=WEB_ORIGIN) as test_client:
        yield test_client
