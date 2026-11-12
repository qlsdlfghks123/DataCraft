"""Pipelines: saved revisions and their execution.

Running a pipeline never changes its inputs. The result is published as a new
immutable dataset version with the same pending -> load -> ready sequence and
the same compensation as a file import, and the run records exactly which
revision and which dataset versions produced it.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass
from typing import Any

import polars as pl
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.db.analytics_store import AnalyticsStore
from app.db.models import (
    AuditEvent,
    Dataset,
    DatasetVersion,
    JobStatus,
    Pipeline,
    PipelineRevision,
    PipelineRun,
    VersionStatus,
)
from app.db.types import new_id, new_physical_table_name, utcnow
from app.domain.graph import (
    CompiledGraph,
    GraphIssue,
    GraphValidationError,
    SourceResolver,
    SourceUnavailable,
    analyze_graph,
    compile_graph,
)
from app.domain.nodes import (
    INPUT_PORT,
    ColumnSchema,
    NodeExecutionError,
    TableSchema,
    build,
    collect,
)
from app.domain.pipeline import GraphSettings, OutputNode, PipelineGraph, SourceNode
from app.schemas.common import ErrorDetail
from app.services.imports import clean_dataset_name, content_sha256, discard_unpublished
from app.services.parsing import ColumnInfo, ParsedTable

_INTERNAL_FAILURE_MESSAGE = "파이프라인을 실행하는 중 문제가 발생했습니다. 다시 시도해 주세요."

logger = get_logger("pipelines")


@dataclass(frozen=True)
class ValidationResult:
    valid: bool
    issues: list[GraphIssue]
    output_columns: list[ColumnSchema]
    #: Output schema of every node that could be typed (also for invalid graphs).
    node_schemas: dict[str, list[ColumnSchema]]
    #: Node ids in the order they would run; empty while the graph has a cycle.
    execution_order: list[str]


# --- errors -----------------------------------------------------------------


def _not_found(message: str = "파이프라인을 찾을 수 없습니다.") -> AppError:
    return AppError(ErrorCode.NOT_FOUND, message, status_code=404)


def issue_field(issue: GraphIssue) -> str | None:
    if issue.node_id is None:
        return None
    return f"nodes.{issue.node_id}" + (f".{issue.field}" if issue.field else "")


def graph_error(error: GraphValidationError) -> AppError:
    code = ErrorCode.PIPELINE_CYCLE if error.has_cycle else ErrorCode.PIPELINE_INVALID
    return AppError(
        code,
        "파이프라인 구성에 문제가 있어 실행할 수 없습니다.",
        status_code=422,
        details=[
            ErrorDetail(field=issue_field(issue), message=issue.message) for issue in error.issues
        ],
    )


# --- pipelines and revisions ------------------------------------------------


def _clean_pipeline_name(raw: str) -> str:
    name = unicodedata.normalize("NFC", raw).strip()
    if (
        not name
        or len(name) > 200
        or any(unicodedata.category(ch) in {"Cc", "Cf", "Cs", "Co", "Cn"} for ch in name)
    ):
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "입력값이 올바르지 않습니다.",
            status_code=422,
            details=[
                ErrorDetail(
                    field="name", message="파이프라인 이름은 1자 이상 200자 이하여야 합니다."
                )
            ],
        )
    return name


def _name_conflict() -> AppError:
    return AppError(
        ErrorCode.CONFLICT,
        "같은 이름의 파이프라인이 이미 있습니다. 다른 이름을 입력해 주세요.",
        status_code=409,
    )


def get_pipeline(session: Session, pipeline_id: str) -> Pipeline:
    pipeline = session.get(Pipeline, pipeline_id)
    if pipeline is None or pipeline.archived_at is not None:
        raise _not_found()
    return pipeline


def get_revision(
    session: Session, pipeline: Pipeline, revision_id: str | None = None
) -> PipelineRevision:
    """The requested revision of ``pipeline``, or its current one."""
    target = revision_id or pipeline.current_revision_id
    revision = session.get(PipelineRevision, target) if target else None
    if revision is None or revision.pipeline_id != pipeline.id:
        raise _not_found("파이프라인 리비전을 찾을 수 없습니다.")
    return revision


def list_pipelines(session: Session, *, offset: int, limit: int) -> tuple[list[Pipeline], int]:
    active = Pipeline.archived_at.is_(None)
    total = session.execute(select(func.count()).select_from(Pipeline).where(active)).scalar_one()
    pipelines = list(
        session.execute(
            select(Pipeline)
            .where(active)
            .order_by(Pipeline.updated_at.desc(), Pipeline.id)
            .offset(offset)
            .limit(limit)
        ).scalars()
    )
    return pipelines, total


def create_pipeline(
    session: Session, *, name: str, description: str, graph: PipelineGraph
) -> tuple[Pipeline, PipelineRevision]:
    pipeline = Pipeline(id=new_id(), name=_clean_pipeline_name(name), description=description)
    revision = PipelineRevision(
        id=new_id(),
        pipeline_id=pipeline.id,
        revision_number=1,
        graph_json=graph.model_dump(mode="json"),
    )
    try:
        session.add(pipeline)
        session.flush()
        session.add(revision)
        session.flush()
        pipeline.current_revision_id = revision.id
        session.add(AuditEvent(event_type="pipeline.created", target_id=pipeline.id))
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise _name_conflict() from exc
    return pipeline, revision


def update_pipeline(
    session: Session,
    pipeline: Pipeline,
    *,
    name: str | None,
    description: str | None,
    graph: PipelineGraph | None,
) -> PipelineRevision:
    """Rename and/or save a new revision. An unchanged graph creates no revision."""
    current = get_revision(session, pipeline)
    if name is not None:
        pipeline.name = _clean_pipeline_name(name)
    if description is not None:
        pipeline.description = description
    revision = current
    if graph is not None:
        document = graph.model_dump(mode="json")
        if document != current.graph_json:
            revision = PipelineRevision(
                id=new_id(),
                pipeline_id=pipeline.id,
                revision_number=current.revision_number + 1,
                graph_json=document,
            )
            session.add(revision)
            session.flush()
            pipeline.current_revision_id = revision.id
            session.add(
                AuditEvent(
                    event_type="pipeline.revision_saved",
                    target_id=pipeline.id,
                    metadata_json={"revision_number": revision.revision_number},
                )
            )
    pipeline.updated_at = utcnow()
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise _name_conflict() from exc
    return revision


# --- validation -------------------------------------------------------------


def source_resolver(session: Session) -> SourceResolver:
    """Resolve a source node's dataset version to its schema (published versions only)."""

    def resolve(version_id: str) -> TableSchema:
        version = session.get(DatasetVersion, version_id)
        if (
            version is None
            or version.status != VersionStatus.READY.value
            or version.dataset.archived_at is not None
        ):
            raise SourceUnavailable("원본 데이터셋 버전을 찾을 수 없습니다.")
        columns = (version.schema_json or {}).get("columns", [])
        return TableSchema(tuple(ColumnSchema(c["name"], c["type"]) for c in columns))

    return resolve


