"""Pipelines: pipeline, pipeline_revision, pipeline_run.

Revision ID: 0002
Revises: 0001
Create Date: 2026-11-12
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | None = None
depends_on: str | None = None

# A saved revision is a permanent record of what a run executed.
_REVISION_IMMUTABLE_TRIGGER = """
CREATE TRIGGER trg_pipeline_revision_immutable
BEFORE UPDATE ON pipeline_revision
BEGIN
    SELECT RAISE(ABORT, 'pipeline_revision is immutable');
END
"""

# A finished run keeps its recorded inputs, output and outcome.
_RUN_FINAL_TRIGGER = """
CREATE TRIGGER trg_pipeline_run_final
BEFORE UPDATE ON pipeline_run
FOR EACH ROW
WHEN OLD.status IN ('succeeded', 'failed', 'interrupted', 'cancelled')
BEGIN
    SELECT RAISE(ABORT, 'pipeline_run is final once finished');
END
"""


def upgrade() -> None:
    op.create_table(
        "pipeline",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("current_revision_id", sa.String(36), nullable=True),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.Column("updated_at", sa.String(32), nullable=False),
        sa.Column("archived_at", sa.String(32), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_pipeline"),
        # SQLite accepts a reference to a table that is created just below.
        sa.ForeignKeyConstraint(
            ["current_revision_id"],
            ["pipeline_revision.id"],
            name="fk_pipeline_current_revision_id_pipeline_revision",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint("length(trim(name)) > 0", name="ck_pipeline_name_not_blank"),
    )
    op.create_index(
        "uq_pipeline_name_active",
        "pipeline",
        ["name"],
        unique=True,
        sqlite_where=sa.text("archived_at IS NULL"),
    )

    op.create_table(
        "pipeline_revision",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("pipeline_id", sa.String(36), nullable=False),
        sa.Column("revision_number", sa.Integer(), nullable=False),
        sa.Column("graph_json", sa.Text(), nullable=False),
        sa.Column("created_at", sa.String(32), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_pipeline_revision"),
        sa.ForeignKeyConstraint(
            ["pipeline_id"],
            ["pipeline.id"],
            name="fk_pipeline_revision_pipeline_id_pipeline",
            ondelete="RESTRICT",
        ),
        sa.UniqueConstraint(
            "pipeline_id",
            "revision_number",
            name="uq_pipeline_revision_pipeline_id_revision_number",
        ),
        sa.CheckConstraint(
            "revision_number >= 1", name="ck_pipeline_revision_revision_number_positive"
        ),
    )

    op.create_table(
        "pipeline_run",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("revision_id", sa.String(36), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("inputs_json", sa.Text(), nullable=False),
        sa.Column("output_version_id", sa.String(36), nullable=True),
        sa.Column("details_json", sa.Text(), nullable=False),
        sa.Column("error_code", sa.String(64), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("started_at", sa.String(32), nullable=False),
        sa.Column("ended_at", sa.String(32), nullable=True),
        sa.PrimaryKeyConstraint("id", name="pk_pipeline_run"),
        sa.ForeignKeyConstraint(
            ["revision_id"],
            ["pipeline_revision.id"],
            name="fk_pipeline_run_revision_id_pipeline_revision",
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["output_version_id"],
            ["dataset_version.id"],
            name="fk_pipeline_run_output_version_id_dataset_version",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint(
            "status IN ('queued', 'running', 'succeeded', 'failed', 'interrupted', 'cancelled')",
            name="ck_pipeline_run_status_allowed",
        ),
    )
    op.create_index("ix_pipeline_run_revision_id", "pipeline_run", ["revision_id"])
    op.create_index("ix_pipeline_run_status", "pipeline_run", ["status"])
    op.create_index("ix_pipeline_run_output_version_id", "pipeline_run", ["output_version_id"])

    op.execute(_REVISION_IMMUTABLE_TRIGGER)
    op.execute(_RUN_FINAL_TRIGGER)


def downgrade() -> None:
    op.execute("DROP TRIGGER IF EXISTS trg_pipeline_run_final")
    op.execute("DROP TRIGGER IF EXISTS trg_pipeline_revision_immutable")
    op.drop_table("pipeline_run")
    op.drop_table("pipeline_revision")
    op.drop_table("pipeline")
