"""Pipelines: saved revisions and their execution.

Running a pipeline never changes its inputs. The result is published as a new
immutable dataset version with the same pending -> load -> ready sequence and
the same compensation as a file import, and the run records exactly which
revision and which dataset versions produced it.
"""

from __future__ import annotations

import threading
import time
import traceback
import unicodedata
from collections.abc import Callable, Collection, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Literal, cast

import polars as pl
from sqlalchemy import CursorResult, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker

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
from app.domain import expectations
from app.domain.graph import (
    CompiledGraph,
    CompiledNode,
    GraphIssue,
    GraphValidationError,
    SourceResolver,
    SourceUnavailable,
    analyze_graph,
    compile_graph,
)
from app.domain.nodes import (
    INPUT_PORT,
    LEFT_PORT,
    NODE_INPUT_PORTS,
    RIGHT_PORT,
    ColumnSchema,
    NodeExecutionError,
    TableSchema,
    build,
    check_conversion,
    collect,
    collect_stoppable,
    join_row_count,
)
from app.domain.pipeline import (
    CastNode,
    CheckNode,
    GraphSettings,
    JoinNode,
    OutputNode,
    ParseDateNode,
    PipelineGraph,
    SourceNode,
)
from app.schemas.common import ErrorDetail
from app.services.imports import clean_dataset_name, content_sha256, discard_unpublished
from app.services.parsing import ColumnInfo, ParsedTable
from app.services.recovery import INTERRUPTED_MESSAGE
from app.workers.jobs import CancelToken, JobCancelled, JobRunner

_INTERNAL_FAILURE_MESSAGE = "파이프라인을 실행하는 중 문제가 발생했습니다. 다시 시도해 주세요."
CANCELLED_MESSAGE = "실행을 취소했습니다."

RunStage = Literal["queued", "reading", "computing", "storing"]
_ACTIVE = (JobStatus.QUEUED.value, JobStatus.RUNNING.value)
_RETRYABLE = (
    JobStatus.FAILED.value,
    JobStatus.INTERRUPTED.value,
    JobStatus.CANCELLED.value,
)
# Makes "is a run of this pipeline unfinished?" and "queue one" a single step.
_submit_lock = threading.Lock()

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


def archive_pipeline(session: Session, pipeline: Pipeline) -> None:
    """Take a pipeline out of use. Its revisions, runs and results are kept.

    Refused while one of its runs is queued or running.
    """
    with _submit_lock:
        if _active_run_id(session, pipeline) is not None:
            raise AppError(
                ErrorCode.CONFLICT,
                "실행 중인 파이프라인은 보관할 수 없습니다. 실행이 끝나거나 취소한 뒤 "
                "다시 시도해 주세요.",
                status_code=409,
            )
        pipeline.archived_at = utcnow()
        session.add(AuditEvent(event_type="pipeline.archived", target_id=pipeline.id))
        session.commit()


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


# --- source versions (T40) --------------------------------------------------

SourceState = Literal["unset", "current", "outdated", "unavailable"]
ColumnChangeKind = Literal["added", "removed", "type_changed"]


@dataclass(frozen=True)
class ColumnChange:
    """How one column differs between the version a source reads and the latest one."""

    name: str
    change: ColumnChangeKind
    #: Type in the version the source reads (null for an added column).
    before_type: str | None
    #: Type in the latest version (null for a removed column).
    after_type: str | None


@dataclass(frozen=True)
class SourceVersion:
    """The version one source node reads, and whether a newer one exists."""

    node_id: str
    version_id: str | None
    #: ``unset``: no version chosen. ``current``: it reads the latest published
    #: version. ``outdated``: a newer published version exists. ``unavailable``:
    #: the version is unknown, unpublished or its dataset is archived.
    state: SourceState
    dataset_id: str | None
    dataset_name: str | None
    version_number: int | None
    latest_version_id: str | None
    latest_version_number: int | None
    column_changes: tuple[ColumnChange, ...]


