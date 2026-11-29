"""Reset the stored data: originals, analytics data and everything built on them (ADR-032).

What is removed: every catalog record (datasets and their versions, original
files, pipelines with their revisions and runs, charts, dashboards, saved
queries, quality reports and saved rules, export records, jobs and the
change history), the analytics database, the files in ``uploads`` and
``exports`` and unfinished SQL result files. What stays: the catalog schema
(so the app starts as on a fresh install), the ``backups`` folder (the
catalog copies made before updates and the archives made before earlier
resets), ``last-backup.json`` and the settings in ``.env``.

Unless the caller opts out, an archive of everything that is about to be
removed is written first to ``backups/before-reset``. It has the same layout
as an archive of ``scripts/backup.ps1``, with its ``.sha256`` file next to it,
so ``scripts/restore.ps1`` restores it once it is copied out of the volume.
Nothing is removed if the archive cannot be written.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import stat
import tarfile
from contextlib import ExitStack
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import Engine, delete, func, select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.core.storage import (
    ANALYTICS_FILENAME,
    EXPORTS_DIRNAME,
    RESET_BACKUP_DIRNAME,
    SQL_RESULTS_DIRNAME,
    STAGING_DIRNAME,
    UPLOADS_DIRNAME,
)
from app.db.analytics_store import AnalyticsStore
from app.db.models import (
    AuditEvent,
    Base,
    Chart,
    Dashboard,
    Dataset,
    DatasetVersion,
    ExportFile,
    FileAsset,
    Pipeline,
    SavedQuery,
)
from app.db.sqlite import BACKUP_DIRNAME, METADATA_FILENAME, backup_database
from app.services.imports import ImportGate
from app.services.quality import QualityGate
from app.services.query_executor import QueryRegistry
from app.workers.jobs import JobRunner

#: What the person types to confirm. The server checks it as well as the screen.
RESET_CONFIRMATION = "데이터 초기화"
#: Folders inside ``uploads`` and ``exports`` that are not user data.
_KEPT_DIRS = frozenset({STAGING_DIRNAME, SQL_RESULTS_DIRNAME})

logger = get_logger("storage_reset")


@dataclass(frozen=True)
class ResetCounts:
    """What the catalog lists now: the things a reset removes."""

    datasets: int
    dataset_versions: int
    uploaded_files: int
    pipelines: int
    charts: int
    dashboards: int
    saved_queries: int
    exports: int


@dataclass(frozen=True)
class ResetBackup:
    #: The archive's name in ``backups/before-reset`` (no folder).
    file_name: str
    size_bytes: int
    sha256: str


@dataclass(frozen=True)
class ResetResult:
    removed: ResetCounts
    backup: ResetBackup | None


def count_contents(session: Session) -> ResetCounts:
    def count(model: type[Base]) -> int:
        return int(session.execute(select(func.count()).select_from(model)).scalar_one())

    return ResetCounts(
        datasets=count(Dataset),
        dataset_versions=count(DatasetVersion),
        uploaded_files=count(FileAsset),
        pipelines=count(Pipeline),
        charts=count(Chart),
        dashboards=count(Dashboard),
        saved_queries=count(SavedQuery),
        exports=count(ExportFile),
    )


def check_confirmation(confirmation: str) -> None:
    if confirmation.strip() != RESET_CONFIRMATION:
        raise AppError(
            ErrorCode.VALIDATION_ERROR,
            "확인 문구가 맞지 않아 초기화하지 않았습니다. "
            f"‘{RESET_CONFIRMATION}’를 정확히 입력해 주세요.",
            status_code=400,
        )


# --- the backup --------------------------------------------------------------


def _user_files(directory: Path) -> list[Path]:
    """Regular files and folders of ``uploads``/``exports`` that hold user data."""
    if not directory.is_dir():
        return []
    return sorted(entry for entry in directory.iterdir() if entry.name not in _KEPT_DIRS)


def _tree_bytes(path: Path) -> int:
    info = path.lstat()
    if stat.S_ISREG(info.st_mode):
        return info.st_size
    if not stat.S_ISDIR(info.st_mode):
        return 0
    total = 0
    for directory, _folders, files in os.walk(path, followlinks=False):
        for name in files:
            child = Path(directory, name).lstat()
            if stat.S_ISREG(child.st_mode):
                total += child.st_size
    return total


def _plain_entries_only(member: tarfile.TarInfo) -> tarfile.TarInfo | None:
    """Keep files and folders only (restore.ps1 refuses links), without owners."""
    if not (member.isfile() or member.isdir()):
        return None
    member.uid = member.gid = 0
    member.uname = member.gname = ""
    return member


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_backup(settings: Settings, store: AnalyticsStore) -> ResetBackup:
    """Archive the catalog, the analytics database, the originals and the exports.

    Entries are named like the archives of scripts/backup.ps1 (``./metadata.sqlite``,
    ``./analytics.duckdb``, ``./uploads/...``, ``./exports/...``).
    """
    storage = settings.storage
    root = storage.root
    catalog = root / METADATA_FILENAME
    targets = [
        *(_user_files(storage.uploads)),
        *(_user_files(storage.exports)),
    ]
    needed = (
        _tree_bytes(catalog)
        + _tree_bytes(storage.analytics_db)
        + sum(_tree_bytes(path) for path in targets)
    )
    # Compression only makes it smaller; the reserve stays free afterwards.
    if storage.free_bytes() - needed < settings.min_free_disk_bytes:
        raise AppError(
            ErrorCode.RESOURCE_LIMIT,
            "백업을 만들 디스크 공간이 부족해 초기화하지 않았습니다. 공간을 확보하거나, "
            "백업 없이 초기화하려면 ‘초기화 전에 백업 만들기’를 끄세요.",
            status_code=507,
        )

    folder = root / BACKUP_DIRNAME / RESET_BACKUP_DIRNAME
    folder.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    name = f"datacraft-before-reset-{stamp}.tar.gz"
    counter = 1
    while (folder / name).exists():  # two resets within one second keep both archives
        counter += 1
        name = f"datacraft-before-reset-{stamp}-{counter}.tar.gz"
    archive = folder / name
    partial = folder / f".{name}.part"
    catalog_copy: Path | None = None
    try:
        # SQLite's online backup gives a consistent copy of the catalog.
        catalog_copy = backup_database(catalog, folder, "reset-snapshot")
        with tarfile.open(partial, "w:gz") as tar:
            tar.add(catalog_copy, arcname=f"./{METADATA_FILENAME}", filter=_plain_entries_only)
            with store.frozen_file() as analytics:
                tar.add(analytics, arcname=f"./{ANALYTICS_FILENAME}", filter=_plain_entries_only)
            for top in (UPLOADS_DIRNAME, EXPORTS_DIRNAME):
                tar.add(root / top, arcname=f"./{top}", recursive=False, filter=_plain_entries_only)
            for path in targets:
                relative = path.relative_to(root).as_posix()
                tar.add(path, arcname=f"./{relative}", filter=_plain_entries_only)
        digest = _sha256(partial)
        partial.replace(archive)
        (folder / f"{name}.sha256").write_text(f"{digest}  {name}\n", encoding="ascii")
    except BaseException:
        partial.unlink(missing_ok=True)
        archive.unlink(missing_ok=True)
        raise
    finally:
        if catalog_copy is not None:
            catalog_copy.unlink(missing_ok=True)
    size = archive.stat().st_size
    logger.info("backup written before reset", extra={"backup_file": name, "size_bytes": size})
    return ResetBackup(file_name=name, size_bytes=size, sha256=digest)


# --- the reset ---------------------------------------------------------------


def _remove_user_files(directory: Path) -> None:
    for entry in _user_files(directory):
        info = entry.lstat()
        if stat.S_ISDIR(info.st_mode):
            shutil.rmtree(entry)
        else:
            entry.unlink(missing_ok=True)
    results = directory / SQL_RESULTS_DIRNAME
    if results.is_dir():
        for leftover in results.iterdir():
            if not leftover.is_dir():
                leftover.unlink(missing_ok=True)


def _clear_catalog(session: Session, counts: ResetCounts, backup: ResetBackup | None) -> None:
    # Every table is emptied after the tables that refer to it, in one transaction.
    # The one cycle (a pipeline points at its current revision) is cut first. A
    # version may name its parent version and RESTRICT is checked row by row, so
    # versions go from the newest descendants up (their rows cannot be updated).
    session.execute(update(Pipeline).values(current_revision_id=None))
    versions = DatasetVersion.__table__
    for table in reversed(Base.metadata.sorted_tables):
        if table is versions:
            parents = select(DatasetVersion.parent_version_id).where(
                DatasetVersion.parent_version_id.is_not(None)
            )
            while session.execute(select(func.count()).select_from(DatasetVersion)).scalar_one():
                session.execute(delete(DatasetVersion).where(DatasetVersion.id.not_in(parents)))
        else:
            session.execute(table.delete())
    session.add(
        AuditEvent(
            event_type="storage.reset",
            metadata_json={
                **counts.__dict__,
                "backup_file": backup.file_name if backup else None,
            },
        )
    )
    session.commit()


def _compact_catalog(engine: Engine) -> None:
    """Give the space of the removed rows back to the disk."""
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        connection.exec_driver_sql("VACUUM")
        connection.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")


def reset_storage(
    *,
    session: Session,
    engine: Engine,
    settings: Settings,
    store: AnalyticsStore,
    runner: JobRunner,
    import_gate: ImportGate,
    quality_gate: QualityGate,
    query_registry: QueryRegistry,
    backup: bool,
) -> ResetResult:
    """Back up (unless asked not to), then remove all stored data. See the module docstring."""
    if not runner.wait_idle(0):
        raise AppError(
            ErrorCode.CONFLICT,
            "실행 중인 파이프라인이 있어 초기화하지 않았습니다. 실행이 끝난 뒤 다시 시도해 주세요.",
            status_code=409,
        )
    if query_registry.running_count():
        raise AppError(
            ErrorCode.CONFLICT,
            "실행 중인 SQL 쿼리가 있어 초기화하지 않았습니다. 쿼리가 끝난 뒤 다시 시도해 주세요.",
            status_code=409,
        )
    with ExitStack() as held:
        # Every import slot and the quality slot are held, so neither can start meanwhile.
        for _ in range(import_gate.limit):
            held.enter_context(import_gate.slot())
        held.enter_context(quality_gate.slot())

        counts = count_contents(session)
        made = write_backup(settings, store) if backup else None
        _clear_catalog(session, counts, made)
        store.recreate()
        storage = settings.storage
        _remove_user_files(storage.uploads)
        _remove_user_files(storage.exports)
        storage.ensure()
    _compact_catalog(engine)
    logger.info(
        "stored data reset",
        extra={**counts.__dict__, "backup_file": made.file_name if made else None},
    )
    return ResetResult(removed=counts, backup=made)
