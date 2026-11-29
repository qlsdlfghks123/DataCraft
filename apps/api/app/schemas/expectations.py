"""Saved expectations API contracts (T42, ADR-028)."""

from __future__ import annotations

from datetime import datetime

from pydantic import ConfigDict, Field

from app.domain.pipeline import ExpectationList, ExpectationRule
from app.schemas.common import ApiModel
from app.services.expectations import SavedExpectations, VersionCheck


class ExpectationsUpdate(ApiModel):
    model_config = ConfigDict(extra="forbid")

    rules: ExpectationList = Field(default_factory=list)


class ExpectationsOut(ApiModel):
    dataset_id: str
    rules: list[ExpectationRule]
    #: When the rules were last saved; null when none were saved yet.
    updated_at: datetime | None


class RuleResultOut(ApiModel):
    index: int
    #: The rule in one short Korean phrase.
    description: str
    passed: bool
    #: Rows that break the rule; null when it could not be checked.
    broken_rows: int | None
    #: Why the rule could not be checked (e.g. its column is gone); null otherwise.
    problem: str | None


class ExpectationCheckOut(ApiModel):
    dataset_id: str
    dataset_version_id: str
    version_number: int
    row_count: int
    passed: bool
    results: list[RuleResultOut]


def expectations_out(saved: SavedExpectations) -> ExpectationsOut:
    return ExpectationsOut(
        dataset_id=saved.dataset.id, rules=saved.rules, updated_at=saved.updated_at
    )


def check_out(check: VersionCheck) -> ExpectationCheckOut:
    version = check.version
    return ExpectationCheckOut(
        dataset_id=version.dataset_id,
        dataset_version_id=version.id,
        version_number=version.version_number,
        row_count=version.row_count or 0,
        passed=check.passed,
        results=[
            RuleResultOut(
                index=result.index,
                description=result.description,
                passed=result.passed,
                broken_rows=result.broken_rows,
                problem=result.problem,
            )
            for result in check.results
        ],
    )
