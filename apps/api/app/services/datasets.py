"""Dataset catalog queries and row previews.

Only published (``ready``) versions of datasets that are not archived are ever
returned. Anything else behaves as if it did not exist.
"""

from __future__ import annotations

import datetime as dt
import math
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import AppError, ErrorCode
from app.db.analytics_store import AnalyticsStore
from app.db.models import (
    AuditEvent,
    Chart,
    Dataset,
    DatasetVersion,
    JobStatus,
    Pipeline,
    PipelineRevision,
    PipelineRun,
    VersionStatus,
)
from app.db.types import utcnow
from app.schemas.common import ErrorDetail

# Integers beyond this cannot be represented exactly by JavaScript numbers.
MAX_SAFE_INTEGER = 2**53 - 1


@dataclass(frozen=True)
class DatasetListing:
    dataset: Dataset
    version_count: int
    latest_version: DatasetVersion | None


def _not_found(message: str = "데이터셋을 찾을 수 없습니다.") -> AppError:
    return AppError(ErrorCode.NOT_FOUND, message, status_code=404)


def _ready_versions(session: Session, dataset_ids: list[str]) -> dict[str, list[DatasetVersion]]:
    """Published versions per dataset, newest first."""
    grouped: dict[str, list[DatasetVersion]] = {dataset_id: [] for dataset_id in dataset_ids}
    if not dataset_ids:
        return grouped
    versions = session.execute(
        select(DatasetVersion)
        .options(selectinload(DatasetVersion.source_file))
        .where(
            DatasetVersion.dataset_id.in_(dataset_ids),
            DatasetVersion.status == VersionStatus.READY.value,
        )
        .order_by(DatasetVersion.dataset_id, DatasetVersion.version_number.desc())
    ).scalars()
    for version in versions:
        grouped[version.dataset_id].append(version)
    return grouped


def list_datasets(session: Session, *, offset: int, limit: int) -> tuple[list[DatasetListing], int]:
    """Active datasets that have at least one published version, newest first."""
    has_ready_version = (
        select(DatasetVersion.id)
        .where(
            DatasetVersion.dataset_id == Dataset.id,
            DatasetVersion.status == VersionStatus.READY.value,
        )
        .exists()
    )
    visible = (Dataset.archived_at.is_(None), has_ready_version)
    total = session.execute(select(func.count()).select_from(Dataset).where(*visible)).scalar_one()
    datasets = list(
        session.execute(
            select(Dataset)
            .where(*visible)
            .order_by(Dataset.created_at.desc(), Dataset.id)
            .offset(offset)
            .limit(limit)
        ).scalars()
    )
    versions = _ready_versions(session, [dataset.id for dataset in datasets])
    listings = [
        DatasetListing(
            dataset=dataset,
            version_count=len(versions[dataset.id]),
            latest_version=versions[dataset.id][0] if versions[dataset.id] else None,
        )
        for dataset in datasets
    ]
    return listings, total


def get_dataset(session: Session, dataset_id: str) -> tuple[Dataset, list[DatasetVersion]]:
    dataset = session.get(Dataset, dataset_id)
    if dataset is None or dataset.archived_at is not None:
        raise _not_found()
    versions = _ready_versions(session, [dataset.id])[dataset.id]
    if not versions:
        raise _not_found()
    return dataset, versions


def get_ready_version(session: Session, dataset_id: str, version_id: str) -> DatasetVersion:
    """The published version ``version_id`` of ``dataset_id``, or a 404."""
    dataset = session.get(Dataset, dataset_id)
    version = session.get(DatasetVersion, version_id)
    if (
        dataset is None
        or dataset.archived_at is not None
        or version is None
        or version.dataset_id != dataset.id
        or version.status != VersionStatus.READY.value
    ):
        raise _not_found("데이터셋 버전을 찾을 수 없습니다.")
    return version