def _columns_of(version: DatasetVersion) -> dict[str, str]:
    return {c["name"]: c["type"] for c in (version.schema_json or {}).get("columns", [])}


def column_changes(before: DatasetVersion, after: DatasetVersion) -> tuple[ColumnChange, ...]:
    """Columns added, removed or retyped from ``before`` to ``after``, in a stable order."""
    old, new = _columns_of(before), _columns_of(after)
    changes = [ColumnChange(name, "removed", old[name], None) for name in old if name not in new]
    changes += [
        ColumnChange(name, "type_changed", old[name], new[name])
        for name in old
        if name in new and old[name] != new[name]
    ]
    changes += [ColumnChange(name, "added", None, new[name]) for name in new if name not in old]
    return tuple(changes)


def latest_ready_version(session: Session, dataset_id: str) -> DatasetVersion | None:
    """The newest published version of a dataset."""
    return session.execute(
        select(DatasetVersion)
        .where(
            DatasetVersion.dataset_id == dataset_id,
            DatasetVersion.status == VersionStatus.READY.value,
        )
        .order_by(DatasetVersion.version_number.desc())
        .limit(1)
    ).scalar_one_or_none()


def source_versions(session: Session, graph: PipelineGraph) -> list[SourceVersion]:
    """For every source node of the graph, in graph order: its version and the latest one.

    Nothing is changed. Moving a source to the latest version is an edit the
    editor makes; the graph is then validated like any other edit.
    """
    items: list[SourceVersion] = []
    for node in graph.nodes:
        if not isinstance(node, SourceNode):
            continue
        version_id = node.params.dataset_version_id
        version = session.get(DatasetVersion, version_id) if version_id else None
        if version_id is None:
            items.append(SourceVersion(node.id, None, "unset", None, None, None, None, None, ()))
            continue
        if version is None or version.status != VersionStatus.READY.value:
            items.append(
                SourceVersion(node.id, version_id, "unavailable", None, None, None, None, None, ())
            )
            continue
        dataset = version.dataset
        latest = latest_ready_version(session, dataset.id)
        if dataset.archived_at is not None or latest is None:
            items.append(
                SourceVersion(
                    node.id,
                    version_id,
                    "unavailable",
                    dataset.id,
                    dataset.name,
                    version.version_number,
                    None,
                    None,
                    (),
                )
            )
            continue
        outdated = latest.id != version.id
        items.append(
            SourceVersion(
                node_id=node.id,
                version_id=version_id,
                state="outdated" if outdated else "current",
                dataset_id=dataset.id,
                dataset_name=dataset.name,
                version_number=version.version_number,
                latest_version_id=latest.id,
                latest_version_number=latest.version_number,
                column_changes=column_changes(version, latest) if outdated else (),
            )
        )
    return items


# --- row counts of one node (T30) -------------------------------------------


@dataclass(frozen=True)
class InputRows:
    """Rows arriving at one input of the counted node."""

    handle: str
    #: The node connected to this input.
    node_id: str
    #: Null while the node feeding the input is not set up (cannot be computed).
    rows: int | None


@dataclass(frozen=True)
class NodeRowCounts:
    node_id: str
    #: One entry per connected input, in the order of the node's inputs.
    inputs: list[InputRows]
    #: Rows the node passes on (for a result: the rows it would store); null
    #: while the node itself is not set up.
    output_rows: int | None


class _CountTimeout(Exception):
    """The count used up its time."""


class RowCountGate:
    """Rows are counted for one node at a time; a newer request stops an older one.

    The editor asks again whenever the selected node or the graph changes, so
    a count still running is no longer wanted: it is cancelled at once and
    stops at its next checkpoint, and the newer request waits for it.
    """

    def __init__(self) -> None:
        self._turn = threading.Lock()
        self._guard = threading.Lock()
        self._current: CancelToken | None = None

    @contextmanager
    def slot(self, wait_seconds: float) -> Iterator[CancelToken]:
        token = CancelToken()
        with self._guard:
            if self._current is not None:
                self._current.cancel()
            self._current = token
        if not self._turn.acquire(timeout=wait_seconds):
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                "앞선 행 수 세기가 아직 끝나지 않았습니다. 잠시 뒤 다시 시도해 주세요.",
                status_code=429,
            )
        try:
            yield token
        finally:
            self._turn.release()
            with self._guard:
                if self._current is token:
                    self._current = None


