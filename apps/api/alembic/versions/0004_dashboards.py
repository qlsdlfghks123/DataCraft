"""Dashboards: dashboard, dashboard_widget.

Revision ID: 0004
Revises: 0003
Create Date: 2026-11-14
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "dashboard",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.Column("updated_at", sa.String(32), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_dashboard"),
        sa.CheckConstraint("length(trim(name)) > 0", name="ck_dashboard_name_not_blank"),
    )
    op.create_index("ix_dashboard_updated_at", "dashboard", ["updated_at"])

    op.create_table(
        "dashboard_widget",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("dashboard_id", sa.String(36), nullable=False),
        sa.Column("chart_id", sa.String(36), nullable=False),
        sa.Column("x", sa.Integer(), nullable=False),
        sa.Column("y", sa.Integer(), nullable=False),
        sa.Column("w", sa.Integer(), nullable=False),
        sa.Column("h", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_dashboard_widget"),
        sa.ForeignKeyConstraint(
            ["dashboard_id"],
            ["dashboard.id"],
            name="fk_dashboard_widget_dashboard_id_dashboard",
            ondelete="CASCADE",
        ),
        # A chart shown on a dashboard cannot be deleted from under it.
        sa.ForeignKeyConstraint(
            ["chart_id"],
            ["chart.id"],
            name="fk_dashboard_widget_chart_id_chart",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("x >= 0 AND y >= 0", name="ck_dashboard_widget_position_non_negative"),
        sa.CheckConstraint("w >= 1 AND h >= 1", name="ck_dashboard_widget_size_positive"),
        sa.CheckConstraint("x + w <= 12", name="ck_dashboard_widget_within_grid"),
    )
    op.create_index("ix_dashboard_widget_dashboard_id", "dashboard_widget", ["dashboard_id"])
    op.create_index("ix_dashboard_widget_chart_id", "dashboard_widget", ["chart_id"])


def downgrade() -> None:
    op.drop_table("dashboard_widget")
    op.drop_table("dashboard")
