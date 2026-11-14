"""Charts: chart.

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-13
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "chart",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("dataset_version_id", sa.String(36), nullable=False),
        sa.Column("chart_type", sa.String(16), nullable=False),
        sa.Column("config_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.Column("updated_at", sa.String(32), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_chart"),
        sa.ForeignKeyConstraint(
            ["dataset_version_id"],
            ["dataset_version.id"],
            name="fk_chart_dataset_version_id_dataset_version",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("length(trim(name)) > 0", name="ck_chart_name_not_blank"),
        sa.CheckConstraint(
            "chart_type IN ('bar', 'line', 'scatter', 'histogram')",
            name="ck_chart_chart_type_allowed",
        ),
    )
    op.create_index("ix_chart_dataset_version_id", "chart", ["dataset_version_id"])
    op.create_index("ix_chart_updated_at", "chart", ["updated_at"])


def downgrade() -> None:
    op.drop_table("chart")