def _rows_of(frame: pl.LazyFrame, checkpoint: Callable[[], None]) -> int:
    try:
        counted = collect_stoppable(frame.select(pl.len()), checkpoint)
    except pl.exceptions.PolarsError as exc:
        raise NodeExecutionError(
            "데이터를 처리하는 중 오류가 발생했습니다. 합계가 표현 범위를 넘었을 수 있습니다."
        ) from exc
    return int(counted.item())


def _count_rows(
    compiled: Mapping[str, CompiledNode],
    target_id: str,
    feeders: Collection[str],
    store: AnalyticsStore,
    session: Session,
    graph_settings: GraphSettings,
    settings: Settings,
    checkpoint: Callable[[], None],
) -> dict[str, int]:
    """Rows produced by the target node and by the nodes feeding it.

    Only what they read from is built, in the same way a run builds it (a
    join is sized before it is built, and refused over the same limit). The
    feeding nodes are materialized once, so the target is counted from them.
    Only compiled nodes may be asked for: their inputs are compiled too.
    """
    wanted = [node_id for node_id in (*feeders, target_id) if node_id in compiled]
    needed: list[str] = []
    seen: set[str] = set()

    def visit(node_id: str) -> None:
        if node_id in seen:
            return
        seen.add(node_id)
        for source in compiled[node_id].inputs.values():
            visit(source)
        needed.append(node_id)

    for node_id in wanted:
        visit(node_id)
    read_by_others = {source for node_id in needed for source in compiled[node_id].inputs.values()}

    frames: dict[str, pl.LazyFrame] = {}
    tables: dict[str, pl.DataFrame] = {}
    counts: dict[str, int] = {}

    def materialize(node_id: str) -> pl.DataFrame:
        if node_id not in tables:
            tables[node_id] = collect(frames[node_id], compiled[node_id].schema, checkpoint)
            frames[node_id] = tables[node_id].lazy()
        return tables[node_id]

    for node_id in needed:
        checkpoint()
        item = compiled[node_id]
        node = item.node
        if isinstance(node, SourceNode):
            version = session.get(DatasetVersion, node.params.dataset_version_id)
            if version is None:  # pragma: no cover - checked during analysis
                raise NodeExecutionError("원본 데이터셋 버전을 찾을 수 없습니다.")
            if node_id not in read_by_others:
                # Counted, not read: the stored version knows its size.
                counts[node_id] = version.row_count
                continue
            tables[node_id] = store.read_frame(version.physical_table, checkpoint=checkpoint)
            inputs = {INPUT_PORT: tables[node_id].lazy()}
            schemas = {INPUT_PORT: item.schema}
        else:
            if isinstance(node, JoinNode):
                left = materialize(item.inputs[LEFT_PORT])
                right = materialize(item.inputs[RIGHT_PORT])
                rows = join_row_count(node, left, right, checkpoint)
                if rows > settings.pipeline_max_join_rows:
                    raise AppError(
                        ErrorCode.RESOURCE_LIMIT,
                        f"결합 노드 ‘{node.id}’의 결과가 {rows:,}행이 되어 세지 않았습니다. "
                        f"최대 {settings.pipeline_max_join_rows:,}행까지 결합할 수 있습니다.",
                        status_code=413,
                    )
                counts[node_id] = rows
            inputs = {port: frames[source] for port, source in item.inputs.items()}
            schemas = {port: compiled[source].schema for port, source in item.inputs.items()}
        frames[node_id] = build(node, inputs, schemas, graph_settings)
        if node_id != target_id and node_id in feeders and node_id not in counts:
            counts[node_id] = materialize(node_id).height

    if target_id in compiled and target_id not in counts:
        counts[target_id] = _rows_of(frames[target_id], checkpoint)
    return counts


