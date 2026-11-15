"""Export files: export_file.

Revision ID: 0006
Revises: 0005
Create Date: 2026-11-15
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "export_file",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("dataset_version_id", sa.String(36), nullable=False),
        sa.Column("format", sa.String(16), nullable=False),
        sa.Column("policy_version", sa.Integer(), nullable=False),
        sa.Column("stored_path", sa.String(255), nullable=False),
        sa.Column("file_name", sa.String(255), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("row_count", sa.Integer(), nullable=False),
        sa.Column("guarded_cells", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_export_file"),
        sa.ForeignKeyConstraint(
            ["dataset_version_id"],
            ["dataset_version.id"],
            name="fk_export_file_dataset_version_id_dataset_version",
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint("stored_path", name="uq_export_file_stored_path"),
        sa.UniqueConstraint(
            "dataset_version_id",
            "format",
            "policy_version",
            name="uq_export_file_dataset_version_id_format_policy_version",
        ),
        sa.CheckConstraint("format IN ('csv', 'parquet')", name="ck_export_file_format_allowed"),
        sa.CheckConstraint("size_bytes >= 0", name="ck_export_file_size_non_negative"),
        sa.CheckConstraint("row_count >= 0", name="ck_export_file_row_count_non_negative"),
        sa.CheckConstraint("guarded_cells >= 0", name="ck_export_file_guarded_cells_non_negative"),
        sa.CheckConstraint("length(sha256) = 64", name="ck_export_file_sha256_length"),
    )


def downgrade() -> None:
    op.drop_table("export_file")
