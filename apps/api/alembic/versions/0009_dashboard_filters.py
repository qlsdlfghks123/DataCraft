"""Shared dashboard filters and table widgets: dashboard.filters_json, dashboard_widget.display.

Revision ID: 0009
Revises: 0008
Create Date: 2026-11-29
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.add_column(
        "dashboard",
        sa.Column(
            "filters_json",
            sa.Text(),
            nullable=False,
            server_default='{"schema_version": 1, "filters": []}',
        ),
    )
    op.add_column(
        "dashboard_widget",
        sa.Column("display", sa.String(8), nullable=False, server_default="chart"),
    )


def downgrade() -> None:
    with op.batch_alter_table("dashboard_widget") as batch:
        batch.drop_column("display")
    with op.batch_alter_table("dashboard") as batch:
        batch.drop_column("filters_json")