def count_node_rows(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    gate: RowCountGate,
    graph: PipelineGraph,
    node_id: str,
) -> NodeRowCounts:
    """How many rows reach each input of ``node_id`` and how many it passes on.

    Works on a graph that is still being set up: a count that cannot be made
    yet (the node or what feeds it is not set up) is ``None``. Nothing is
    stored. The count shares the SQL Studio time limit
    (``sql_timeout_seconds``), like the other answers computed while the
    user waits (chart data, version comparison).
    """
    nodes = {node.id: node for node in graph.nodes}
    target = nodes.get(node_id)
    if target is None:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "입력값이 올바르지 않습니다.",
            status_code=422,
            details=[ErrorDetail(field="node_id", message="그래프에 없는 노드입니다.")],
        )
    analysis = analyze_graph(graph, source_resolver(session))
    wiring: dict[str, str] = {}
    for edge in graph.edges:
        if edge.target == node_id and edge.source in nodes:
            wiring.setdefault(edge.target_handle, edge.source)
    feeding = [(port, wiring[port]) for port in NODE_INPUT_PORTS[target.type] if port in wiring]
    feeders = {source for _port, source in feeding}
    counts: dict[str, int] = {}
    if any(item in analysis.compiled for item in (*feeders, node_id)):
        timeout = settings.sql_timeout_seconds
        with gate.slot(timeout) as token:
            deadline = time.monotonic() + timeout

            def checkpoint() -> None:
                token.raise_if_cancelled()
                if time.monotonic() > deadline:
                    raise _CountTimeout

            try:
                counts = _count_rows(
                    analysis.compiled,
                    node_id,
                    feeders,
                    store,
                    session,
                    graph.settings,
                    settings,
                    checkpoint,
                )
            except JobCancelled as cancelled:
                raise AppError(
                    ErrorCode.CANCELLED,
                    "새 요청이 와서 이전 행 수 세기를 멈췄습니다.",
                    status_code=409,
                ) from cancelled
            except _CountTimeout as timed_out:
                raise AppError(
                    ErrorCode.RESOURCE_LIMIT,
                    f"행 수를 {timeout:g}초 안에 세지 못해 중단했습니다. "
                    "입력을 줄이거나 결합 조건을 확인해 주세요.",
                    status_code=408,
                ) from timed_out
            except NodeExecutionError as error:
                raise AppError(ErrorCode.PIPELINE_FAILED, error.message, status_code=422) from error
    return NodeRowCounts(
        node_id=node_id,
        inputs=[InputRows(port, source, counts.get(source)) for port, source in feeding],
        output_rows=counts.get(node_id),
    )


# --- execution --------------------------------------------------------------


@dataclass(frozen=True)
class RunServices:
    """What a run needs on the worker thread, where there is no request to ask."""

    session_factory: sessionmaker[Session]
    store: AnalyticsStore
    settings: Settings


class RunTimeout(Exception):
    """The run used up ``pipeline_timeout_seconds``."""


def _finish(session: Session, run_id: str, status: JobStatus, code: str, message: str) -> None:
    """End a run without a result. Whatever the session was doing is discarded."""
    session.rollback()
    run = session.get(PipelineRun, run_id)
    if run is None:  # pragma: no cover - the run row is committed before work starts
        raise RuntimeError("pipeline run disappeared")
    run.status = status.value
    run.error_code = code
    run.error_message = message
    run.ended_at = utcnow()
    session.commit()


def _progress(stage: RunStage, completed: int, total: int) -> dict[str, Any]:
    return {"stage": stage, "completed_steps": completed, "total_steps": total}


