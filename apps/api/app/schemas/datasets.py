"""Dataset and import API contracts."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import ConfigDict

from app.schemas.common import ApiModel

FileFormatName = Literal["csv", "xlsx", "json", "jsonl", "parquet"]


class FileAssetOut(ApiModel):
    """An uploaded original file. The server-side storage path is never exposed."""

    model_config = ConfigDict(extra="forbid", from_attributes=True)

    id: str
    display_name: str
    format: FileFormatName
    size_bytes: int
    sha256: str
    created_at: datetime


class ImportResponse(ApiModel):
    file: FileAssetOut
