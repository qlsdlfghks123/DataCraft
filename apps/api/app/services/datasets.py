"""Dataset catalog queries and row previews.

Only published (``ready``) versions of datasets that are not archived are ever
returned. Anything else behaves as if it did not exist.
"""

from __future__ import annotations

import datetime as dt
import math
from dataclasses import dataclass
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core.errors import AppError, ErrorCode
from app.db.analytics_store import AnalyticsStore
from app.db.models import Dataset, DatasetVersion, VersionStatus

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


def to_json_cell(value: Any) -> Any:
    """Convert one stored value to a JSON-safe value that survives a browser.

    Dates and times become ISO 8601 text; non-finite floats and integers
    outside the exactly representable JavaScript range become text.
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
    return str(value)


def preview_rows(
    store: AnalyticsStore, version: DatasetVersion, *, offset: int, limit: int
) -> list[list[Any]]:
    column_names = [column["name"] for column in (version.schema_json or {}).get("columns", [])]
    rows = store.fetch_page(
        version.physical_table, offset=offset, limit=limit, columns=column_names
    )
    return [[to_json_cell(value) for value in row] for row in rows]