class _RunTracker:
    """Progress, warnings and stop checks of the run being executed."""

    def __init__(
        self, session: Session, run: PipelineRun, token: CancelToken, settings: Settings, total: int
    ) -> None:
        self._session = session
        self._run = run
        self._token = token
        self._deadline = time.monotonic() + settings.pipeline_timeout_seconds
        self._total = total
        self._completed = 0
        self._stage: RunStage = "queued"
        self.warnings: list[str] = []

    def checkpoint(self) -> None:
        """Raise if the run was cancelled or ran out of time. Cheap; called often."""
        self._token.raise_if_cancelled()
        if time.monotonic() > self._deadline:
            raise RunTimeout

    def report(self, stage: RunStage, *, step_done: bool = False) -> None:
        """Record where the run is. Writes only when something changed."""
        if stage == self._stage and not step_done:
            return
        self._stage = stage
        self._completed = min(self._total, self._completed + int(step_done))
        self._run.details_json = {
            **(self._run.details_json or {}),
            "progress": _progress(stage, self._completed, self._total),
        }
        self._session.commit()


def _step_count(compiled: CompiledGraph) -> int:
    """One step per input read and per join prepared, one to compute, one to store."""
    joins = sum(1 for item in compiled.order if isinstance(item.node, JoinNode))
    return len(compiled.sources) + joins + 2


def _evaluate(
    compiled: CompiledGraph,
    store: AnalyticsStore,
    session: Session,
    graph_settings: GraphSettings,
    tracker: _RunTracker,
    settings: Settings,
) -> pl.DataFrame:
    """Build the LazyFrame chain in execution order and materialize the output.

    Nothing is computed until the output is collected, with one exception: the
    two inputs of a join are materialized first so its exact result size is
    known - and can be refused - before the join is built.
    """
    frames: dict[str, pl.LazyFrame] = {}
    tables: dict[str, pl.DataFrame] = {}

    def materialize(node_id: str) -> pl.DataFrame:
        if node_id not in tables:
            tables[node_id] = collect(
                frames[node_id], compiled.node(node_id).schema, tracker.checkpoint
            )
            frames[node_id] = tables[node_id].lazy()
        return tables[node_id]

    for item in compiled.order:
        tracker.checkpoint()
        node = item.node
        if isinstance(node, SourceNode):
            tracker.report("reading")
            version = session.get(DatasetVersion, node.params.dataset_version_id)
            if version is None:  # pragma: no cover - checked during compilation
                raise NodeExecutionError("원본 데이터셋 버전을 찾을 수 없습니다.")
            tables[node.id] = store.read_frame(
                version.physical_table, checkpoint=tracker.checkpoint
            )
            inputs = {INPUT_PORT: tables[node.id].lazy()}
            schemas = {INPUT_PORT: item.schema}
            tracker.report("reading", step_done=True)
        else:
            if isinstance(node, JoinNode):
                tracker.report("computing")
                left = materialize(item.inputs[LEFT_PORT])
                right = materialize(item.inputs[RIGHT_PORT])
                _check_join_size(node, left, right, tracker, settings)
                tracker.report("computing", step_done=True)
            elif isinstance(node, CheckNode):
                # The rules are checked on the materialized input; the node
                # itself passes the rows on unchanged (T42).
                tracker.report("computing")
                source = item.inputs[INPUT_PORT]
                _run_check(node, materialize(source), compiled.node(source).schema, tracker)
                tracker.report("computing", step_done=True)
            elif isinstance(node, CastNode | ParseDateNode) and node.params.on_error == "fail":
                # Every value is checked before the node is built, so the run
                # stops with the values that cannot be converted (T32).
                tracker.report("computing")
                source = item.inputs[INPUT_PORT]
                check_conversion(
                    node, materialize(source), compiled.node(source).schema, tracker.checkpoint
                )
            inputs = {port: frames[source] for port, source in item.inputs.items()}
            schemas = {port: compiled.node(source).schema for port, source in item.inputs.items()}
        frames[node.id] = build(node, inputs, schemas, graph_settings)

    tracker.report("computing")
    result = collect(frames[compiled.output.node.id], compiled.output.schema, tracker.checkpoint)
    tracker.report("computing", step_done=True)
    return result


