"""Saved queries: saved_query.

Revision ID: 0007
Revises: 0006
Create Date: 2026-11-25
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "saved_query",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("sql", sa.Text(), nullable=False),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.Column("updated_at", sa.String(32), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_saved_query"),
        sa.UniqueConstraint("name", name="uq_saved_query_name"),
        sa.CheckConstraint("length(trim(name)) > 0", name="ck_saved_query_name_not_blank"),
        sa.CheckConstraint("length(sql) > 0", name="ck_saved_query_sql_not_empty"),
    )
    op.create_index("ix_saved_query_updated_at", "saved_query", ["updated_at"])


def downgrade() -> None:
    op.drop_index("ix_saved_query_updated_at", table_name="saved_query")
    op.drop_table("saved_query")
