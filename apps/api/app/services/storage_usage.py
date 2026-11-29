"""How much each part of the storage folder takes, and the last backup (T33, ADR-024).

The folder is walked on request; links are not followed and no path leaves
the server. The last backup is read from ``last-backup.json``, which
``scripts/backup.ps1`` writes into the volume after a verified backup: the
backups themselves live on the host, out of the API's sight.
"""

from __future__ import annotations

import json
import os
import re
import stat
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Literal

from app.core.config import Settings
from app.core.storage import (
    ANALYTICS_FILENAME,
    ANALYTICS_TEMP_DIRNAME,
    EXPORTS_DIRNAME,
    LAST_BACKUP_FILENAME,
    RESET_BACKUP_DIRNAME,
    SQL_RESULTS_DIRNAME,
    STAGING_DIRNAME,
    UPLOADS_DIRNAME,
)
from app.db.sqlite import BACKUP_DIRNAME, METADATA_FILENAME

StorageKey = Literal[
    "catalog",
    "analytics",
    "uploads",
    "exports",
    "catalog_backups",
    "reset_backups",
    "temporary",
    "other",
]
#: The order the items are listed in.
STORAGE_KEYS: tuple[StorageKey, ...] = (
    "catalog",
    "analytics",
    "uploads",
    "exports",
    "catalog_backups",
    "reset_backups",
    "temporary",
    "other",
)
#: A backup record larger than this is not read.
MAX_BACKUP_RECORD_BYTES = 4096
_BACKUP_FILE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$")


@dataclass(frozen=True)
class StorageItem:
    key: StorageKey
    bytes: int
    files: int


@dataclass(frozen=True)
class LastBackup:
    finished_at: datetime
    file_name: str
    size_bytes: int


@dataclass(frozen=True)
class StorageUsage:
    items: list[StorageItem]
    total_bytes: int
    free_bytes: int
    last_backup: LastBackup | None


def classify(parts: tuple[str, ...]) -> StorageKey:
    """Which item a file belongs to, from its path relative to the storage root."""
    top = parts[0]
    if len(parts) == 1:
        if top.startswith(METADATA_FILENAME):
            return "catalog"  # the database and its -wal / -shm / -journal files
        if top.startswith(ANALYTICS_FILENAME):
            return "analytics"  # the database and its .wal file
        return "other"
    second = parts[1]
    if top == UPLOADS_DIRNAME:
        return "temporary" if second == STAGING_DIRNAME else "uploads"
    if top == EXPORTS_DIRNAME:
        return "temporary" if second in {STAGING_DIRNAME, SQL_RESULTS_DIRNAME} else "exports"
    if top == ANALYTICS_TEMP_DIRNAME:
        return "temporary"
    if top == BACKUP_DIRNAME:
        # Archives written before a storage reset (ADR-032) sit in their own folder.
        if second == RESET_BACKUP_DIRNAME and len(parts) > 2:
            return "reset_backups"
        return "catalog_backups"
    return "other"


def _walk(root: Path) -> dict[StorageKey, list[int]]:
    totals: dict[StorageKey, list[int]] = {key: [0, 0] for key in STORAGE_KEYS}
    for directory, folders, files in os.walk(root, followlinks=False):
        base = Path(directory)
        relative = base.relative_to(root).parts
        for name in files:
            try:
                info = (base / name).lstat()
            except OSError:
                continue
            if not stat.S_ISREG(info.st_mode):
                continue  # links and special files are not counted
            item = totals[classify((*relative, name))]
            item[0] += info.st_size
            item[1] += 1
        # os.walk does not descend into linked folders with followlinks=False.
        folders.sort()
    return totals


def read_last_backup(path: Path) -> LastBackup | None:
    """The backup record, or None when it is missing or not exactly as written."""
    try:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BACKUP_RECORD_BYTES:
            return None
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    finished = data.get("finished_at")
    name = data.get("file_name")
    size = data.get("size_bytes")
    if not isinstance(finished, str) or not isinstance(name, str):
        return None
    if not isinstance(size, int) or isinstance(size, bool) or size < 0:
        return None
    if not _BACKUP_FILE_NAME.match(name):
        return None
    try:
        finished_at = datetime.fromisoformat(finished)
    except ValueError:
        return None
    if finished_at.tzinfo is None:
        return None
    return LastBackup(finished_at=finished_at, file_name=name, size_bytes=size)


def storage_usage(settings: Settings) -> StorageUsage:
    storage = settings.storage
    totals = _walk(storage.root)
    items = [StorageItem(key, *totals[key]) for key in STORAGE_KEYS]
    return StorageUsage(
        items=items,
        total_bytes=sum(item.bytes for item in items),
        free_bytes=storage.free_bytes(),
        last_backup=read_last_backup(storage.root / LAST_BACKUP_FILENAME),
    )