def _run_check(
    node: CheckNode, frame: pl.DataFrame, schema: TableSchema, tracker: _RunTracker
) -> None:
    results = expectations.evaluate(frame.lazy(), schema, node.params.rules, tracker.checkpoint)
    failed = expectations.failure_text(results)
    if not failed:
        return
    if node.params.on_fail == "stop":
        raise NodeExecutionError(
            f"검사 노드 ‘{node.id}’에서 맞지 않는 규칙이 있어 실행을 멈췄습니다: {failed}. "
            "결과는 저장하지 않았습니다."
        )
    tracker.warnings.append(f"검사 노드 ‘{node.id}’에서 맞지 않는 규칙이 있습니다: {failed}.")


def _check_join_size(
    node: JoinNode,
    left: pl.DataFrame,
    right: pl.DataFrame,
    tracker: _RunTracker,
    settings: Settings,
) -> None:
    rows = join_row_count(node, left, right, tracker.checkpoint)
    if rows > settings.pipeline_max_join_rows:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            f"결합 노드 ‘{node.id}’의 결과가 {rows:,}행이 되어 실행하지 않았습니다. "
            f"최대 {settings.pipeline_max_join_rows:,}행까지 결합할 수 있습니다. "
            "키 값이 양쪽에서 여러 번 반복되는지 확인해 주세요.",
            status_code=413,
        )
    if rows > max(left.height, right.height):
        tracker.warnings.append(
            f"결합 노드 ‘{node.id}’의 결과가 {rows:,}행으로, 입력(왼쪽 {left.height:,}행, "
            f"오른쪽 {right.height:,}행)보다 많습니다. 같은 키 값이 양쪽에 여러 번 있어 "
            "행이 늘어났습니다."
        )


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


def _active_run_id(session: Session, pipeline: Pipeline) -> str | None:
    return session.execute(
        select(PipelineRun.id)
        .join(PipelineRevision, PipelineRevision.id == PipelineRun.revision_id)
        .where(PipelineRevision.pipeline_id == pipeline.id, PipelineRun.status.in_(_ACTIVE))
        .limit(1)
    ).scalar_one_or_none()


def start_run(
    session: Session,
    runner: JobRunner,
    services: RunServices,
    pipeline: Pipeline,
    revision: PipelineRevision,
    *,
    retry_of: str | None = None,
) -> PipelineRun:
    """Check ``revision`` and queue it. The run itself happens on the job runner.

    An invalid graph never enters the queue: it is recorded as a failed run
    and refused here. A pipeline has at most one unfinished run at a time.
    """
    with _submit_lock:
        if _active_run_id(session, pipeline) is not None:
            raise AppError(
                ErrorCode.CONFLICT,
                "이 파이프라인은 이미 실행 중입니다. 끝나거나 취소한 뒤 다시 실행해 주세요.",
                status_code=409,
            )
        run = PipelineRun(
            id=new_id(),
            revision_id=revision.id,
            status=JobStatus.QUEUED.value,
            details_json={"retry_of": retry_of} if retry_of else {},
        )
        session.add(run)
        session.commit()
    run_id = run.id

    try:
        graph = PipelineGraph.model_validate(revision.graph_json)
        compiled = compile_graph(graph, source_resolver(session))
    except GraphValidationError as error:
        failure = graph_error(error)
        _finish(session, run_id, JobStatus.FAILED, failure.code.value, failure.message)
        raise failure from error

    run.inputs_json = [
        {"node_id": node_id, "dataset_version_id": version_id}
        for node_id, version_id in compiled.sources
    ]
    run.details_json = {
        **(run.details_json or {}),
        "progress": _progress("queued", 0, _step_count(compiled)),
    }
    session.commit()
    try:
        runner.submit(run_id, lambda token: execute_run(services, run_id, token))
    except RuntimeError as error:
        # Only while the app is shutting down.
        _finish(
            session,
            run_id,
            JobStatus.INTERRUPTED,
            ErrorCode.INTERRUPTED.value,
            INTERRUPTED_MESSAGE,
        )
        raise AppError(ErrorCode.INTERRUPTED, INTERRUPTED_MESSAGE, status_code=503) from error
    return run


