"""Server-side storage layout.

Every path under the storage root is derived from server-generated UUIDs.
Paths supplied by clients are never used to locate files.
"""

from __future__ import annotations

import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

UPLOADS_DIRNAME = "uploads"
STAGING_DIRNAME = ".staging"
EXPORTS_DIRNAME = "exports"
ANALYTICS_FILENAME = "analytics.duckdb"
ANALYTICS_TEMP_DIRNAME = "duckdb-tmp"


class StoragePathError(ValueError):
    """A stored relative path does not resolve inside the storage root."""


@dataclass(frozen=True)
class StorageLayout:
    root: Path

    @property
    def uploads(self) -> Path:
        return self.root / UPLOADS_DIRNAME

    @property
    def staging(self) -> Path:
        return self.uploads / STAGING_DIRNAME

    @property
    def exports(self) -> Path:
        return self.root / EXPORTS_DIRNAME

    @property
    def exports_staging(self) -> Path:
        return self.exports / STAGING_DIRNAME

    @property
    def analytics_db(self) -> Path:
        return self.root / ANALYTICS_FILENAME

    @property
    def analytics_temp(self) -> Path:
        return self.root / ANALYTICS_TEMP_DIRNAME

    def ensure(self) -> None:
        for directory in (
            self.root,
            self.uploads,
            self.staging,
            self.exports,
            self.exports_staging,
        ):
            directory.mkdir(parents=True, exist_ok=True)

    def clear_staging(self) -> int:
        """Remove partial uploads and exports left behind by an interrupted process."""
        removed = 0
        for staging in (self.staging, self.exports_staging):
            if staging.is_dir():
                for leftover in staging.iterdir():
                    if leftover.is_file():
                        leftover.unlink(missing_ok=True)
                        removed += 1
        return removed

    def new_staging_path(self) -> Path:
        return self.staging / f"{uuid.uuid4().hex}.part"

    def new_export_staging_path(self) -> Path:
        return self.exports_staging / f"{uuid.uuid4().hex}.part"

    def export_relative_path(self, export_id: str, extension: str) -> str:
        """Relative path of an export: ``exports/<uuid>.<ext>``."""
        uuid.UUID(export_id)
        if not extension.isalnum():
            raise StoragePathError("invalid extension")
        return PurePosixPath(EXPORTS_DIRNAME, f"{export_id}.{extension}").as_posix()

    def upload_relative_path(self, file_id: str, extension: str) -> str:
        """Relative path of an original upload: ``uploads/<uuid>/original.<ext>``."""
        # Both parts are server-controlled; validate anyway so a bug cannot escape the root.
        uuid.UUID(file_id)
        if not extension.isalnum():
            raise StoragePathError("invalid extension")
        return PurePosixPath(UPLOADS_DIRNAME, file_id, f"original.{extension}").as_posix()

    def resolve(self, relative_path: str) -> Path:
        """Resolve a stored relative path, refusing anything outside the root."""
        candidate = PurePosixPath(relative_path)
        if candidate.is_absolute() or ".." in candidate.parts or "\\" in relative_path:
            raise StoragePathError("path escapes storage root")
        resolved = (self.root / Path(*candidate.parts)).resolve()
        root = self.root.resolve()
        if root != resolved and root not in resolved.parents:
            raise StoragePathError("path escapes storage root")
        return resolved

    def free_bytes(self) -> int:
        return shutil.disk_usage(self.root).free
