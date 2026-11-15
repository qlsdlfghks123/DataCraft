"""Export API contracts (ADR-014)."""

from __future__ import annotations

from datetime import datetime

from pydantic import ConfigDict

from app.db.models import DatasetVersion, ExportFile
from app.domain.exports import ExportFormat
from app.schemas.common import ApiModel


class ExportRequest(ApiModel):
    model_config = ConfigDict(extra="forbid")

    format: ExportFormat


class ExportOut(ApiModel):
    """A file written from one dataset version. Its storage path is never exposed."""

    id: str
    dataset_id: str
    dataset_version_id: str
    version_number: int
    format: ExportFormat
    #: Name offered to the browser; display only (the file is stored under the id).
    file_name: str
    size_bytes: int
    sha256: str
    row_count: int
    #: CSV only: text cells written with a leading apostrophe (formula guard).
    guarded_cells: int
    created_at: datetime
    #: True when an existing file of the same version and format was returned.
    reused: bool


class ExportListOut(ApiModel):
    items: list[ExportOut]


def export_out(export: ExportFile, version: DatasetVersion, *, reused: bool = False) -> ExportOut:
    return ExportOut(
        id=export.id,
        dataset_id=version.dataset_id,
        dataset_version_id=version.id,
        version_number=version.version_number,
        format=export.format,
        file_name=export.file_name,
        size_bytes=export.size_bytes,
        sha256=export.sha256,
        row_count=export.row_count,
        guarded_cells=export.guarded_cells,
        created_at=export.created_at,
        reused=reused,
    )