def validate_graph(session: Session, graph: PipelineGraph) -> ValidationResult:
    """Check a graph without running it and report the schema of every typed node."""
    analysis = analyze_graph(graph, source_resolver(session))
    output_columns: list[ColumnSchema] = []
    if analysis.valid:
        output = next(c for c in analysis.compiled.values() if isinstance(c.node, OutputNode))
        output_columns = list(output.schema.columns)
    return ValidationResult(
        valid=analysis.valid,
        issues=analysis.issues,
        output_columns=output_columns,
        node_schemas={
            node_id: list(compiled.schema.columns)
            for node_id, compiled in analysis.compiled.items()
        },
        execution_order=list(analysis.order or []),
    )


def validate_revision(session: Session, revision: PipelineRevision) -> ValidationResult:
    return validate_graph(session, PipelineGraph.model_validate(revision.graph_json))


# --- execution --------------------------------------------------------------


def _finish_failed(session: Session, run_id: str, code: str, message: str) -> PipelineRun:
    session.rollback()
    run = session.get(PipelineRun, run_id)
    if run is None:  # pragma: no cover - the run row is committed before work starts
        raise RuntimeError("pipeline run disappeared")
    run.status = JobStatus.FAILED.value
    run.error_code = code
    run.error_message = message
    run.ended_at = utcnow()
    session.commit()
    return run