def execute_run(services: RunServices, run_id: str, token: CancelToken) -> None:
    """Job-runner entry point: run a queued run and record how it ended. Never raises."""
    with services.session_factory() as session:
        try:
            _execute(session, services, run_id, token)
        except Exception as exc:
            # Last resort, for a failure while recording a failure: a run must
            # never stay ``running``. Only the type is logged (no user data).
            logger.error(
                "pipeline run could not record its outcome",
                extra={"run_id": run_id, "exception_type": type(exc).__name__},
            )
            _finish(
                session,
                run_id,
                JobStatus.FAILED,
                ErrorCode.INTERNAL_ERROR.value,
                _INTERNAL_FAILURE_MESSAGE,
            )


def _execute(session: Session, services: RunServices, run_id: str, token: CancelToken) -> None:
    # Claim the run. If it is no longer queued it was cancelled while waiting.
    claimed = cast(
        "CursorResult[Any]",
        session.execute(
            update(PipelineRun)
            .where(PipelineRun.id == run_id, PipelineRun.status == JobStatus.QUEUED.value)
            .values(status=JobStatus.RUNNING.value)
        ),
    )
    session.commit()
    if claimed.rowcount != 1:
        return
    run = session.get(PipelineRun, run_id)
    revision = session.get(PipelineRevision, run.revision_id) if run else None
    pipeline = session.get(Pipeline, revision.pipeline_id) if revision else None
    if run is None or revision is None or pipeline is None:  # pragma: no cover - foreign keys
        raise RuntimeError("pipeline run lost its revision")
    settings = services.settings

    try:
        token.raise_if_cancelled()
        # Compiled again: a source may have been archived since the run was queued.
        graph = PipelineGraph.model_validate(revision.graph_json)
        compiled = compile_graph(graph, source_resolver(session))
        tracker = _RunTracker(session, run, token, settings, _step_count(compiled))
        result = _evaluate(compiled, services.store, session, graph.settings, tracker, settings)
        if result.height > settings.max_import_rows:
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                "결과 행이 너무 많습니다. "
                f"최대 {settings.max_import_rows:,}행까지 저장할 수 있습니다.",
                status_code=413,
            )
        # The last moment a cancellation is honoured: once the result starts
        # being stored, the run finishes.
        tracker.checkpoint()
        tracker.report("storing")
        _publish(
            session, services.store, pipeline, revision, run, compiled, result, tracker.warnings
        )
    except JobCancelled as cancelled:
        if cancelled.reason == "shutdown":
            _finish(
                session,
                run_id,
                JobStatus.INTERRUPTED,
                ErrorCode.INTERRUPTED.value,
                INTERRUPTED_MESSAGE,
            )
        else:
            _finish(
                session, run_id, JobStatus.CANCELLED, ErrorCode.CANCELLED.value, CANCELLED_MESSAGE
            )
    except RunTimeout:
        _finish(
            session,
            run_id,
            JobStatus.FAILED,
            ErrorCode.RESOURCE_LIMIT.value,
            f"실행 시간이 {settings.pipeline_timeout_seconds:g}초를 넘어 중단했습니다. "
            "입력을 줄이거나 결합 조건을 확인해 주세요.",
        )
    except GraphValidationError as error:
        failure = graph_error(error)
        _finish(session, run_id, JobStatus.FAILED, failure.code.value, failure.message)
    except NodeExecutionError as error:
        _finish(session, run_id, JobStatus.FAILED, ErrorCode.PIPELINE_FAILED.value, error.message)
    except AppError as error:
        _finish(session, run_id, JobStatus.FAILED, error.code.value, error.message)
    except Exception as exc:
        frames = traceback.extract_tb(exc.__traceback__)
        logger.error(
            "pipeline run failed unexpectedly",
            extra={
                "run_id": run_id,
                "exception_type": type(exc).__name__,
                "frames": [f"{frame.name}:{frame.lineno}" for frame in frames[-8:]],
            },
        )
        _finish(
            session,
            run_id,
            JobStatus.FAILED,
            ErrorCode.INTERNAL_ERROR.value,
            _INTERNAL_FAILURE_MESSAGE,
        )


