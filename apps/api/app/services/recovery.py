"""Startup reconciliation between the SQLite catalog and DuckDB.

Run once before the API accepts requests. It only removes artifacts that were
never published (and therefore never visible to the user). Anything it does
not recognise is reported and left untouched.
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.logging import get_logger
from app.db.analytics_store import AnalyticsStore
from app.db.models import Dataset, DatasetVersion, FileAsset, VersionStatus
from app.services.imports import remove_stored_file

logger = get_logger("recovery")


@dataclass(frozen=True)
class ReconcileReport:
    unpublished_versions_removed: int = 0
    empty_datasets_removed: int = 0
    unreferenced_files_removed: int = 0
    unknown_tables: int = 0
    missing_tables: int = 0

    @property
    def changed(self) -> bool:
        return bool(
            self.unpublished_versions_removed
            or self.empty_datasets_removed
            or self.unreferenced_files_removed
        )


def reconcile_unpublished(
    session: Session, store: AnalyticsStore, settings: Settings
) -> ReconcileReport:
    # 1. Versions that never reached ``ready``: drop their table, then the row.
    unpublished = list(
        session.execute(
            select(DatasetVersion).where(DatasetVersion.status != VersionStatus.READY.value)
        ).scalars()
    )
    for version in unpublished:
        store.drop_table(version.physical_table)
        session.delete(version)
    session.flush()

    # 2. Datasets left without any version by step 1.
    version_count = (
        select(func.count())
        .select_from(DatasetVersion)
        .where(DatasetVersion.dataset_id == Dataset.id)
        .scalar_subquery()
    )
    empty_datasets = list(session.execute(select(Dataset).where(version_count == 0)).scalars())
    for dataset in empty_datasets:
        session.delete(dataset)
    session.flush()

    # 3. Original files that no version refers to (their import never completed).
    referenced = select(DatasetVersion.source_file_id).where(
        DatasetVersion.source_file_id.is_not(None)
    )
    orphan_files = list(
        session.execute(select(FileAsset).where(FileAsset.id.not_in(referenced))).scalars()
    )
    orphan_paths = [asset.stored_path for asset in orphan_files]
    for asset in orphan_files:
        session.delete(asset)
    session.commit()
    for stored_path in orphan_paths:
        remove_stored_file(settings.storage.resolve(stored_path))

    # 4. Report (never repair) any remaining disagreement between the two stores.
    published_tables = set(session.execute(select(DatasetVersion.physical_table)).scalars().all())
    existing_tables = set(store.list_tables())
    report = ReconcileReport(
        unpublished_versions_removed=len(unpublished),
        empty_datasets_removed=len(empty_datasets),
        unreferenced_files_removed=len(orphan_files),
        unknown_tables=len(existing_tables - published_tables),
        missing_tables=len(published_tables - existing_tables),
    )
    if report.changed:
        logger.info("removed unpublished import artifacts", extra=_as_extra(report))
    if report.unknown_tables or report.missing_tables:
        # Not touched automatically: this needs a person to look at backups.
        logger.error("catalog and analytics store disagree", extra=_as_extra(report))
    return report


def _as_extra(report: ReconcileReport) -> dict[str, int]:
    return {
        "unpublished_versions_removed": report.unpublished_versions_removed,
        "empty_datasets_removed": report.empty_datasets_removed,
        "unreferenced_files_removed": report.unreferenced_files_removed,
        "unknown_tables": report.unknown_tables,
        "missing_tables": report.missing_tables,
    }
