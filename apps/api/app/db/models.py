"""SQLite catalog models (metadata only; dataset rows live in DuckDB).

Schema changes must ship with an Alembic revision. ``tests/db`` verifies that
these models and the migrations describe the same schema.
"""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    MetaData,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

from app.db.types import PHYSICAL_TABLE_GLOB, JSONText, UTCDateTime, new_id, utcnow

NAMING_CONVENTION = {
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


class FileFormat(StrEnum):
    CSV = "csv"
    XLSX = "xlsx"
    JSON = "json"
    JSONL = "jsonl"
    PARQUET = "parquet"


class VersionStatus(StrEnum):
    PENDING = "pending"
    READY = "ready"
    FAILED = "failed"


class JobStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    INTERRUPTED = "interrupted"
    CANCELLED = "cancelled"


def _in_list(column: str, enum: type[StrEnum]) -> str:
    values = ", ".join(f"'{member.value}'" for member in enum)
    return f"{column} IN ({values})"


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)


class FileAsset(Base):
    """An uploaded original file. ``stored_path`` is relative to the storage root."""

    __tablename__ = "file_asset"
    __table_args__ = (
        CheckConstraint(_in_list("format", FileFormat), name="format_allowed"),
        CheckConstraint("size_bytes >= 0", name="size_non_negative"),
        CheckConstraint("length(sha256) = 64", name="sha256_length"),
        Index("ix_file_asset_sha256", "sha256"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    display_name: Mapped[str] = mapped_column(String(255))
    stored_path: Mapped[str] = mapped_column(String(255), unique=True)
    sha256: Mapped[str] = mapped_column(String(64))
    size_bytes: Mapped[int] = mapped_column(Integer)
    format: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Dataset(Base):
    """A logical dataset: a name plus one or more immutable versions."""

    __tablename__ = "dataset"
    __table_args__ = (
        CheckConstraint("length(trim(name)) > 0", name="name_not_blank"),
        # Names are unique among datasets that are not archived.
        Index(
            "uq_dataset_name_active",
            "name",
            unique=True,
            sqlite_where=text("archived_at IS NULL"),
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    archived_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)

    versions: Mapped[list[DatasetVersion]] = relationship(
        back_populates="dataset", order_by="DatasetVersion.version_number"
    )


class DatasetVersion(Base):
    """One immutable version of a dataset, backed by a DuckDB table.

    A version starts as ``pending`` while its table is loaded and is published
    by switching to ``ready``. A database trigger (see the initial migration)
    rejects any later change to a ready version.
    """

    __tablename__ = "dataset_version"
    __table_args__ = (
        UniqueConstraint("dataset_id", "version_number"),
        CheckConstraint("version_number >= 1", name="version_number_positive"),
        CheckConstraint("row_count >= 0", name="row_count_non_negative"),
        CheckConstraint(_in_list("status", VersionStatus), name="status_allowed"),
        CheckConstraint(
            f"physical_table GLOB '{PHYSICAL_TABLE_GLOB}' AND length(physical_table) = 35",
            name="physical_table_format",
        ),
        Index("ix_dataset_version_status", "status"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    dataset_id: Mapped[str] = mapped_column(ForeignKey("dataset.id", ondelete="RESTRICT"))
    version_number: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16), default=VersionStatus.PENDING.value)
    physical_table: Mapped[str] = mapped_column(String(35), unique=True)
    source_file_id: Mapped[str | None] = mapped_column(
        ForeignKey("file_asset.id", ondelete="RESTRICT"), default=None
    )
    parent_version_id: Mapped[str | None] = mapped_column(
        ForeignKey("dataset_version.id", ondelete="RESTRICT"), default=None
    )
    row_count: Mapped[int] = mapped_column(Integer, default=0)
    schema_json: Mapped[Any] = mapped_column(JSONText, default=dict)
    content_sha256: Mapped[str | None] = mapped_column(String(64), default=None)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)

    dataset: Mapped[Dataset] = relationship(back_populates="versions")
    source_file: Mapped[FileAsset | None] = relationship()


class Job(Base):
    """State of a long-running operation (import, pipeline run, export)."""

    __tablename__ = "job"
    __table_args__ = (
        CheckConstraint(_in_list("status", JobStatus), name="status_allowed"),
        CheckConstraint("progress >= 0 AND progress <= 100", name="progress_range"),
        Index("ix_job_status", "status"),
        Index("ix_job_created_at", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    kind: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16), default=JobStatus.QUEUED.value)
    progress: Mapped[int] = mapped_column(Integer, default=0)
    # Stable error code plus a user-safe message; never raw exception text.
    error_code: Mapped[str | None] = mapped_column(String(64), default=None)
    error_message: Mapped[str | None] = mapped_column(Text, default=None)
    result_json: Mapped[Any] = mapped_column(JSONText, default=None, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class Pipeline(Base):
    """A saved transformation graph. Its content lives in immutable revisions."""

    __tablename__ = "pipeline"
    __table_args__ = (
        CheckConstraint("length(trim(name)) > 0", name="name_not_blank"),
        Index(
            "uq_pipeline_name_active",
            "name",
            unique=True,
            sqlite_where=text("archived_at IS NULL"),
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    # Set right after the first revision is inserted (the two rows refer to each other).
    current_revision_id: Mapped[str | None] = mapped_column(
        ForeignKey("pipeline_revision.id", ondelete="RESTRICT", use_alter=True), default=None
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)
    archived_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)


class PipelineRevision(Base):
    """An immutable snapshot of a pipeline graph (a trigger rejects updates)."""

    __tablename__ = "pipeline_revision"
    __table_args__ = (
        UniqueConstraint("pipeline_id", "revision_number"),
        CheckConstraint("revision_number >= 1", name="revision_number_positive"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    pipeline_id: Mapped[str] = mapped_column(ForeignKey("pipeline.id", ondelete="RESTRICT"))
    revision_number: Mapped[int] = mapped_column(Integer)
    graph_json: Mapped[Any] = mapped_column(JSONText)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class PipelineRun(Base):
    """One execution of a pipeline revision, with its inputs and its output."""

    __tablename__ = "pipeline_run"
    __table_args__ = (
        CheckConstraint(_in_list("status", JobStatus), name="status_allowed"),
        Index("ix_pipeline_run_revision_id", "revision_id"),
        Index("ix_pipeline_run_status", "status"),
        Index("ix_pipeline_run_output_version_id", "output_version_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    revision_id: Mapped[str] = mapped_column(
        ForeignKey("pipeline_revision.id", ondelete="RESTRICT")
    )
    status: Mapped[str] = mapped_column(String(16), default=JobStatus.QUEUED.value)
    # Exact dataset versions read by the run: [{"node_id", "dataset_version_id"}].
    inputs_json: Mapped[Any] = mapped_column(JSONText, default=list)
    output_version_id: Mapped[str | None] = mapped_column(
        ForeignKey("dataset_version.id", ondelete="RESTRICT"), default=None
    )
    details_json: Mapped[Any] = mapped_column(JSONText, default=dict)
    error_code: Mapped[str | None] = mapped_column(String(64), default=None)
    error_message: Mapped[str | None] = mapped_column(Text, default=None)
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=None)


CHART_TYPES = ("bar", "line", "scatter", "histogram")


class Chart(Base):
    """A saved chart: a typed configuration over one published dataset version."""

    __tablename__ = "chart"
    __table_args__ = (
        CheckConstraint("length(trim(name)) > 0", name="name_not_blank"),
        CheckConstraint(
            "chart_type IN (" + ", ".join(f"'{kind}'" for kind in CHART_TYPES) + ")",
            name="chart_type_allowed",
        ),
        Index("ix_chart_dataset_version_id", "dataset_version_id"),
        Index("ix_chart_updated_at", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200))
    # A version that a chart shows cannot be removed from the catalog.
    dataset_version_id: Mapped[str] = mapped_column(
        ForeignKey("dataset_version.id", ondelete="RESTRICT")
    )
    chart_type: Mapped[str] = mapped_column(String(16))
    # {"schema_version": 1, "config": {...}} - see app.domain.charts.
    config_json: Mapped[Any] = mapped_column(JSONText)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class Dashboard(Base):
    """A named layout of saved charts. Its widgets are rows of ``dashboard_widget``."""

    __tablename__ = "dashboard"
    __table_args__ = (
        CheckConstraint("length(trim(name)) > 0", name="name_not_blank"),
        Index("ix_dashboard_updated_at", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200))
    # ``{"schema_version": 1, "filters": [...]}`` (app.domain.dashboard_filters, T43).
    filters_json: Mapped[Any] = mapped_column(
        JSONText, default=lambda: {"schema_version": 1, "filters": []}
    )
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class DashboardWidget(Base):
    """One chart placed on a dashboard's 12-column grid (units: columns and rows)."""

    __tablename__ = "dashboard_widget"
    __table_args__ = (
        CheckConstraint("x >= 0 AND y >= 0", name="position_non_negative"),
        CheckConstraint("w >= 1 AND h >= 1", name="size_positive"),
        CheckConstraint("x + w <= 12", name="within_grid"),
        Index("ix_dashboard_widget_dashboard_id", "dashboard_id"),
        Index("ix_dashboard_widget_chart_id", "chart_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    dashboard_id: Mapped[str] = mapped_column(ForeignKey("dashboard.id", ondelete="CASCADE"))
    # A chart that a dashboard shows cannot be deleted.
    chart_id: Mapped[str] = mapped_column(ForeignKey("chart.id", ondelete="RESTRICT"))
    x: Mapped[int] = mapped_column(Integer)
    y: Mapped[int] = mapped_column(Integer)
    w: Mapped[int] = mapped_column(Integer)
    h: Mapped[int] = mapped_column(Integer)
    # ``chart`` draws the chart; ``table`` shows its numbers as a table (T43).
    display: Mapped[str] = mapped_column(String(8), default="chart")


class QualityReport(Base):
    """A stored data quality report of one dataset version under one set of rules.

    A version never changes, so the report of a version under the same rules
    (``rules_key``) is computed once. It is derived data: removing a version
    removes its reports.
    """

    __tablename__ = "quality_report"
    __table_args__ = (
        UniqueConstraint("dataset_version_id", "rules_key"),
        CheckConstraint("length(rules_key) = 64", name="rules_key_length"),
        CheckConstraint("duration_ms >= 0", name="duration_non_negative"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    dataset_version_id: Mapped[str] = mapped_column(
        ForeignKey("dataset_version.id", ondelete="CASCADE")
    )
    # SHA-256 of the canonical rules document (app.domain.quality.QualityRules.key).
    rules_key: Mapped[str] = mapped_column(String(64))
    rules_json: Mapped[Any] = mapped_column(JSONText)
    # Counts, statistics and messages only; at most a few example values.
    results_json: Mapped[Any] = mapped_column(JSONText)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class ExportFile(Base):
    """A file written from one dataset version (``<storage>/exports/<id>.<ext>``).

    ``stored_path`` is relative to the storage root and always generated by
    the server; ``file_name`` is only the name offered to the browser.
    """

    __tablename__ = "export_file"
    __table_args__ = (
        UniqueConstraint("dataset_version_id", "format", "policy_version"),
        CheckConstraint("format IN ('csv', 'parquet')", name="format_allowed"),
        CheckConstraint("size_bytes >= 0", name="size_non_negative"),
        CheckConstraint("row_count >= 0", name="row_count_non_negative"),
        CheckConstraint("guarded_cells >= 0", name="guarded_cells_non_negative"),
        CheckConstraint("length(sha256) = 64", name="sha256_length"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    # An exported version stays in the catalog while its files are recorded.
    dataset_version_id: Mapped[str] = mapped_column(
        ForeignKey("dataset_version.id", ondelete="RESTRICT")
    )
    format: Mapped[str] = mapped_column(String(16))
    policy_version: Mapped[int] = mapped_column(Integer)
    stored_path: Mapped[str] = mapped_column(String(255), unique=True)
    file_name: Mapped[str] = mapped_column(String(255))
    size_bytes: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    row_count: Mapped[int] = mapped_column(Integer)
    # CSV text cells written with a leading apostrophe (formula guard).
    guarded_cells: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class SavedQuery(Base):
    """SQL text the user saved under a name (T33, ADR-024). Never run on saving."""

    __tablename__ = "saved_query"
    __table_args__ = (
        UniqueConstraint("name"),
        CheckConstraint("length(trim(name)) > 0", name="name_not_blank"),
        CheckConstraint("length(sql) > 0", name="sql_not_empty"),
        Index("ix_saved_query_updated_at", "updated_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(100))
    sql: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class DatasetExpectation(Base):
    """Rules every version of a dataset should meet (T42, ADR-028).

    One row per dataset; checking a version computes the result again (a
    version never changes, the rules may). Removing the dataset is not
    possible (archive only), so the rules stay with it.
    """

    __tablename__ = "dataset_expectation"

    dataset_id: Mapped[str] = mapped_column(
        ForeignKey("dataset.id", ondelete="CASCADE"), primary_key=True
    )
    # ``{"schema_version": 1, "rules": [...]}`` (app.domain.pipeline.ExpectationRule).
    rules_json: Mapped[Any] = mapped_column(JSONText)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, onupdate=utcnow)


class AuditEvent(Base):
    """Append-only trail of catalog changes. Never stores dataset rows."""

    __tablename__ = "audit_event"
    __table_args__ = (
        Index("ix_audit_event_created_at", "created_at"),
        Index("ix_audit_event_target_id", "target_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    event_type: Mapped[str] = mapped_column(String(64))
    target_id: Mapped[str | None] = mapped_column(String(36), default=None)
    metadata_json: Mapped[Any] = mapped_column(JSONText, default=dict)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