def cancel_run(session: Session, runner: JobRunner, run: PipelineRun) -> PipelineRun:
    """Stop a run that has not finished. A finished run is returned unchanged.

    A queued run ends at once. A running one is asked to stop and ends as
    ``cancelled`` shortly after, unless its result was already being stored.
    """
    if run.status == JobStatus.QUEUED.value:
        # Conditional, so it cannot overwrite a run the worker has just claimed.
        session.execute(
            update(PipelineRun)
            .where(PipelineRun.id == run.id, PipelineRun.status == JobStatus.QUEUED.value)
            .values(
                status=JobStatus.CANCELLED.value,
                error_code=ErrorCode.CANCELLED.value,
                error_message=CANCELLED_MESSAGE,
                ended_at=utcnow(),
            )
        )
        session.commit()
        session.refresh(run)
    if run.status == JobStatus.RUNNING.value:
        runner.cancel(run.id)
    return run


def retry_run(
    session: Session, runner: JobRunner, services: RunServices, run: PipelineRun
) -> PipelineRun:
    """Queue a new run of the same revision (and therefore the same inputs).

    Nothing is retried automatically: the engine is deterministic, so a run
    that failed on its data fails again. A retry is for a run that was
    interrupted or cancelled, or that failed for a reason since removed.
    """
    if run.status not in _RETRYABLE:
        raise AppError(
            ErrorCode.CONFLICT,
            "실패했거나 중단·취소된 실행만 다시 시도할 수 있습니다.",
            status_code=409,
        )
    revision = session.get(PipelineRevision, run.revision_id)
    if revision is None:  # pragma: no cover - protected by a foreign key
        raise _not_found("파이프라인 리비전을 찾을 수 없습니다.")
    pipeline = get_pipeline(session, revision.pipeline_id)
    return start_run(session, runner, services, pipeline, revision, retry_of=run.id)


def _publish(
    session: Session,
    store: AnalyticsStore,
    pipeline: Pipeline,
    revision: PipelineRevision,
    run: PipelineRun,
    compiled: CompiledGraph,
    result: pl.DataFrame,
    warnings: list[str],
) -> PipelineRun:
    def finished(*, reused: bool, row_count: int) -> dict[str, Any]:
        total = _step_count(compiled)
        return {
            **(run.details_json or {}),
            "reused_existing_version": reused,
            "row_count": row_count,
            "warnings": warnings,
            "progress": _progress("storing", total, total),
        }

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
            run.details_json = finished(reused=True, row_count=latest.row_count)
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
        run.details_json = finished(reused=False, row_count=row_count)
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


def recent_runs(session: Session, *, limit: int) -> list[tuple[PipelineRun, Pipeline]]:
    """The newest runs of pipelines that are not archived, each with its pipeline."""
    rows = session.execute(
        select(PipelineRun, Pipeline)
        .join(PipelineRevision, PipelineRevision.id == PipelineRun.revision_id)
        .join(Pipeline, Pipeline.id == PipelineRevision.pipeline_id)
        .where(Pipeline.archived_at.is_(None))
        .order_by(PipelineRun.started_at.desc(), PipelineRun.id)
        .limit(limit)
    ).all()
    return [(run, pipeline) for run, pipeline in rows]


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
