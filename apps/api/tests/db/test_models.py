"""Catalog constraints: foreign keys, uniqueness, checks and immutability."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError, StatementError
from sqlalchemy.orm import Session

from app.db.models import (
    AuditEvent,
    Dataset,
    DatasetVersion,
    FileAsset,
    Job,
    JobStatus,
    VersionStatus,
)
from app.db.types import (
    is_physical_table_name,
    new_id,
    new_physical_table_name,
    utcnow,
)


def make_file(**overrides: object) -> FileAsset:
    values: dict[str, object] = {
        "display_name": "sales.csv",
        "stored_path": f"uploads/{new_id()}/original.csv",
        "sha256": "a" * 64,
        "size_bytes": 10,
        "format": "csv",
    }
    values.update(overrides)
    return FileAsset(**values)


def make_dataset(session: Session, name: str = "sales") -> Dataset:
    dataset = Dataset(name=name)
    session.add(dataset)
    session.flush()
    return dataset


def make_version(dataset: Dataset, number: int = 1, **overrides: object) -> DatasetVersion:
    values: dict[str, object] = {
        "dataset_id": dataset.id,
        "version_number": number,
        "physical_table": new_physical_table_name(),
    }
    values.update(overrides)
    return DatasetVersion(**values)


# --- identifiers and types --------------------------------------------------


def test_physical_table_names_are_server_generated_and_safe() -> None:
    names = {new_physical_table_name() for _ in range(50)}

    assert len(names) == 50
    assert all(is_physical_table_name(name) for name in names)


@pytest.mark.parametrize(
    "name",
    [
        "sales",
        "ds_",
        "ds_" + "g" * 32,
        "ds_" + "A" * 32,
        "ds_" + "a" * 31,
        "ds_" + "a" * 33,
        "ds_" + "a" * 32 + "; DROP TABLE dataset",
        " ds_" + "a" * 32,
        "ds_" + "a" * 32 + "\n",
    ],
)
def test_unsafe_physical_table_names_are_rejected(session: Session, name: str) -> None:
    assert not is_physical_table_name(name)

    dataset = make_dataset(session)
    session.add(make_version(dataset, physical_table=name))
    with pytest.raises(IntegrityError):
        session.flush()


def test_timestamps_roundtrip_as_utc(session: Session) -> None:
    kst = timezone(timedelta(hours=9))
    created = datetime(2026, 11, 11, 15, 30, 0, 123456, tzinfo=kst)
    dataset = Dataset(name="sales", created_at=created)
    session.add(dataset)
    session.commit()
    session.expire_all()

    loaded = session.get(Dataset, dataset.id)
    assert loaded is not None
    assert loaded.created_at == created
    assert loaded.created_at.tzinfo == UTC
    stored = session.execute(text("SELECT created_at FROM dataset")).scalar_one()
    assert stored == "2026-11-11T06:30:00.123456+00:00"


def test_naive_timestamps_are_rejected(session: Session) -> None:
    session.add(Dataset(name="sales", created_at=datetime(2026, 1, 1)))

    with pytest.raises(StatementError):
        session.flush()


def test_json_columns_roundtrip_unicode(session: Session) -> None:
    dataset = make_dataset(session)
    schema = {"columns": [{"name": "매출", "type": "int64"}]}
    version = make_version(dataset, schema_json=schema)
    session.add(version)
    session.commit()
    session.expire_all()

    assert session.get(DatasetVersion, version.id).schema_json == schema  # type: ignore[union-attr]
    raw = session.execute(text("SELECT schema_json FROM dataset_version")).scalar_one()
    assert "매출" in raw


# --- foreign keys -----------------------------------------------------------


def test_version_requires_existing_dataset(session: Session) -> None:
    session.add(
        DatasetVersion(
            dataset_id=new_id(), version_number=1, physical_table=new_physical_table_name()
        )
    )

    with pytest.raises(IntegrityError):
        session.flush()


def test_version_requires_existing_source_file(session: Session) -> None:
    dataset = make_dataset(session)
    session.add(make_version(dataset, source_file_id=new_id()))

    with pytest.raises(IntegrityError):
        session.flush()


def test_dataset_with_versions_cannot_be_deleted(session: Session) -> None:
    dataset = make_dataset(session)
    session.add(make_version(dataset))
    session.commit()

    with pytest.raises(IntegrityError):
        session.execute(text("DELETE FROM dataset WHERE id = :id"), {"id": dataset.id})


def test_source_file_in_use_cannot_be_deleted(session: Session) -> None:
    file_asset = make_file()
    session.add(file_asset)
    dataset = make_dataset(session)
    session.flush()
    session.add(make_version(dataset, source_file_id=file_asset.id))
    session.commit()

    with pytest.raises(IntegrityError):
        session.execute(text("DELETE FROM file_asset WHERE id = :id"), {"id": file_asset.id})


# --- uniqueness -------------------------------------------------------------


def test_version_number_is_unique_per_dataset(session: Session) -> None:
    dataset = make_dataset(session)
    other = make_dataset(session, "products")
    session.add_all([make_version(dataset, 1), make_version(other, 1)])
    session.flush()

    session.add(make_version(dataset, 1))
    with pytest.raises(IntegrityError):
        session.flush()


def test_physical_table_is_unique(session: Session) -> None:
    dataset = make_dataset(session)
    table = new_physical_table_name()
    session.add(make_version(dataset, 1, physical_table=table))
    session.flush()

    session.add(make_version(dataset, 2, physical_table=table))
    with pytest.raises(IntegrityError):
        session.flush()


def test_active_dataset_names_are_unique_but_archived_names_can_be_reused(
    session: Session,
) -> None:
    first = make_dataset(session, "sales")
    session.add(Dataset(name="sales"))
    with pytest.raises(IntegrityError):
        session.flush()
    session.rollback()

    first = make_dataset(session, "sales")
    first.archived_at = utcnow()
    session.flush()
    session.add(Dataset(name="sales"))
    session.flush()

    names = session.execute(select(Dataset.name)).scalars().all()
    assert names == ["sales", "sales"]


def test_stored_path_is_unique(session: Session) -> None:
    session.add(make_file(stored_path="uploads/x/original.csv"))
    session.flush()

    session.add(make_file(stored_path="uploads/x/original.csv"))
    with pytest.raises(IntegrityError):
        session.flush()


# --- check constraints ------------------------------------------------------


@pytest.mark.parametrize(
    "overrides",
    [
        {"format": "xlsm"},
        {"format": "exe"},
        {"size_bytes": -1},
        {"sha256": "abc"},
    ],
)
def test_invalid_file_assets_are_rejected(session: Session, overrides: dict[str, object]) -> None:
    session.add(make_file(**overrides))

    with pytest.raises(IntegrityError):
        session.flush()


@pytest.mark.parametrize(
    "overrides",
    [{"version_number": 0}, {"row_count": -1}, {"status": "published"}],
)
def test_invalid_versions_are_rejected(session: Session, overrides: dict[str, object]) -> None:
    dataset = make_dataset(session)
    session.add(make_version(dataset, 1, **overrides))

    with pytest.raises(IntegrityError):
        session.flush()


def test_blank_dataset_name_is_rejected(session: Session) -> None:
    session.add(Dataset(name="   "))

    with pytest.raises(IntegrityError):
        session.flush()


@pytest.mark.parametrize("overrides", [{"status": "done"}, {"progress": 101}, {"progress": -1}])
def test_invalid_jobs_are_rejected(session: Session, overrides: dict[str, object]) -> None:
    session.add(Job(kind="import", **overrides))

    with pytest.raises(IntegrityError):
        session.flush()


def test_job_defaults_and_update_timestamp(session: Session) -> None:
    job = Job(kind="import")
    session.add(job)
    session.commit()
    assert job.status == JobStatus.QUEUED.value
    assert job.progress == 0
    first_update = job.updated_at

    job.status = JobStatus.RUNNING.value
    session.commit()

    assert job.updated_at >= first_update
    assert job.created_at <= job.updated_at


# --- immutability -----------------------------------------------------------


def publish(session: Session, version: DatasetVersion) -> None:
    version.status = VersionStatus.READY.value
    version.row_count = 3
    version.content_sha256 = "b" * 64
    session.commit()


def test_pending_version_can_be_published(session: Session) -> None:
    dataset = make_dataset(session)
    version = make_version(dataset)
    session.add(version)
    session.commit()

    publish(session, version)

    session.expire_all()
    assert session.get(DatasetVersion, version.id).status == "ready"  # type: ignore[union-attr]


@pytest.mark.parametrize(
    ("column", "value"),
    [
        ("row_count", 999),
        ("schema_json", '{"columns":[]}'),
        ("content_sha256", "c" * 64),
        ("status", "pending"),
        ("status", "failed"),
        ("physical_table", "ds_" + "f" * 32),
        ("version_number", 7),
        ("source_file_id", None),
        ("created_at", "2000-01-01T00:00:00.000000+00:00"),
    ],
)
def test_ready_version_cannot_be_modified(session: Session, column: str, value: object) -> None:
    dataset = make_dataset(session)
    version = make_version(dataset)
    session.add(version)
    session.commit()
    publish(session, version)

    # Identity columns are guarded by a second trigger that may fire first.
    with pytest.raises(IntegrityError, match=r"immutable|identity cannot change"):
        session.execute(
            text(f"UPDATE dataset_version SET {column} = :value WHERE id = :id"),  # noqa: S608
            {"value": value, "id": version.id},
        )
    session.rollback()

    session.expire_all()
    reloaded = session.get(DatasetVersion, version.id)
    assert reloaded is not None
    assert (reloaded.status, reloaded.row_count, reloaded.content_sha256) == ("ready", 3, "b" * 64)


@pytest.mark.parametrize(
    ("column", "value"),
    [("physical_table", "ds_" + "f" * 32), ("version_number", 2), ("id", "other-id")],
)
def test_pending_version_identity_cannot_change(
    session: Session, column: str, value: object
) -> None:
    dataset = make_dataset(session)
    version = make_version(dataset)
    session.add(version)
    session.commit()

    with pytest.raises(IntegrityError, match="identity"):
        session.execute(
            text(f"UPDATE dataset_version SET {column} = :value WHERE id = :id"),  # noqa: S608
            {"value": value, "id": version.id},
        )


def test_audit_events_are_append_only(session: Session) -> None:
    event = AuditEvent(event_type="dataset.created", target_id=new_id(), metadata_json={"n": 1})
    session.add(event)
    session.commit()

    with pytest.raises(IntegrityError, match="append-only"):
        session.execute(text("UPDATE audit_event SET event_type = 'tampered'"))
