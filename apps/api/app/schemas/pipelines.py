"""Pipeline API contracts."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import Field
from sqlalchemy.orm import Session

from app.db.models import DatasetVersion, JobStatus, Pipeline, PipelineRevision, PipelineRun
from app.domain.graph import GraphIssue
from app.domain.nodes import ColumnSchema
from app.domain.pipeline import NodeId, PipelineGraph, UuidText
from app.schemas.common import ApiModel
from app.schemas.datasets import ColumnType
from app.services.transformations import NodeRowCounts, ValidationResult
from app.workers.jobs import JobRunner

PipelineName = Annotated[str, Field(min_length=1, max_length=200)]
Description = Annotated[str, Field(max_length=2000)]
RunStatus = Literal["queued", "running", "succeeded", "failed", "interrupted", "cancelled"]
RunStage = Literal["queued", "reading", "computing", "storing"]


class PipelineCreate(ApiModel):
    name: PipelineName
    description: Description = ""
    graph: PipelineGraph


class PipelineUpdate(ApiModel):
    """Fields left out are not changed. A changed graph becomes a new revision."""

    name: PipelineName | None = None
    description: Description | None = None
    graph: PipelineGraph | None = None


class RevisionOut(ApiModel):
    id: str
    revision_number: int
    created_at: datetime
    graph: PipelineGraph


class PipelineOut(ApiModel):
    id: str
    name: str
    description: str
    created_at: datetime
    updated_at: datetime
    current_revision: RevisionOut


class RunInputOut(ApiModel):
    node_id: str
    dataset_version_id: str


class RunProgressOut(ApiModel):
    """How far a run has got. Steps: read each input, prepare each join, compute, store."""

    stage: RunStage
    completed_steps: int
    total_steps: int
    percent: int


class RunOut(ApiModel):
    """One execution: what ran, on which inputs, and what it produced."""

    id: str
    pipeline_id: str
    revision_id: str
    revision_number: int
    # queued -> running -> succeeded | failed | cancelled | interrupted.
    status: RunStatus
    # Null for a run that was refused before it was queued.
    progress: RunProgressOut | None
    # True from the moment a running run was asked to stop until it has stopped.
    cancel_requested: bool
    # The run this one repeats, when it was started with "retry".
    retry_of: str | None
    # Things worth knowing about a result that is still correct (for example
    # a join that multiplied rows).
    warnings: list[str]
    inputs: list[RunInputOut]
    output_dataset_id: str | None
    output_version_id: str | None
    # True when the result equalled the dataset's latest version, so no copy was stored.
    reused_existing_version: bool | None
    row_count: int | None
    error_code: str | None
    error_message: str | None
    started_at: datetime
    ended_at: datetime | None


class PipelineSummaryOut(ApiModel):
    id: str
    name: str
    description: str
    created_at: datetime
    updated_at: datetime
    revision_number: int
    last_run: RunOut | None


class PipelineListOut(ApiModel):
    items: list[PipelineSummaryOut]
    total: int
    offset: int
    limit: int


class ValidateRequest(ApiModel):
    """Validate this graph instead of the saved one (for unsaved edits)."""

    graph: PipelineGraph | None = None


class GraphIssueOut(ApiModel):
    code: str
    message: str
    node_id: str | None
    field: str | None
    # ``incomplete``: something is not chosen, entered or connected yet (the
    # graph is still being set up). ``error``: a setting or connection to fix.
    # Both block a run.
    kind: Literal["incomplete", "error"]


class SchemaColumnOut(ApiModel):
    name: str
    type: ColumnType


class ValidationOut(ApiModel):
    valid: bool
    issues: list[GraphIssueOut]
    # Columns the output would have; empty while the graph is invalid.
    output_columns: list[SchemaColumnOut]
    # Output columns of every node that could be typed, keyed by node id. The
    # editor uses the schema of a node's input to offer column choices.
    node_schemas: dict[str, list[SchemaColumnOut]]
    # Node ids in the order they would run (each after the nodes it reads
    # from). Empty while the graph has a cycle.
    execution_order: list[str]


class RowCountRequest(ApiModel):
    """Count rows around one node of this (possibly unsaved) graph."""

    graph: PipelineGraph
    node_id: NodeId


class InputRowsOut(ApiModel):
    handle: str
    # The node connected to this input.
    node_id: str
    # Null while the node feeding this input is not set up.
    rows: int | None


class RowCountsOut(ApiModel):
    """Rows reaching each connected input of a node and rows it passes on."""

    node_id: str
    inputs: list[InputRowsOut]
    # For a result node: the rows it would store. Null while the node is not set up.
    output_rows: int | None


class RunRequest(ApiModel):
    """Run this revision instead of the current one."""

    revision_id: UuidText | None = None


class RunListOut(ApiModel):
    items: list[RunOut]


class RecentRunOut(ApiModel):
    """A run with the name of its pipeline, for a list across pipelines."""

    pipeline_name: str
    run: RunOut


class RecentRunListOut(ApiModel):
    items: list[RecentRunOut]


def revision_out(revision: PipelineRevision) -> RevisionOut:
    return RevisionOut(
        id=revision.id,
        revision_number=revision.revision_number,
        created_at=revision.created_at,
        graph=PipelineGraph.model_validate(revision.graph_json),
    )


def pipeline_out(pipeline: Pipeline, revision: PipelineRevision) -> PipelineOut:
    return PipelineOut(
        id=pipeline.id,
        name=pipeline.name,
        description=pipeline.description,
        created_at=pipeline.created_at,
        updated_at=pipeline.updated_at,
        current_revision=revision_out(revision),
    )


def _progress_out(run: PipelineRun) -> RunProgressOut | None:
    progress = (run.details_json or {}).get("progress")
    if not progress:
        return None
    completed, total = int(progress["completed_steps"]), int(progress["total_steps"])
    if run.status == JobStatus.SUCCEEDED.value:
        percent = 100
    else:
        # Never shows 100 % for a run that has not succeeded.
        percent = min(99, completed * 100 // total) if total > 0 else 0
    return RunProgressOut(
        stage=progress["stage"], completed_steps=completed, total_steps=total, percent=percent
    )


def run_out(session: Session, run: PipelineRun, runner: JobRunner | None = None) -> RunOut:
    revision = session.get(PipelineRevision, run.revision_id)
    if revision is None:  # pragma: no cover - protected by a foreign key
        raise RuntimeError("revision missing")
    output = session.get(DatasetVersion, run.output_version_id) if run.output_version_id else None
    details = run.details_json or {}
    return RunOut(
        id=run.id,
        pipeline_id=revision.pipeline_id,
        revision_id=revision.id,
        revision_number=revision.revision_number,
        status=run.status,
        progress=_progress_out(run),
        cancel_requested=(
            runner is not None
            and run.status == JobStatus.RUNNING.value
            and runner.cancel_requested(run.id)
        ),
        retry_of=details.get("retry_of"),
        warnings=list(details.get("warnings") or []),
        inputs=[RunInputOut.model_validate(item) for item in (run.inputs_json or [])],
        output_dataset_id=output.dataset_id if output else None,
        output_version_id=run.output_version_id,
        reused_existing_version=details.get("reused_existing_version"),
        row_count=details.get("row_count"),
        error_code=run.error_code,
        error_message=run.error_message,
        started_at=run.started_at,
        ended_at=run.ended_at,
    )


def issue_out(issue: GraphIssue) -> GraphIssueOut:
    return GraphIssueOut(
        code=issue.code,
        message=issue.message,
        node_id=issue.node_id,
        field=issue.field,
        kind="incomplete" if issue.incomplete else "error",
    )


def column_out(column: ColumnSchema) -> SchemaColumnOut:
    return SchemaColumnOut(name=column.name, type=column.type)


def row_counts_out(counts: NodeRowCounts) -> RowCountsOut:
    return RowCountsOut(
        node_id=counts.node_id,
        inputs=[
            InputRowsOut(handle=item.handle, node_id=item.node_id, rows=item.rows)
            for item in counts.inputs
        ],
        output_rows=counts.output_rows,
    )


def validation_out(result: ValidationResult) -> ValidationOut:
    return ValidationOut(
        valid=result.valid,
        issues=[issue_out(issue) for issue in result.issues],
        output_columns=[column_out(column) for column in result.output_columns],
        node_schemas={
            node_id: [column_out(column) for column in columns]
            for node_id, columns in result.node_schemas.items()
        },
        execution_order=result.execution_order,
    )
