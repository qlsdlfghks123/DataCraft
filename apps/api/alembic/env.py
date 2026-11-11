"""Alembic environment for the SQLite metadata catalog.

The application passes an open connection through ``config.attributes`` at
startup. For manual CLI use (``alembic -c alembic.ini ...``) the database path
is taken from ``DATACRAFT_STORAGE_DIR``.
"""

from __future__ import annotations

from alembic import context
from sqlalchemy import Connection

from app.core.config import Settings
from app.db.models import Base
from app.db.sqlite import METADATA_FILENAME, create_sqlite_engine

target_metadata = Base.metadata


def _run(connection: Connection) -> None:
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        render_as_batch=True,  # SQLite cannot ALTER most things in place
        compare_type=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connection = context.config.attributes.get("connection")
    if connection is not None:
        _run(connection)
        return

    settings = Settings()
    settings.storage_dir.mkdir(parents=True, exist_ok=True)
    engine = create_sqlite_engine(settings.storage_dir / METADATA_FILENAME)
    try:
        with engine.begin() as owned_connection:
            _run(owned_connection)
    finally:
        engine.dispose()


if context.is_offline_mode():
    raise RuntimeError("offline (SQL script) migrations are not supported")
run_migrations_online()
