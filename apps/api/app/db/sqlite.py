"""SQLite engine, sessions and startup migrations for the metadata catalog."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from fastapi import Depends, Request
from sqlalchemy import Engine, create_engine, event, inspect
from sqlalchemy.orm import Session, sessionmaker

from app.core.logging import get_logger

METADATA_FILENAME = "metadata.sqlite"
BACKUP_DIRNAME = "backups"
ALEMBIC_DIR = Path(__file__).resolve().parents[2] / "alembic"

logger = get_logger("db")


def sqlite_url(db_path: Path) -> str:
    return f"sqlite:///{db_path.as_posix()}"


def create_sqlite_engine(db_path: Path) -> Engine:
    """Create the catalog engine with integrity-preserving pragmas on every connection."""
    engine = create_engine(sqlite_url(db_path), connect_args={"check_same_thread": False})

    @event.listens_for(engine, "connect")
    def _set_pragmas(dbapi_connection: Any, _record: Any) -> None:
        cursor = dbapi_connection.cursor()
        try:
            cursor.execute("PRAGMA foreign_keys = ON")
            cursor.execute("PRAGMA journal_mode = WAL")
            cursor.execute("PRAGMA synchronous = FULL")
            cursor.execute("PRAGMA busy_timeout = 5000")
        finally:
            cursor.close()

    return engine


def alembic_config() -> Config:
    config = Config()
    config.set_main_option("script_location", ALEMBIC_DIR.as_posix())
    return config


def head_revision() -> str:
    head = ScriptDirectory.from_config(alembic_config()).get_current_head()
    if head is None:  # pragma: no cover - the repository always ships revisions
        raise RuntimeError("no migration revisions found")
    return head


def current_revision(engine: Engine) -> str | None:
    with engine.connect() as connection:
        return MigrationContext.configure(connection).get_current_revision()


def backup_database(db_path: Path, backup_dir: Path, label: str) -> Path:
    """Copy the catalog with SQLite's online backup API and return the new file."""
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    target = backup_dir / f"metadata-{label}-{stamp}.sqlite"
    source = sqlite3.connect(db_path)
    try:
        destination = sqlite3.connect(target)
        try:
            source.backup(destination)
        finally:
            destination.close()
    finally:
        source.close()
    return target


def run_migrations(engine: Engine, *, db_path: Path, backup_dir: Path) -> None:
    """Upgrade the catalog to the latest revision.

    Idempotent: a catalog that is already current is left untouched. An
    existing catalog is backed up before any schema change is applied, and
    upgrades never drop user tables.
    """
    head = head_revision()
    before = current_revision(engine)
    if before == head:
        return

    has_tables = bool(inspect(engine).get_table_names())
    if has_tables:
        backup = backup_database(db_path, backup_dir, f"pre-{head}")
        logger.info("catalog backed up before migration", extra={"backup_file": backup.name})

    config = alembic_config()
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
    logger.info("catalog migrated", extra={"from_revision": before, "to_revision": head})


def downgrade(engine: Engine, revision: str) -> None:
    """Downgrade the catalog. Used by tests and manual maintenance only."""
    config = alembic_config()
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, revision)


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(bind=engine, expire_on_commit=False)


def get_session(request: Request) -> Iterator[Session]:
    """FastAPI dependency: one catalog session per request."""
    factory: sessionmaker[Session] = request.app.state.session_factory
    with factory() as session:
        yield session


SessionDep = Annotated[Session, Depends(get_session)]