def dataset_references(session: Session, dataset: Dataset) -> list[ErrorDetail]:
    """Everything that still reads a version of ``dataset``, as user-facing lines.

    Charts are tied to a version by a foreign key. A pipeline counts when its
    current revision has a source on one of the versions, and a run counts
    while it is queued or running on one. Finished runs and old revisions are
    history: they keep pointing at the versions, which stay in the catalog.
    """
    version_ids = set(
        session.execute(
            select(DatasetVersion.id).where(DatasetVersion.dataset_id == dataset.id)
        ).scalars()
    )
    references = [
        ErrorDetail(field="chart", message=f"차트 ‘{name}’")
        for name in session.execute(
            select(Chart.name)
            .where(Chart.dataset_version_id.in_(version_ids))
            .order_by(Chart.name, Chart.id)
        ).scalars()
    ]

    def reads(graph: Any) -> bool:
        nodes = graph.get("nodes", []) if isinstance(graph, dict) else []
        return any(
            isinstance(node, dict)
            and node.get("type") == "source"
            and (node.get("params") or {}).get("dataset_version_id") in version_ids
            for node in nodes
        )

    pipelines = session.execute(
        select(Pipeline.name, PipelineRevision.graph_json)
        .join(PipelineRevision, PipelineRevision.id == Pipeline.current_revision_id)
        .where(Pipeline.archived_at.is_(None))
        .order_by(Pipeline.name, Pipeline.id)
    ).all()
    references.extend(
        ErrorDetail(field="pipeline", message=f"파이프라인 ‘{name}’")
        for name, graph in pipelines
        if reads(graph)
    )

    unfinished = session.execute(
        select(Pipeline.name, PipelineRun.inputs_json)
        .join(PipelineRevision, PipelineRevision.id == PipelineRun.revision_id)
        .join(Pipeline, Pipeline.id == PipelineRevision.pipeline_id)
        .where(PipelineRun.status.in_([JobStatus.QUEUED.value, JobStatus.RUNNING.value]))
        .order_by(Pipeline.name, PipelineRun.id)
    ).all()
    references.extend(
        ErrorDetail(field="run", message=f"실행 중인 파이프라인 ‘{name}’")
        for name, inputs in unfinished
        if any(
            isinstance(item, dict) and item.get("dataset_version_id") in version_ids
            for item in (inputs or [])
        )
    )
    return references


def archive_dataset(session: Session, dataset: Dataset) -> None:
    """Take a dataset out of use without deleting anything.

    An archived dataset no longer appears in lists, cannot be queried, charted
    or used as a pipeline source, and frees its name. Its versions, tables and
    original files stay in storage. Refused while anything still reads it.
    """
    references = dataset_references(session, dataset)
    if references:
        raise AppError(
            ErrorCode.CONFLICT,
            "이 데이터셋을 사용하는 항목이 있어 보관할 수 없습니다. "
            "아래 항목에서 먼저 다른 데이터셋으로 바꾸거나 항목을 정리해 주세요.",
            status_code=409,
            details=references,
        )
    dataset.archived_at = utcnow()
    session.add(AuditEvent(event_type="dataset.archived", target_id=dataset.id))
    session.commit()


def to_json_cell(value: Any) -> Any:
    """Convert one stored value to a JSON-safe value that survives a browser.

    Dates and times become ISO 8601 text; non-finite floats and integers
    outside the exactly representable JavaScript range become text. Decimals
    become fixed-point text with every digit ("0.0000001", never "1E-7").
    """
    if value is None or isinstance(value, bool | str):
        return value
    if isinstance(value, int):
        return value if abs(value) <= MAX_SAFE_INTEGER else str(value)
    if isinstance(value, float):
        if math.isnan(value):
            return "NaN"
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
        return value
    if isinstance(value, dt.datetime):
        return value.isoformat(sep=" ", timespec="microseconds" if value.microsecond else "seconds")
    if isinstance(value, dt.date | dt.time):
        return value.isoformat()
    if isinstance(value, Decimal):
        return format(value, "f")
    return str(value)


def preview_rows(
    store: AnalyticsStore, version: DatasetVersion, *, offset: int, limit: int
) -> list[list[Any]]:
    column_names = [column["name"] for column in (version.schema_json or {}).get("columns", [])]
    rows = store.fetch_page(
        version.physical_table, offset=offset, limit=limit, columns=column_names
    )
    return [[to_json_cell(value) for value in row] for row in rows]
