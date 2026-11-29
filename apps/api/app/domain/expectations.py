"""Expectations (T42): rules a table should meet, checked with Polars.

The same rules are saved per dataset (checked against any of its versions)
and carried by the pipeline's check node (checked on the node's input during
a run). A rule is one of a closed list; nothing is an expression. Every rule
counts the rows that break it, so a result says how many, never which values.
Empty values only break ``not_null``; the other rules leave them to it.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

import polars as pl

from app.domain.nodes import (
    TYPE_LABELS,
    NodeValidationError,
    TableSchema,
    coerce_literal,
    collect_stoppable,
)
from app.domain.pipeline import (
    ExpectationRule,
    NotNullRule,
    RangeRule,
    UniqueRule,
)
from app.services.parsing import LogicalType

#: Types a range can be checked on (ordered, not text).
RANGE_TYPES: frozenset[LogicalType] = frozenset(
    {"integer", "float", "decimal", "date", "datetime", "time"}
)
#: Types a list of allowed values can be checked on (exact values).
ALLOWED_VALUE_TYPES: frozenset[LogicalType] = frozenset(
    {"integer", "decimal", "boolean", "string", "date"}
)


def describe_rule(rule: ExpectationRule) -> str:
    """The rule in one short Korean phrase, e.g. "‘amount’ 0 이상 1000 이하"."""
    if isinstance(rule, NotNullRule):
        return f"‘{rule.column}’ 빈 값 없음"
    if isinstance(rule, UniqueRule):
        return f"{', '.join(f'‘{c}’' for c in rule.columns)} 중복 없음"
    if isinstance(rule, RangeRule):
        bounds = []
        if rule.min is not None:
            bounds.append(f"{rule.min} 이상")
        if rule.max is not None:
            bounds.append(f"{rule.max} 이하")
        return f"‘{rule.column}’ {' '.join(bounds)}"
    shown = ", ".join(str(value) for value in rule.values[:5])
    more = f" 외 {len(rule.values) - 5}개" if len(rule.values) > 5 else ""
    return f"‘{rule.column}’ 값은 {shown}{more} 중 하나"


def _column(schema: TableSchema, name: str, node_id: str, field: str) -> LogicalType:
    if not name:
        raise NodeValidationError(node_id, field, "열을 선택해 주세요.", incomplete=True)
    column_type = schema.type_of(name)
    if column_type is None:
        raise NodeValidationError(node_id, field, f"‘{name}’ 열이 데이터에 없습니다.")
    return column_type


def check_rule(rule: ExpectationRule, schema: TableSchema, node_id: str, prefix: str) -> None:
    """Raise ``NodeValidationError`` when ``rule`` does not fit a table of ``schema``.

    ``prefix`` is the field path of the rule (e.g. ``rules.0``). A setting
    not made yet (no column, no value) is marked incomplete.
    """
    if isinstance(rule, NotNullRule):
        _column(schema, rule.column, node_id, f"{prefix}.column")
        return
    if isinstance(rule, UniqueRule):
        if not rule.columns:
            raise NodeValidationError(
                node_id, f"{prefix}.columns", "기준 열을 하나 이상 선택해 주세요.", incomplete=True
            )
        if len(set(rule.columns)) != len(rule.columns):
            raise NodeValidationError(node_id, f"{prefix}.columns", "같은 열을 두 번 골랐습니다.")
        for name in rule.columns:
            _column(schema, name, node_id, f"{prefix}.columns")
        return
    if isinstance(rule, RangeRule):
        column_type = _column(schema, rule.column, node_id, f"{prefix}.column")
        if column_type not in RANGE_TYPES:
            raise NodeValidationError(
                node_id,
                f"{prefix}.column",
                f"{TYPE_LABELS[column_type]} 열에는 범위를 정할 수 없습니다. 숫자·날짜·시간 열을 "
                "고르세요.",
            )
        if rule.min is None and rule.max is None:
            raise NodeValidationError(
                node_id, f"{prefix}.min", "최솟값이나 최댓값을 입력해 주세요.", incomplete=True
            )
        low = (
            coerce_literal(rule.min, column_type, node_id, f"{prefix}.min")
            if (rule.min is not None)
            else None
        )
        high = (
            coerce_literal(rule.max, column_type, node_id, f"{prefix}.max")
            if (rule.max is not None)
            else None
        )
        if low is not None and high is not None and low > high:
            raise NodeValidationError(
                node_id, f"{prefix}.max", "최댓값은 최솟값보다 크거나 같아야 합니다."
            )
        return
    column_type = _column(schema, rule.column, node_id, f"{prefix}.column")
    if column_type not in ALLOWED_VALUE_TYPES:
        raise NodeValidationError(
            node_id,
            f"{prefix}.column",
            f"{TYPE_LABELS[column_type]} 열에는 허용 값 목록을 쓸 수 없습니다.",
        )
    if not rule.values:
        raise NodeValidationError(
            node_id, f"{prefix}.values", "허용할 값을 하나 이상 입력해 주세요.", incomplete=True
        )
    for value in rule.values:
        coerce_literal(value, column_type, node_id, f"{prefix}.values")


def check_rules(rules: Sequence[ExpectationRule], schema: TableSchema, node_id: str) -> None:
    """Check every rule; the first problem is raised."""
    for index, rule in enumerate(rules):
        check_rule(rule, schema, node_id, f"rules.{index}")


def _broken(rule: ExpectationRule, schema: TableSchema, dtypes: pl.Schema) -> pl.Expr:
    """How many rows break ``rule`` (rule already checked against ``schema``)."""
    if isinstance(rule, NotNullRule):
        return pl.col(rule.column).is_null().sum()
    if isinstance(rule, UniqueRule):
        return pl.len() - pl.struct(rule.columns).n_unique()
    column_type = schema.type_of(rule.column)
    assert column_type is not None  # noqa: S101 - checked by check_rule
    column = pl.col(rule.column)
    dtype = dtypes[rule.column]
    if isinstance(rule, RangeRule):
        outside = pl.lit(False)
        if rule.min is not None:
            low = coerce_literal(rule.min, column_type, "", "min")
            outside = outside | (column < pl.lit(low, dtype=dtype))
        if rule.max is not None:
            high = coerce_literal(rule.max, column_type, "", "max")
            outside = outside | (column > pl.lit(high, dtype=dtype))
        return (column.is_not_null() & outside).sum()
    allowed = pl.Series(
        [coerce_literal(value, column_type, "", "values") for value in rule.values], dtype=dtype
    )
    return (column.is_not_null() & ~column.is_in(allowed.implode())).sum()


@dataclass(frozen=True)
class RuleResult:
    """One rule checked against one table."""

    index: int
    description: str
    #: Rows that break the rule; null when the rule could not be checked.
    broken_rows: int | None
    #: Why the rule could not be checked (e.g. its column is gone); null otherwise.
    problem: str | None

    @property
    def passed(self) -> bool:
        return self.problem is None and self.broken_rows == 0


def evaluate(
    frame: pl.LazyFrame,
    schema: TableSchema,
    rules: Sequence[ExpectationRule],
    checkpoint: Callable[[], None] | None = None,
) -> list[RuleResult]:
    """Check ``rules`` on ``frame`` in one pass.

    A rule that does not fit the table (a column missing or of another type,
    as after a schema change) is reported with its problem instead of failing
    the whole check.
    """
    dtypes = frame.collect_schema()
    expressions: dict[str, pl.Expr] = {}
    problems: dict[int, str] = {}
    for index, rule in enumerate(rules):
        try:
            check_rule(rule, schema, "", f"rules.{index}")
        except NodeValidationError as error:
            problems[index] = error.message
            continue
        expressions[f"rule_{index}"] = _broken(rule, schema, dtypes).cast(pl.Int64)
    counts: dict[str, Any] = {}
    if expressions:
        counts = collect_stoppable(frame.select(**expressions), checkpoint).row(0, named=True)
    return [
        RuleResult(
            index=index,
            description=describe_rule(rule),
            broken_rows=None if index in problems else int(counts[f"rule_{index}"]),
            problem=problems.get(index),
        )
        for index, rule in enumerate(rules)
    ]


def failure_text(results: Sequence[RuleResult]) -> str:
    """The failed rules in one line, e.g. "‘amount’ 0 이상: 3행, ‘id’ 중복 없음: 1행"."""
    parts = []
    for result in results:
        if result.passed:
            continue
        if result.problem is not None:
            parts.append(f"{result.description}: {result.problem}")
        else:
            parts.append(f"{result.description}: {result.broken_rows:,}행")
    return ", ".join(parts)
