"""Dataset and import API contracts."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import ConfigDict

from app.db.models import Dataset, DatasetVersion, FileAsset
from app.schemas.common import ApiModel

FileFormatName = Literal["csv", "xlsx", "json", "jsonl", "parquet"]
ColumnType = Literal["integer", "float", "decimal", "boolean", "string", "date", "datetime", "time"]


class FileAssetOut(ApiModel):
    """An uploaded original file. The server-side storage path is never exposed."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)

    id: str
    display_name: str
    format: FileFormatName
    size_bytes: int
    sha256: str
    created_at: datetime


class ColumnOut(ApiModel):
    name: str
    original_name: str
    position: int
    type: ColumnType
    null_count: int


class ParseWarningOut(ApiModel):
    code: str
    message: str


class DatasetOut(ApiModel):
    model_config = ConfigDict(extra="forbid", from_attributes=True)

    id: str
    name: str
    description: str
    created_at: datetime


class DatasetVersionOut(ApiModel):
    """A published, immutable dataset version. The physical table name is internal."""

    id: str
    dataset_id: str
    version_number: int
    row_count: int
    column_count: int
    columns: list[ColumnOut]
    warnings: list[ParseWarningOut]
    source: dict[str, Any]
    content_sha256: str | None
    source_file: FileAssetOut | None
    parent_version_id: str | None
    created_at: datetime


class ImportResponse(ApiModel):
    dataset: DatasetOut
    version: DatasetVersionOut
    file: FileAssetOut
    job_id: str


class DatasetSummaryOut(ApiModel):
    """One row of the dataset list."""

    id: str
    name: str
    description: str
    created_at: datetime
    version_count: int
    latest_version: DatasetVersionOut | None


class DatasetListOut(ApiModel):
    items: list[DatasetSummaryOut]
    total: int
    offset: int
    limit: int


class DatasetDetailOut(ApiModel):
    """A dataset with its published versions, newest first."""

    id: str
    name: str
    description: str
    created_at: datetime
    versions: list[DatasetVersionOut]


class ImportPreviewOut(ApiModel):
    """What importing a file would give, before anything is stored (T32).

    The file is read with the import's own rules: column names, types, empty
    values, warnings and the first rows. Nothing is kept on the server.
    """

    file_name: str
    format: FileFormatName
    size_bytes: int
    #: The encoding a CSV file was read with (null for other formats).
    encoding: Literal["utf-8", "cp949"] | None
    #: True when the server chose the encoding (none was given).
    encoding_detected: bool
    #: Worksheets of an XLSX file, in order, and the one that was read.
    sheets: list[str]
    sheet: str | None
    row_count: int
    column_count: int
    columns: list[ColumnOut]
    warnings: list[ParseWarningOut]
    #: The first rows; cells are JSON scalars in column order.
    rows: list[list[Any]]


class PreviewColumnOut(ApiModel):
    name: str
    type: ColumnType


class PreviewOut(ApiModel):
    """A page of rows. Cells are JSON scalars in column order."""

    columns: list[PreviewColumnOut]
    rows: list[list[Any]]
    offset: int
    limit: int
    total_rows: int


def file_asset_out(asset: FileAsset) -> FileAssetOut:
    return FileAssetOut.model_validate(asset)


def dataset_out(dataset: Dataset) -> DatasetOut:
    return DatasetOut.model_validate(dataset)


def dataset_version_out(version: DatasetVersion) -> DatasetVersionOut:
    document: dict[str, Any] = version.schema_json or {}
    columns = [ColumnOut.model_validate(column) for column in document.get("columns", [])]
    return DatasetVersionOut(
        id=version.id,
        dataset_id=version.dataset_id,
        version_number=version.version_number,
        row_count=version.row_count,
        column_count=len(columns),
        columns=columns,
        warnings=[ParseWarningOut.model_validate(w) for w in document.get("warnings", [])],
        source=dict(document.get("source", {})),
        content_sha256=version.content_sha256,
        source_file=file_asset_out(version.source_file) if version.source_file else None,
        parent_version_id=version.parent_version_id,
        created_at=version.created_at,
    )