def _evaluate(
    compiled: CompiledGraph,
    store: AnalyticsStore,
    session: Session,
    graph_settings: GraphSettings,
) -> pl.DataFrame:
    """Build the LazyFrame chain in execution order and materialize the output."""
    frames: dict[str, pl.LazyFrame] = {}
    for item in compiled.order:
        node = item.node
        if isinstance(node, SourceNode):
            version = session.get(DatasetVersion, node.params.dataset_version_id)
            if version is None:  # pragma: no cover - checked during compilation
                raise NodeExecutionError("원본 데이터셋 버전을 찾을 수 없습니다.")
            inputs = {INPUT_PORT: store.read_frame(version.physical_table).lazy()}
            schemas = {INPUT_PORT: item.schema}
        else:
            inputs = {port: frames[source] for port, source in item.inputs.items()}
            schemas = {port: compiled.node(source).schema for port, source in item.inputs.items()}
        frames[node.id] = build(node, inputs, schemas, graph_settings)
    return collect(frames[compiled.output.node.id], compiled.output.schema)


def _result_table(result: pl.DataFrame, schema: TableSchema, source: dict[str, Any]) -> ParsedTable:
    columns = [
        ColumnInfo(
            name=column.name,
            original_name=column.name,
            position=position,
            type=column.type,
            null_count=result[column.name].null_count(),
        )
        for position, column in enumerate(schema.columns, start=1)
    ]
    return ParsedTable(frame=result, columns=columns, source=source, warnings=[])


def _output_dataset(session: Session, name: str) -> tuple[Dataset, bool, int]:
    """The active dataset called ``name`` (next version) or a new one (version 1)."""
    dataset = session.execute(
        select(Dataset).where(Dataset.name == name, Dataset.archived_at.is_(None))
    ).scalar_one_or_none()
    if dataset is None:
        dataset = Dataset(id=new_id(), name=name)
        session.add(dataset)
        return dataset, True, 1
    latest = session.execute(
        select(func.max(DatasetVersion.version_number)).where(
            DatasetVersion.dataset_id == dataset.id
        )
    ).scalar_one()
    return dataset, False, (latest or 0) + 1


def run_pipeline(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    pipeline: Pipeline,
    revision: PipelineRevision,
) -> PipelineRun:
    """Execute ``revision`` and publish its output. Always returns a finished run."""
    run = PipelineRun(id=new_id(), revision_id=revision.id, status=JobStatus.RUNNING.value)
    session.add(run)
    session.commit()
    run_id = run.id

    try:
        graph = PipelineGraph.model_validate(revision.graph_json)
        compiled = compile_graph(graph, source_resolver(session))
    except GraphValidationError as error:
        failure = graph_error(error)
        _finish_failed(session, run_id, failure.code.value, failure.message)
        raise failure from error

    run.inputs_json = [
        {"node_id": node_id, "dataset_version_id": version_id}
        for node_id, version_id in compiled.sources
    ]
    session.commit()

    try:
        result = _evaluate(compiled, store, session, graph.settings)
        if result.height > settings.max_import_rows:
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                "결과 행이 너무 많습니다. "
                f"최대 {settings.max_import_rows:,}행까지 저장할 수 있습니다.",
                status_code=413,
            )
        finished = _publish(session, store, pipeline, revision, run, compiled, result)
    except NodeExecutionError as error:
        _finish_failed(session, run_id, ErrorCode.PIPELINE_FAILED.value, error.message)
        raise AppError(ErrorCode.PIPELINE_FAILED, error.message, status_code=422) from error
    except AppError as error:
        _finish_failed(session, run_id, error.code.value, error.message)
        raise
    except BaseException:
        _finish_failed(session, run_id, ErrorCode.INTERNAL_ERROR.value, _INTERNAL_FAILURE_MESSAGE)
        raise
    return finished


