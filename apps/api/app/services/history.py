"""History: where a dataset version came from, and how two versions differ (ADR-015).

Provenance is read from what the catalog already records: the uploaded file
of an import, or the pipeline, revision, run and exact input versions of a
pipeline result. A comparison states the schema changes column by column and
counts rows that are only in one of the versions, compared over the columns
both versions have with the same type, as multisets (a repeated row counts
as often as it occurs; empty values equal each other).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import duckdb
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.db.analytics_store import AnalyticsStore, QueryInterrupted
from app.db.models import (
    AuditEvent,
    Dataset,
    DatasetVersion,
    Pipeline,
    PipelineRevision,
    PipelineRun,
    VersionStatus,
)


@dataclass(frozen=True)
class InputVersion:
    node_id: str
    dataset_version_id: str
    #: None when the version is no longer in the catalog (it always is today).
    version: DatasetVersion | None


@dataclass(frozen=True)
class Provenance:
    kind: str  # "upload" | "pipeline" | "unknown"
    version: DatasetVersion
    pipeline: Pipeline | None
    revision: PipelineRevision | None
    run: PipelineRun | None
    inputs: list[InputVersion]


@dataclass(frozen=True)
class ColumnChange:
    name: str
    base_type: str | None
    target_type: str | None
    base_nulls: int | None
    target_nulls: int | None

    @property
    def change(self) -> str:
        if self.base_type is None:
            return "added"
        if self.target_type is None:
            return "removed"
        if self.base_type != self.target_type:
            return "type_changed"
        return "same"


@dataclass(frozen=True)
class Comparison:
    base: DatasetVersion
    target: DatasetVersion
    columns: list[ColumnChange]
    #: Columns the rows were compared on (same name and type in both).
    compared_columns: list[str]
    #: None when no column could be compared.
    only_in_base: int | None
    only_in_target: int | None


def _columns(version: DatasetVersion) -> list[dict[str, Any]]:
    return list((version.schema_json or {}).get("columns", []))


def run_inputs(session: Session, run: PipelineRun) -> list[InputVersion]:
    inputs = []
    for item in run.inputs_json or []:
        if not isinstance(item, dict):
            continue
        version_id = str(item.get("dataset_version_id", ""))
        inputs.append(
            InputVersion(
                node_id=str(item.get("node_id", "")),
                dataset_version_id=version_id,
                version=session.get(DatasetVersion, version_id),
            )
        )
    return inputs


def provenance(session: Session, version: DatasetVersion) -> Provenance:
    """How ``version`` was made: an upload, or a pipeline run with its exact inputs."""
    source = (version.schema_json or {}).get("source", {})
    if version.source_file is not None:
        return Provenance("upload", version, None, None, None, [])
    if source.get("format") == "pipeline":
        run = session.get(PipelineRun, source.get("run_id", ""))
        revision = session.get(PipelineRevision, source.get("revision_id", ""))
        pipeline = session.get(Pipeline, source.get("pipeline_id", ""))
        return Provenance(
            "pipeline",
            version,
            pipeline,
            revision,
            run,
            run_inputs(session, run) if run is not None else [],
        )
    return Provenance("unknown", version, None, None, None, [])


def runs_that_produced(session: Session, version: DatasetVersion) -> list[PipelineRun]:
    """Runs whose result is this version (several when later runs reused it)."""
    return list(
        session.execute(
            select(PipelineRun)
            .where(PipelineRun.output_version_id == version.id)
            .order_by(PipelineRun.started_at, PipelineRun.id)
        ).scalars()
    )


def _version_of(session: Session, dataset: Dataset, version_id: str, field: str) -> DatasetVersion:
    version = session.get(DatasetVersion, version_id)
    if (
        version is None
        or version.dataset_id != dataset.id
        or version.status != VersionStatus.READY.value
    ):
        raise AppError(
            ErrorCode.NOT_FOUND,
            "비교할 데이터셋 버전을 찾을 수 없습니다.",
            status_code=404,
        )
    return version


def compare_versions(
    session: Session,
    store: AnalyticsStore,
    settings: Settings,
    dataset: Dataset,
    base_id: str,
    target_id: str,
) -> Comparison:
    base = _version_of(session, dataset, base_id, "base")
    target = _version_of(session, dataset, target_id, "target")
    base_columns = {column["name"]: column for column in _columns(base)}
    target_columns = {column["name"]: column for column in _columns(target)}

    changes: list[ColumnChange] = []
    for name, column in base_columns.items():
        other = target_columns.get(name)
        changes.append(
            ColumnChange(
                name=name,
                base_type=column["type"],
                target_type=other["type"] if other else None,
                base_nulls=int(column.get("null_count", 0)),
                target_nulls=int(other.get("null_count", 0)) if other else None,
            )
        )
    for name, column in target_columns.items():
        if name not in base_columns:
            changes.append(
                ColumnChange(
                    name=name,
                    base_type=None,
                    target_type=column["type"],
                    base_nulls=None,
                    target_nulls=int(column.get("null_count", 0)),
                )
            )
    compared = [change.name for change in changes if change.change == "same"]

    only_in_base: int | None = None
    only_in_target: int | None = None
    if compared:
        timeout = settings.sql_timeout_seconds
        try:
            only_in_base, only_in_target = store.rows_only_in_each(
                base.physical_table,
                target.physical_table,
                compared,
                timeout_seconds=timeout,
            )
        except QueryInterrupted as interrupted:
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                f"두 버전의 행을 {timeout:g}초 안에 비교하지 못해 중단했습니다.",
                status_code=408,
            ) from interrupted
        except duckdb.OutOfMemoryException as error:
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                "두 버전을 비교하는 중 메모리 한도를 넘었습니다.",
                status_code=413,
            ) from error
    return Comparison(
        base=base,
        target=target,
        columns=changes,
        compared_columns=compared,
        only_in_base=only_in_base,
        only_in_target=only_in_target,
    )


# --- archive ------------------------------------------------------------------


def archived(session: Session) -> tuple[list[Dataset], list[Pipeline]]:
    """Archived datasets and pipelines, most recently archived first."""
    datasets = list(
        session.execute(
            select(Dataset)
            .where(Dataset.archived_at.is_not(None))
            .order_by(Dataset.archived_at.desc(), Dataset.id)
        ).scalars()
    )
    pipelines = list(
        session.execute(
            select(Pipeline)
            .where(Pipeline.archived_at.is_not(None))
            .order_by(Pipeline.archived_at.desc(), Pipeline.id)
        ).scalars()
    )
    return datasets, pipelines


def _name_taken(kind: str, name: str) -> AppError:
    return AppError(
        ErrorCode.CONFLICT,
        f"같은 이름(‘{name}’)의 {kind}이(가) 이미 있어 되돌릴 수 없습니다. "
        "먼저 그 항목의 이름을 바꾸거나 보관해 주세요.",
        status_code=409,
    )


def unarchive_dataset(session: Session, dataset_id: str) -> Dataset:
    """Bring an archived dataset back. Nothing was deleted, so it is whole again."""
    dataset = session.get(Dataset, dataset_id)
    if dataset is None or dataset.archived_at is None:
        raise AppError(ErrorCode.NOT_FOUND, "보관한 데이터셋을 찾을 수 없습니다.", status_code=404)
    clash = session.execute(
        select(Dataset.id).where(Dataset.name == dataset.name, Dataset.archived_at.is_(None))
    ).first()
    if clash is not None:
        raise _name_taken("데이터셋", dataset.name)
    dataset.archived_at = None
    session.add(AuditEvent(event_type="dataset.unarchived", target_id=dataset.id))
    session.commit()
    return dataset


def unarchive_pipeline(session: Session, pipeline_id: str) -> Pipeline:
    pipeline = session.get(Pipeline, pipeline_id)
    if pipeline is None or pipeline.archived_at is None:
        raise AppError(
            ErrorCode.NOT_FOUND, "보관한 파이프라인을 찾을 수 없습니다.", status_code=404
        )
    clash = session.execute(
        select(Pipeline.id).where(Pipeline.name == pipeline.name, Pipeline.archived_at.is_(None))
    ).first()
    if clash is not None:
        raise _name_taken("파이프라인", pipeline.name)
    pipeline.archived_at = None
    session.add(AuditEvent(event_type="pipeline.unarchived", target_id=pipeline.id))
    session.commit()
    return pipeline
