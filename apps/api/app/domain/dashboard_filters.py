"""Shared dashboard filters (T43, ADR-029).

A dashboard keeps a few filters, each on a column name. When it is viewed,
the chosen values narrow every chart whose dataset has a column of that name
and of a fitting type; other charts are drawn unfiltered and say why. A
filter is one of a closed list of kinds and becomes a condition the analytics
store turns into SQL itself (checked column, parameters for values).
"""

from __future__ import annotations

import datetime as dt
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Annotated, Any, Literal, cast

from pydantic import Field

from app.domain.nodes import TYPE_LABELS, NodeValidationError, coerce_literal
from app.domain.pipeline import Scalar
from app.schemas.common import ApiModel
from app.services.parsing import LogicalType

#: Filters one dashboard keeps.
MAX_FILTERS = 6
#: Values one ``values`` selection may hold, and distinct values offered for it.
MAX_FILTER_VALUES = 200

FilterKind = Literal["date_range", "number_range", "values"]

#: Column types each kind can narrow.
FILTER_TYPES: dict[FilterKind, frozenset[LogicalType]] = {
    "date_range": frozenset({"date", "datetime"}),
    "number_range": frozenset({"integer", "float", "decimal"}),
    "values": frozenset({"string", "integer", "boolean", "date"}),
}

KIND_LABELS: dict[FilterKind, str] = {
    "date_range": "기간",
    "number_range": "숫자 범위",
    "values": "값 선택",
}


class DashboardFilter(ApiModel):
    """A filter the dashboard offers: which column, and how it is chosen."""

    id: Annotated[str, Field(pattern=r"^[a-z0-9_-]{1,32}$")]
    column: Annotated[str, Field(min_length=1, max_length=128)]
    kind: FilterKind
    #: Shown instead of the column name when set.
    label: Annotated[str, Field(max_length=100)] = ""


FilterList = Annotated[list[DashboardFilter], Field(max_length=MAX_FILTERS)]


class FilterSelection(ApiModel):
    """What a viewer chose for one filter. Nothing chosen leaves the charts as they are."""

    filter_id: Annotated[str, Field(max_length=32)]
    #: Inclusive bounds of a range (either may be left out).
    min: Scalar | None = None
    max: Scalar | None = None
    #: The values a ``values`` filter keeps.
    values: Annotated[list[Scalar], Field(max_length=MAX_FILTER_VALUES)] = Field(
        default_factory=list
    )

    @property
    def is_empty(self) -> bool:
        return self.min is None and self.max is None and not self.values


@dataclass(frozen=True)
class ColumnCondition:
    """Rows to keep: ``low <= column <= high`` and/or ``column IN values``.

    ``as_date`` compares the date part of a date-time column. Values are
    Python values of the column's type; the store passes them as parameters.
    """

    column: str
    low: Any = None
    high: Any = None
    values: tuple[Any, ...] = ()
    as_date: bool = False


FilterState = Literal["applied", "not_set", "no_column", "wrong_type", "invalid"]


@dataclass(frozen=True)
class FilterStatus:
    """How one filter met one chart."""

    filter_id: str
    state: FilterState
    #: Why the filter was not applied; null when it was or nothing was chosen.
    message: str | None = None


def check_filters(filters: Sequence[DashboardFilter]) -> list[tuple[str, str]]:
    """``(field, message)`` for every filter id used twice."""
    problems: list[tuple[str, str]] = []
    seen: set[str] = set()
    for index, item in enumerate(filters):
        if item.id in seen:
            problems.append((f"filters.{index}.id", "같은 필터 ID를 두 번 쓸 수 없습니다."))
        seen.add(item.id)
    return problems


def _number(value: Scalar, field: str) -> Decimal:
    return coerce_literal(value, "decimal", "", field)  # type: ignore[no-any-return]


def _date(value: Scalar, field: str) -> dt.date:
    return coerce_literal(value, "date", "", field)  # type: ignore[no-any-return]


def condition_for(
    item: DashboardFilter, selection: FilterSelection, column_type: LogicalType
) -> ColumnCondition:
    """The condition ``selection`` puts on a column of ``column_type``.

    Raises ``NodeValidationError`` when a chosen value does not fit the kind.
    """
    if item.kind == "date_range":
        low = _date(selection.min, "min") if selection.min is not None else None
        high = _date(selection.max, "max") if selection.max is not None else None
        if low is not None and high is not None and low > high:
            raise NodeValidationError("", "max", "끝 날짜는 시작 날짜보다 같거나 늦어야 합니다.")
        return ColumnCondition(item.column, low, high, as_date=column_type == "datetime")
    if item.kind == "number_range":
        low_number = _number(selection.min, "min") if selection.min is not None else None
        high_number = _number(selection.max, "max") if selection.max is not None else None
        if low_number is not None and high_number is not None and low_number > high_number:
            raise NodeValidationError("", "max", "최댓값은 최솟값보다 크거나 같아야 합니다.")
        return ColumnCondition(item.column, low_number, high_number)
    return ColumnCondition(
        item.column,
        values=tuple(
            coerce_literal(value, column_type, "", "values") for value in selection.values
        ),
    )


def conditions_for_chart(
    filters: Sequence[DashboardFilter],
    selections: Sequence[FilterSelection],
    columns: Mapping[str, str],
) -> tuple[list[ColumnCondition], list[FilterStatus]]:
    """The conditions the chosen filters put on a chart whose data has ``columns``.

    Every filter of the dashboard gets a status, in the dashboard's order. A
    selection for a filter the dashboard does not have is ignored.
    """
    chosen = {selection.filter_id: selection for selection in selections}
    conditions: list[ColumnCondition] = []
    statuses: list[FilterStatus] = []
    for item in filters:
        selection = chosen.get(item.id)
        if selection is None or selection.is_empty:
            statuses.append(FilterStatus(item.id, "not_set"))
            continue
        column_type = cast("LogicalType | None", columns.get(item.column))
        if column_type is None:
            statuses.append(
                FilterStatus(
                    item.id, "no_column", f"이 차트의 데이터에는 ‘{item.column}’ 열이 없습니다."
                )
            )
            continue
        if column_type not in FILTER_TYPES[item.kind]:
            statuses.append(
                FilterStatus(
                    item.id,
                    "wrong_type",
                    f"이 차트의 ‘{item.column}’ 열은 {TYPE_LABELS[column_type]} 열이라 "
                    f"{KIND_LABELS[item.kind]} 필터를 쓸 수 없습니다.",
                )
            )
            continue
        try:
            condition = condition_for(item, selection, column_type)
        except NodeValidationError as error:
            statuses.append(FilterStatus(item.id, "invalid", error.message))
            continue
        conditions.append(condition)
        statuses.append(FilterStatus(item.id, "applied"))
    return conditions, statuses