def _publish(
    session: Session,
    store: AnalyticsStore,
    pipeline: Pipeline,
    revision: PipelineRevision,
    run: PipelineRun,
    compiled: CompiledGraph,
    result: pl.DataFrame,
) -> PipelineRun:
    output_node = compiled.output.node
    if not isinstance(output_node, OutputNode):  # pragma: no cover - guaranteed by compile
        raise RuntimeError("output node missing")
    table = _result_table(
        result,
        compiled.output.schema,
        {
            "format": "pipeline",
            "pipeline_id": pipeline.id,
            "revision_id": revision.id,
            "revision_number": revision.revision_number,
            "run_id": run.id,
        },
    )
    digest = content_sha256(table)
    dataset_name = clean_dataset_name(output_node.params.dataset_name)
    dataset, dataset_created, version_number = _output_dataset(session, dataset_name)

    if not dataset_created:
        latest = session.execute(
            select(DatasetVersion)
            .where(
                DatasetVersion.dataset_id == dataset.id,
                DatasetVersion.status == VersionStatus.READY.value,
            )
            .order_by(DatasetVersion.version_number.desc())
            .limit(1)
        ).scalar_one_or_none()
        if latest is not None and latest.content_sha256 == digest:
            # The same inputs and settings gave the same result: point at it
            # instead of storing an identical copy.
            run.status = JobStatus.SUCCEEDED.value
            run.output_version_id = latest.id
            run.details_json = {"reused_existing_version": True, "row_count": latest.row_count}
            run.ended_at = utcnow()
            session.commit()
            return run

    source_versions = {version_id for _node, version_id in compiled.sources}
    version = DatasetVersion(
        id=new_id(),
        dataset_id=dataset.id,
        version_number=version_number,
        status=VersionStatus.PENDING.value,
        physical_table=new_physical_table_name(),
        # A single input is recorded as the direct parent; every input is in the run.
        parent_version_id=next(iter(source_versions)) if len(source_versions) == 1 else None,
    )
    session.add(version)
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise AppError(
            ErrorCode.CONFLICT,
            "같은 이름의 데이터셋이 방금 만들어졌습니다. 다시 실행해 주세요.",
            status_code=409,
        ) from exc
    dataset_id, version_id, physical_table = dataset.id, version.id, version.physical_table

    try:
        row_count = store.create_table(
            physical_table, result, [(c.name, c.type) for c in compiled.output.schema.columns]
        )
        version.status = VersionStatus.READY.value
        version.row_count = row_count
        version.schema_json = table.schema_document()
        version.content_sha256 = digest
        run.status = JobStatus.SUCCEEDED.value
        run.output_version_id = version_id
        run.details_json = {"reused_existing_version": False, "row_count": row_count}
        run.ended_at = utcnow()
        session.add(
            AuditEvent(
                event_type="dataset.version_published",
                target_id=version_id,
                metadata_json={
                    "dataset_id": dataset_id,
                    "version_number": version_number,
                    "row_count": row_count,
                    "column_count": len(compiled.output.schema.columns),
                    "pipeline_run_id": run.id,
                },
            )
        )
        session.commit()
    except BaseException:
        discard_unpublished(
            session,
            store,
            version_id=version_id,
            physical_table=physical_table,
            dataset_id=dataset_id,
            dataset_created=dataset_created,
        )
        raise
    logger.info(
        "pipeline run published",
        extra={"run_id": run.id, "version_id": version_id, "rows": row_count},
    )
    return run


def get_run(session: Session, run_id: str) -> PipelineRun:
    run = session.get(PipelineRun, run_id)
    if run is None:
        raise _not_found("실행 기록을 찾을 수 없습니다.")
    return run


def list_runs(session: Session, pipeline: Pipeline, *, limit: int) -> list[PipelineRun]:
    return list(
        session.execute(
            select(PipelineRun)
            .join(PipelineRevision, PipelineRevision.id == PipelineRun.revision_id)
            .where(PipelineRevision.pipeline_id == pipeline.id)
            .order_by(PipelineRun.started_at.desc(), PipelineRun.id)
            .limit(limit)
        ).scalars()
    )
