"""Saved expectations of a dataset (T42, ADR-028).

A dataset keeps one list of rules (``app.domain.expectations``). Saving
checks the rules against the newest published version, so a rule names a
column that exists and has a type it can be checked on. Checking a version
reads only the columns the rules use and counts the rows that break each
rule, within the quality time limit; nothing is stored, because the rules
can change while a version never does.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

import duckdb
import polars as pl
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import AppError, ErrorCode
from app.core.logging import get_logger
from app.db.analytics_store import AnalyticsStore, QueryInterrupted
from app.db.models import AuditEvent, Dataset, DatasetExpectation, DatasetVersion
from app.domain import expectations
from app.domain.nodes import ColumnSchema, NodeValidationError, TableSchema
from app.domain.pipeline import ExpectationList, ExpectationRule, UniqueRule
from app.schemas.common import ErrorDetail
from app.services.datasets import get_dataset
from app.services.quality import Deadline, QualityGate
from app.services.transformations import latest_ready_version

logger = get_logger("expectations")

#: Version of the stored rules document.
RULES_SCHEMA_VERSION = 1

_RULES = TypeAdapter(ExpectationList)


@dataclass(frozen=True)
class SavedExpectations:
    dataset: Dataset
    rules: list[ExpectationRule]
    #: When the rules were last saved; null when none were saved yet.
    updated_at: datetime | None


@dataclass(frozen=True)
class VersionCheck:
    version: DatasetVersion
    results: list[expectations.RuleResult]

    @property
    def passed(self) -> bool:
        return all(result.passed for result in self.results)


def schema_of(version: DatasetVersion) -> TableSchema:
    columns = (version.schema_json or {}).get("columns", [])
    return TableSchema(tuple(ColumnSchema(c["name"], c["type"]) for c in columns))


def _stored_rules(row: DatasetExpectation | None) -> list[ExpectationRule]:
    if row is None:
        return []
    try:
        return list(_RULES.validate_python((row.rules_json or {}).get("rules", [])))
    except ValidationError:
        # Written by this module only; a document it cannot read is treated as empty.
        logger.warning(
            "stored expectations could not be read", extra={"dataset_id": row.dataset_id}
        )
        return []


def get_expectations(session: Session, dataset_id: str) -> SavedExpectations:
    """The rules saved for an active dataset (an empty list when none were saved)."""
    dataset, _ = get_dataset(session, dataset_id)
    row = session.get(DatasetExpectation, dataset.id)
    return SavedExpectations(
        dataset=dataset,
        rules=_stored_rules(row),
        updated_at=row.updated_at if row is not None else None,
    )


def rules_for_dataset(session: Session, dataset_id: str) -> list[ExpectationRule]:
    """The saved rules of a dataset, or none when it has none or is not usable."""
    row = session.get(DatasetExpectation, dataset_id)
    return _stored_rules(row)


def _invalid(error: NodeValidationError) -> AppError:
    return AppError(
        ErrorCode.VALIDATION_ERROR,
        f"규칙을 저장하지 못했습니다. {error.message}",
        status_code=422,
        details=[ErrorDetail(field=error.field, message=error.message)],
    )


def save_expectations(
    session: Session, dataset_id: str, rules: Sequence[ExpectationRule]
) -> SavedExpectations:
    """Replace the dataset's rules after checking them against its newest version.

    Every rule must be complete and fit that version (422 otherwise). An
    empty list removes the rules.
    """
    dataset, _ = get_dataset(session, dataset_id)
    latest = latest_ready_version(session, dataset.id)
    if latest is None:  # pragma: no cover - get_dataset requires a published version
        raise AppError(ErrorCode.NOT_FOUND, "데이터셋을 찾을 수 없습니다.", status_code=404)
    try:
        expectations.check_rules(rules, schema_of(latest), "")
    except NodeValidationError as error:
        raise _invalid(error) from error

    row = session.get(DatasetExpectation, dataset.id)
    document = {
        "schema_version": RULES_SCHEMA_VERSION,
        "rules": [rule.model_dump(mode="json") for rule in rules],
    }
    if row is None:
        row = DatasetExpectation(dataset_id=dataset.id, rules_json=document)
        session.add(row)
    else:
        row.rules_json = document
    session.add(
        AuditEvent(
            event_type="dataset_expectations.updated",
            target_id=dataset.id,
            metadata_json={"rules": len(rules)},
        )
    )
    session.commit()
    session.refresh(row)
    return SavedExpectations(dataset=dataset, rules=list(rules), updated_at=row.updated_at)


def _columns_used(rules: Sequence[ExpectationRule], schema: TableSchema) -> list[str]:
    """Columns of ``schema`` the rules read, in table order."""
    wanted: set[str] = set()
    for rule in rules:
        wanted.update(rule.columns if isinstance(rule, UniqueRule) else [rule.column])
    return [name for name in schema.names if name in wanted]


def check_version(
    store: AnalyticsStore,
    settings: Settings,
    gate: QualityGate,
    version: DatasetVersion,
    rules: Sequence[ExpectationRule],
) -> VersionCheck:
    """Count the rows of ``version`` that break each rule.

    A rule that no longer fits the version (its column is gone or changed
    type) is reported with its problem. Stopped after the quality time limit
    (408) or the analytics memory limit (413).
    """
    schema = schema_of(version)
    columns = _columns_used(rules, schema)
    timeout = settings.quality_timeout_seconds
    with gate.slot():
        deadline = Deadline(timeout)

        def checkpoint() -> None:
            deadline.remaining()

        try:
            # Only the columns the rules read; a rule whose column is missing
            # is judged the same against them as against the whole version.
            frame = (
                store.read_frame(version.physical_table, columns, checkpoint=checkpoint)
                if columns
                else pl.DataFrame()
            )
            used = TableSchema(tuple(c for c in schema.columns if c.name in set(columns)))
            results = expectations.evaluate(frame.lazy(), used, rules, checkpoint)
        except QueryInterrupted as interrupted:
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                f"규칙 검사를 {timeout:g}초 안에 끝내지 못해 중단했습니다.",
                status_code=408,
            ) from interrupted
        except duckdb.OutOfMemoryException as error:
            raise AppError(
                ErrorCode.RESOURCE_LIMIT,
                "규칙 검사 중 메모리 한도를 넘어 중단했습니다.",
                status_code=413,
            ) from error
    return VersionCheck(version=version, results=results)
