"""History API contracts: provenance, version comparison, archive (ADR-015)."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from app.db.models import Dataset, DatasetVersion, Pipeline, VersionStatus
from app.schemas.common import ApiModel
from app.schemas.datasets import ColumnType, FileAssetOut, file_asset_out
from app.services.history import Comparison, InputVersion, Provenance


class VersionRefOut(ApiModel):
    """A dataset version named for display."""

    dataset_id: str
    dataset_name: str
    version_id: str
    version_number: int
    row_count: int
    #: False when the dataset is archived (the version still exists).
    active: bool


class ProvenanceInputOut(ApiModel):
    node_id: str
    dataset_version_id: str
    version: VersionRefOut | None


class ProvenancePipelineOut(ApiModel):
    id: str
    name: str
    archived: bool


class ProvenanceRunOut(ApiModel):
    id: str
    status: str
    started_at: datetime
    ended_at: datetime | None


class ProvenanceOut(ApiModel):
    """How a version was made."""

    kind: Literal["upload", "pipeline", "unknown"]
    version: VersionRefOut
    created_at: datetime
    content_sha256: str | None
    parent_version_id: str | None
    #: The uploaded original (kind ``upload``).
    file: FileAssetOut | None
    #: The pipeline, revision and run that produced it (kind ``pipeline``).
    pipeline: ProvenancePipelineOut | None
    revision_number: int | None
    run: ProvenanceRunOut | None
    #: The exact versions the run read.
    inputs: list[ProvenanceInputOut]


class ColumnChangeOut(ApiModel):
    name: str
    change: Literal["same", "added", "removed", "type_changed"]
    base_type: ColumnType | None
    target_type: ColumnType | None
    base_null_count: int | None
    target_null_count: int | None


class VersionSideOut(ApiModel):
    version_id: str
    version_number: int
    row_count: int
    column_count: int
    content_sha256: str | None
    created_at: datetime


class RowComparisonOut(ApiModel):
    """Rows compared as multisets over the columns both versions share with the same type."""

    compared_columns: list[str]
    only_in_base: int
    only_in_target: int
    in_both: int


class ComparisonOut(ApiModel):
    base: VersionSideOut
    target: VersionSideOut
    #: Same content fingerprint: the versions hold exactly the same table.
    identical: bool
    row_count_change: int
    columns: list[ColumnChangeOut]
    #: None when no column has the same name and type in both versions.
    rows: RowComparisonOut | None


def version_ref(version: DatasetVersion) -> VersionRefOut:
    return VersionRefOut(
        dataset_id=version.dataset_id,
        dataset_name=version.dataset.name,
        version_id=version.id,
        version_number=version.version_number,
        row_count=version.row_count,
        active=version.dataset.archived_at is None,
    )


def _input_out(item: InputVersion) -> ProvenanceInputOut:
    return ProvenanceInputOut(
        node_id=item.node_id,
        dataset_version_id=item.dataset_version_id,
        version=version_ref(item.version) if item.version is not None else None,
    )


def provenance_out(found: Provenance) -> ProvenanceOut:
    version = found.version
    return ProvenanceOut(
        kind=found.kind,
        version=version_ref(version),
        created_at=version.created_at,
        content_sha256=version.content_sha256,
        parent_version_id=version.parent_version_id,
        file=file_asset_out(version.source_file) if version.source_file else None,
        pipeline=ProvenancePipelineOut(
            id=found.pipeline.id,
            name=found.pipeline.name,
            archived=found.pipeline.archived_at is not None,
        )
        if found.pipeline is not None
        else None,
        revision_number=found.revision.revision_number if found.revision is not None else None,
        run=ProvenanceRunOut(
            id=found.run.id,
            status=found.run.status,
            started_at=found.run.started_at,
            ended_at=found.run.ended_at,
        )
        if found.run is not None
        else None,
        inputs=[_input_out(item) for item in found.inputs],
    )


def _side(version: DatasetVersion) -> VersionSideOut:
    return VersionSideOut(
        version_id=version.id,
        version_number=version.version_number,
        row_count=version.row_count,
        column_count=len((version.schema_json or {}).get("columns", [])),
        content_sha256=version.content_sha256,
        created_at=version.created_at,
    )


def comparison_out(found: Comparison) -> ComparisonOut:
    rows = None
    if found.only_in_base is not None and found.only_in_target is not None:
        rows = RowComparisonOut(
            compared_columns=found.compared_columns,
            only_in_base=found.only_in_base,
            only_in_target=found.only_in_target,
            in_both=found.base.row_count - found.only_in_base,
        )
    return ComparisonOut(
        base=_side(found.base),
        target=_side(found.target),
        identical=found.base.content_sha256 is not None
        and found.base.content_sha256 == found.target.content_sha256,
        row_count_change=found.target.row_count - found.base.row_count,
        columns=[
            ColumnChangeOut(
                name=change.name,
                change=change.change,
                base_type=change.base_type,
                target_type=change.target_type,
                base_null_count=change.base_nulls,
                target_null_count=change.target_nulls,
            )
            for change in found.columns
        ],
        rows=rows,
    )


class ArchivedDatasetOut(ApiModel):
    id: str
    name: str
    archived_at: datetime
    #: Published versions kept while archived.
    version_count: int


class ArchivedPipelineOut(ApiModel):
    id: str
    name: str
    archived_at: datetime


class ArchiveOut(ApiModel):
    """Archived items, most recently archived first. Nothing in them was deleted."""

    datasets: list[ArchivedDatasetOut]
    pipelines: list[ArchivedPipelineOut]


def archive_out(datasets: list[Dataset], pipelines: list[Pipeline]) -> ArchiveOut:
    return ArchiveOut(
        datasets=[
            ArchivedDatasetOut(
                id=dataset.id,
                name=dataset.name,
                archived_at=dataset.archived_at,
                version_count=sum(
                    1 for version in dataset.versions if version.status == VersionStatus.READY.value
                ),
            )
            for dataset in datasets
        ],
        pipelines=[
            ArchivedPipelineOut(
                id=pipeline.id,
                name=pipeline.name,
                archived_at=pipeline.archived_at,
            )
            for pipeline in pipelines
        ],
    )
