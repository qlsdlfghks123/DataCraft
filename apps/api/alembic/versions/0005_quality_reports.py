"""Data quality reports: quality_report.

Revision ID: 0005
Revises: 0004
Create Date: 2026-11-15
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "quality_report",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("dataset_version_id", sa.String(36), nullable=False),
        sa.Column("rules_key", sa.String(64), nullable=False),
        sa.Column("rules_json", sa.Text(), nullable=False),
        sa.Column("results_json", sa.Text(), nullable=False),
        sa.Column("duration_ms", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_quality_report"),
        # A report is derived from its version and goes with it.
        sa.ForeignKeyConstraint(
            ["dataset_version_id"],
            ["dataset_version.id"],
            name="fk_quality_report_dataset_version_id_dataset_version",
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "dataset_version_id", "rules_key", name="uq_quality_report_dataset_version_id_rules_key"
        ),
        sa.CheckConstraint("length(rules_key) = 64", name="ck_quality_report_rules_key_length"),
        sa.CheckConstraint("duration_ms >= 0", name="ck_quality_report_duration_non_negative"),
    )


def downgrade() -> None:
    op.drop_table("quality_report")
