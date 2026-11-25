"""Migration behaviour on disposable databases."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from alembic.autogenerate import compare_metadata
from alembic.runtime.migration import MigrationContext
from sqlalchemy import Engine, inspect, text

from app.db.models import Base
from app.db.sqlite import (
    create_sqlite_engine,
    current_revision,
    downgrade,
    head_revision,
    run_migrations,
)

CATALOG_TABLES = {
    "file_asset",
    "dataset",
    "dataset_version",
    "job",
    "audit_event",
    "pipeline",
    "pipeline_revision",
    "pipeline_run",
    "chart",
    "dashboard",
    "dashboard_widget",
    "quality_report",
    "export_file",
    "saved_query",
}
TRIGGERS = {
    "trg_dataset_version_immutable",
    "trg_dataset_version_identity",
    "trg_audit_event_no_update",
    "trg_pipeline_revision_immutable",
    "trg_pipeline_run_final",
}


def table_names(engine: Engine) -> set[str]:
    return set(inspect(engine).get_table_names())


def trigger_names(engine: Engine) -> set[str]:
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT name FROM sqlite_master WHERE type = 'trigger'"))
        return {row[0] for row in rows}


def test_upgrade_creates_catalog(engine: Engine, db_path: Path, backup_dir: Path) -> None:
    assert current_revision(engine) is None

    run_migrations(engine, db_path=db_path, backup_dir=backup_dir)

    assert current_revision(engine) == head_revision()
    assert table_names(engine) >= CATALOG_TABLES
    assert trigger_names(engine) == TRIGGERS


def test_first_boot_needs_no_backup(engine: Engine, db_path: Path, backup_dir: Path) -> None:
    run_migrations(engine, db_path=db_path, backup_dir=backup_dir)

    assert not backup_dir.exists()


def test_upgrade_is_idempotent(migrated_engine: Engine, db_path: Path, backup_dir: Path) -> None:
    with migrated_engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO dataset (id, name, description, created_at) "
                "VALUES ('d1', 'sales', '', '2026-01-01T00:00:00.000000+00:00')"
            )
        )

    run_migrations(migrated_engine, db_path=db_path, backup_dir=backup_dir)
    run_migrations(migrated_engine, db_path=db_path, backup_dir=backup_dir)

    with migrated_engine.connect() as connection:
        assert connection.execute(text("SELECT name FROM dataset")).scalars().all() == ["sales"]
    assert not backup_dir.exists()


def test_models_match_migrations(migrated_engine: Engine) -> None:
    """The ORM models and the migration chain must describe the same schema."""
    with migrated_engine.connect() as connection:
        context = MigrationContext.configure(connection, opts={"compare_type": True})
        differences = compare_metadata(context, Base.metadata)

    assert differences == []


def test_downgrade_then_upgrade_roundtrip(
    migrated_engine: Engine, db_path: Path, backup_dir: Path
) -> None:
    downgrade(migrated_engine, "base")

    assert table_names(migrated_engine) & CATALOG_TABLES == set()
    assert trigger_names(migrated_engine) == set()
    assert current_revision(migrated_engine) is None

    run_migrations(migrated_engine, db_path=db_path, backup_dir=backup_dir)

    assert table_names(migrated_engine) >= CATALOG_TABLES
    assert trigger_names(migrated_engine) == TRIGGERS


def test_existing_catalog_is_backed_up_before_upgrade(
    migrated_engine: Engine, db_path: Path, backup_dir: Path
) -> None:
    # A database that already has tables but is behind head must be copied first.
    with migrated_engine.begin() as connection:
        connection.execute(text("CREATE TABLE user_notes (body TEXT)"))
        connection.execute(text("INSERT INTO user_notes VALUES ('keep me')"))
    downgrade(migrated_engine, "base")

    run_migrations(migrated_engine, db_path=db_path, backup_dir=backup_dir)

    backups = list(backup_dir.glob("metadata-pre-*.sqlite"))
    assert len(backups) == 1
    with sqlite3.connect(backups[0]) as backup:
        assert backup.execute("SELECT body FROM user_notes").fetchall() == [("keep me",)]
    # Unknown tables are never dropped by an upgrade.
    with migrated_engine.connect() as connection:
        assert connection.execute(text("SELECT body FROM user_notes")).scalar_one() == "keep me"


def test_upgrade_from_previous_revision_keeps_existing_rows(
    migrated_engine: Engine, db_path: Path, backup_dir: Path
) -> None:
    """A catalog created by an older release gains the new tables without losing data."""
    downgrade(migrated_engine, "0001")
    assert "pipeline" not in table_names(migrated_engine)
    with migrated_engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO dataset (id, name, description, created_at) "
                "VALUES ('d1', 'sales', '', '2026-01-01T00:00:00.000000+00:00')"
            )
        )

    run_migrations(migrated_engine, db_path=db_path, backup_dir=backup_dir)

    assert current_revision(migrated_engine) == head_revision()
    assert table_names(migrated_engine) >= CATALOG_TABLES
    assert trigger_names(migrated_engine) == TRIGGERS
    with migrated_engine.connect() as connection:
        assert connection.execute(text("SELECT name FROM dataset")).scalars().all() == ["sales"]
    assert len(list(backup_dir.glob("metadata-pre-*.sqlite"))) == 1


def test_data_survives_engine_restart(db_path: Path, backup_dir: Path) -> None:
    first = create_sqlite_engine(db_path)
    run_migrations(first, db_path=db_path, backup_dir=backup_dir)
    with first.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO dataset (id, name, description, created_at) "
                "VALUES ('d1', 'sales', '', '2026-01-01T00:00:00.000000+00:00')"
            )
        )
    first.dispose()

    second = create_sqlite_engine(db_path)
    try:
        run_migrations(second, db_path=db_path, backup_dir=backup_dir)
        with second.connect() as connection:
            assert connection.execute(text("SELECT id FROM dataset")).scalars().all() == ["d1"]
            assert connection.execute(text("PRAGMA foreign_keys")).scalar_one() == 1
            assert connection.execute(text("PRAGMA journal_mode")).scalar_one() == "wal"
    finally:
        second.dispose()
