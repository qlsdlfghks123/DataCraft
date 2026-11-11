from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.db.sqlite import create_session_factory, create_sqlite_engine, run_migrations


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    return tmp_path / "metadata.sqlite"


@pytest.fixture
def backup_dir(tmp_path: Path) -> Path:
    return tmp_path / "backups"


@pytest.fixture
def engine(db_path: Path) -> Iterator[Engine]:
    """Engine on a disposable, not yet migrated database."""
    engine = create_sqlite_engine(db_path)
    yield engine
    engine.dispose()


@pytest.fixture
def migrated_engine(engine: Engine, db_path: Path, backup_dir: Path) -> Engine:
    run_migrations(engine, db_path=db_path, backup_dir=backup_dir)
    return engine


@pytest.fixture
def session(migrated_engine: Engine) -> Iterator[Session]:
    with create_session_factory(migrated_engine)() as session:
        yield session
