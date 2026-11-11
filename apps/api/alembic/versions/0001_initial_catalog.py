"""Initial catalog: file_asset, dataset, dataset_version, job, audit_event.

Revision ID: 0001
Revises:
Create Date: 2026-11-11
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | None = None
depends_on: str | None = None

_PHYSICAL_TABLE_GLOB = "ds_" + "[0-9a-f]" * 32

# A published (ready) version is immutable: none of its columns may change.
_IMMUTABLE_VERSION_TRIGGER = """
CREATE TRIGGER trg_dataset_version_immutable
BEFORE UPDATE ON dataset_version
FOR EACH ROW
WHEN OLD.status = 'ready'
BEGIN
    SELECT RAISE(ABORT, 'dataset_version is immutable once ready');
END
"""

# The identity of a version (owner, number, table) is fixed from creation.
_VERSION_IDENTITY_TRIGGER = """
CREATE TRIGGER trg_dataset_version_identity
BEFORE UPDATE OF id, dataset_id, version_number, physical_table ON dataset_version
FOR EACH ROW
WHEN NEW.id IS NOT OLD.id
    OR NEW.dataset_id IS NOT OLD.dataset_id
    OR NEW.version_number IS NOT OLD.version_number
    OR NEW.physical_table IS NOT OLD.physical_table
BEGIN
    SELECT RAISE(ABORT, 'dataset_version identity cannot change');
END
"""

# The audit trail is append-only.
_AUDIT_NO_UPDATE_TRIGGER = """
CREATE TRIGGER trg_audit_event_no_update
BEFORE UPDATE ON audit_event
BEGIN
    SELECT RAISE(ABORT, 'audit_event is append-only');
END
"""


def upgrade() -> None:
    op.create_table(
        "file_asset",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("display_name", sa.String(255), nullable=False),
        sa.Column("stored_path", sa.String(255), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("format", sa.String(16), nullable=False),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_file_asset"),
        sa.UniqueConstraint("stored_path", name="uq_file_asset_stored_path"),
        sa.CheckConstraint(
            "format IN ('csv', 'xlsx', 'json', 'jsonl', 'parquet')",
            name="ck_file_asset_format_allowed",
        ),
        sa.CheckConstraint("size_bytes >= 0", name="ck_file_asset_size_non_negative"),
        sa.CheckConstraint("length(sha256) = 64", name="ck_file_asset_sha256_length"),
    )
    op.create_index("ix_file_asset_sha256", "file_asset", ["sha256"])

    op.create_table(
        "dataset",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.Column("archived_at", sa.String(32), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_dataset"),
        sa.CheckConstraint("length(trim(name)) > 0", name="ck_dataset_name_not_blank"),
    )
    op.create_index(
        "uq_dataset_name_active",
        "dataset",
        ["name"],
        unique=True,
        sqlite_where=sa.text("archived_at IS NULL"),
    )

    op.create_table(
        "dataset_version",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("dataset_id", sa.String(36), nullable=False),
        sa.Column("version_number", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("physical_table", sa.String(35), nullable=False),
        sa.Column("source_file_id", sa.String(36), nullable=True),
        sa.Column("parent_version_id", sa.String(36), nullable=True),
        sa.Column("row_count", sa.Integer(), nullable=False),
        sa.Column("schema_json", sa.Text(), nullable=False),
        sa.Column("content_sha256", sa.String(64), nullable=True),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_dataset_version"),
        sa.ForeignKeyConstraint(
            ["dataset_id"],
            ["dataset.id"],
            name="fk_dataset_version_dataset_id_dataset",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["source_file_id"],
            ["file_asset.id"],
            name="fk_dataset_version_source_file_id_file_asset",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["parent_version_id"],
            ["dataset_version.id"],
            name="fk_dataset_version_parent_version_id_dataset_version",
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint(
            "dataset_id", "version_number", name="uq_dataset_version_dataset_id_version_number"
        ),
        sa.UniqueConstraint("physical_table", name="uq_dataset_version_physical_table"),
        sa.CheckConstraint(
            "version_number >= 1", name="ck_dataset_version_version_number_positive"
        ),
        sa.CheckConstraint("row_count >= 0", name="ck_dataset_version_row_count_non_negative"),
        sa.CheckConstraint(
            "status IN ('pending', 'ready', 'failed')", name="ck_dataset_version_status_allowed"
        ),
        sa.CheckConstraint(
            f"physical_table GLOB '{_PHYSICAL_TABLE_GLOB}' AND length(physical_table) = 35",
            name="ck_dataset_version_physical_table_format",
        ),
    )
    op.create_index("ix_dataset_version_status", "dataset_version", ["status"])

    op.create_table(
        "job",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("progress", sa.Integer(), nullable=False),
        sa.Column("error_code", sa.String(64), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("result_json", sa.Text(), nullable=True),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.Column("updated_at", sa.String(32), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_job"),
        sa.CheckConstraint(
            "status IN ('queued', 'running', 'succeeded', 'failed', 'interrupted', 'cancelled')",
            name="ck_job_status_allowed",
        ),
        sa.CheckConstraint("progress >= 0 AND progress <= 100", name="ck_job_progress_range"),
    )
    op.create_index("ix_job_status", "job", ["status"])
    op.create_index("ix_job_created_at", "job", ["created_at"])

    op.create_table(
        "audit_event",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("event_type", sa.String(64), nullable=False),
        sa.Column("target_id", sa.String(36), nullable=True),
        sa.Column("metadata_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_audit_event"),
    )
    op.create_index("ix_audit_event_created_at", "audit_event", ["created_at"])
    op.create_index("ix_audit_event_target_id", "audit_event", ["target_id"])

    op.execute(_IMMUTABLE_VERSION_TRIGGER)
    op.execute(_VERSION_IDENTITY_TRIGGER)
    op.execute(_AUDIT_NO_UPDATE_TRIGGER)


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_audit_event_no_update")
    op.execute("DROP TRIGGER IF EXISTS trg_dataset_version_identity")
    op.execute("DROP TRIGGER IF EXISTS trg_dataset_version_immutable")
    op.drop_table("audit_event")
    op.drop_table("job")
    op.drop_table("dataset_version")
    op.drop_table("dataset")
    op.drop_table("file_asset")
