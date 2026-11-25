"""Node engine: schema inference and Polars LazyFrame construction.

Each node type has two pure functions:

* ``infer_schema`` checks the parameters against the input schema and returns
  the output schema. All type rules live here, so a graph can be rejected
  before any data is read.
* ``build`` turns the input LazyFrame(s) into the output LazyFrame. It is only
  called for nodes that passed ``infer_schema``.

Expressions are assembled from validated column names and typed literals.
There is no expression language, no ``eval`` and no plugin mechanism: the set
of node types is the closed registry at the bottom of this module.
"""

from __future__ import annotations

import contextlib
import datetime as dt
import math
import re
import time
import unicodedata
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any

import polars as pl

from app.domain.pipeline import (
    MAX_TEXT_LITERAL_LENGTH,
    DropDuplicatesNode,
    DropNullNode,
    FillNullNode,
    FilterNode,
    GraphSettings,
    GroupByNode,
    JoinNode,
    Node,
    OutputNode,
    RenameNode,
    Scalar,
    SelectNode,
    SortNode,
    SourceNode,
)
from app.services.parsing import LogicalType

INPUT_PORT = "input"
LEFT_PORT = "left"
RIGHT_PORT = "right"
MAX_OUTPUT_NAME_LENGTH = 200
MAX_COLUMN_NAME_LENGTH = 128
INT64_MIN, INT64_MAX = -(2**63), 2**63 - 1

#: Polars type of each logical type. A ``decimal`` column is Decimal(38, s)
#: with a scale that depends on its data, so it has no single entry here.
POLARS_DTYPES: dict[LogicalType, pl.DataType] = {
    "integer": pl.Int64(),
    "float": pl.Float64(),
    "boolean": pl.Boolean(),
    "string": pl.String(),
    "date": pl.Date(),
    "datetime": pl.Datetime("us"),
    "time": pl.Time(),
}
TYPE_LABELS: dict[LogicalType, str] = {
    "integer": "정수",
    "float": "실수",
    "decimal": "정밀 소수",
    "boolean": "참/거짓",
    "string": "문자열",
    "date": "날짜",
    "datetime": "날짜·시간",
    "time": "시간",
}
_NUMERIC: frozenset[LogicalType] = frozenset({"integer", "float", "decimal"})
_ORDERED: frozenset[LogicalType] = frozenset(
    {"integer", "float", "decimal", "string", "date", "datetime", "time"}
)
DECIMAL_PRECISION = 38
#: Fixed-point number text for a decimal literal (no exponent).
_DECIMAL_RE = re.compile(r"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$")

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_DATETIME_RE = re.compile(r"^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$")
_TIME_RE = re.compile(r"^\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$")
_COLUMN_NAME_RE = re.compile(r"^\w+$", re.UNICODE)


# --- schema -----------------------------------------------------------------


@dataclass(frozen=True)
class ColumnSchema:
    name: str
    type: LogicalType


@dataclass(frozen=True)
class TableSchema:
    columns: tuple[ColumnSchema, ...]

    @classmethod
    def of(cls, *columns: tuple[str, LogicalType]) -> TableSchema:
        return cls(tuple(ColumnSchema(name, kind) for name, kind in columns))

    @property
    def names(self) -> list[str]:
        return [column.name for column in self.columns]

    def type_of(self, name: str) -> LogicalType | None:
        for column in self.columns:
            if column.name == name:
                return column.type
        return None

    def matches(self, schema: Mapping[str, pl.DataType]) -> bool:
        """True when a frame schema has exactly these columns, in order, of these types."""
        if list(schema) != self.names:
            return False
        return all(dtype_matches(schema[column.name], column.type) for column in self.columns)


def dtype_matches(dtype: pl.DataType, column_type: LogicalType) -> bool:
    """Whether a Polars column type stores ``column_type``."""
    if column_type == "decimal":
        return isinstance(dtype, pl.Decimal) and dtype.precision == DECIMAL_PRECISION
    return bool(dtype == POLARS_DTYPES[column_type])


class NodeValidationError(Exception):
    """A node's parameters do not fit its input. ``message`` is user-facing Korean.

    ``incomplete`` marks a setting that has not been made yet (a column not
    chosen, a value not entered): the node is still being set up rather than
    wrong (T30).
    """

    def __init__(self, node_id: str, field: str, message: str, *, incomplete: bool = False) -> None:
        super().__init__(f"{node_id}.{field}")
        self.node_id = node_id
        self.field = field
        self.message = message
        self.incomplete = incomplete


def _not_set(node_id: str, field: str, message: str) -> NodeValidationError:
    """A setting that is still to be made (see ``NodeValidationError.incomplete``)."""
    return NodeValidationError(node_id, field, message, incomplete=True)


class NodeExecutionError(Exception):
    """A node failed while processing data (for example an integer overflow)."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


# --- shared checks ----------------------------------------------------------


def _require_column(schema: TableSchema, name: str, node_id: str, field: str) -> LogicalType:
    if not name:
        raise _not_set(node_id, field, "열을 선택해 주세요.")
    column_type = schema.type_of(name)
    if column_type is None:
        raise NodeValidationError(node_id, field, f"‘{name}’ 열이 입력 데이터에 없습니다.")
    return column_type


def _require_unique(names: list[str], node_id: str, field: str) -> None:
    seen: set[str] = set()
    for name in names:
        if name in seen:
            raise NodeValidationError(node_id, field, f"‘{name}’ 열을 두 번 지정했습니다.")
        seen.add(name)


def coerce_literal(value: Scalar, column_type: LogicalType, node_id: str, field: str) -> Any:
    """Check a JSON literal against a column type and return the Python value.

    No implicit conversion between kinds: a text ``"5"`` is not a number and
    ``true`` is not ``1``. An integer is accepted for a float column. Dates
    and times are ISO 8601 text. A decimal column takes an integer, a float or
    fixed-point text such as ``"12345678901234567.89"`` (text keeps every
    digit, which a JSON number may not) and gets a ``Decimal``.
    """

    def wrong() -> NodeValidationError:
        return NodeValidationError(
            node_id, field, f"{TYPE_LABELS[column_type]} 열에 맞는 값이 아닙니다."
        )

    if column_type == "boolean":
        if isinstance(value, bool):
            return value
        raise wrong()
    if isinstance(value, bool):
        raise wrong()
    if column_type == "integer":
        if isinstance(value, int) and INT64_MIN <= value <= INT64_MAX:
            return value
        raise wrong()
    if column_type == "float":
        if isinstance(value, int | float) and math.isfinite(value):
            return float(value)
        raise wrong()
    if column_type == "decimal":
        return _decimal_literal(value, wrong)
    if not isinstance(value, str) or len(value) > MAX_TEXT_LITERAL_LENGTH:
        raise wrong()
    if column_type == "string":
        return value
    try:
        if column_type == "date" and _DATE_RE.fullmatch(value):
            return dt.date.fromisoformat(value)
        # Hour 24 is refused explicitly: newer Python versions accept it and
        # silently roll over to the next day.
        if column_type == "datetime" and _DATETIME_RE.fullmatch(value) and value[11:13] < "24":
            return dt.datetime.fromisoformat(value.replace("T", " "))
        if column_type == "time" and _TIME_RE.fullmatch(value) and value[:2] < "24":
            return dt.time.fromisoformat(value)
    except ValueError as exc:
        raise wrong() from exc
    raise wrong()


def _decimal_literal(value: Scalar, wrong: Callable[[], NodeValidationError]) -> Decimal:
    if isinstance(value, int):
        number = Decimal(value)
    elif isinstance(value, float) and math.isfinite(value):
        # The shortest text of the float: what the user typed, not its binary expansion.
        number = Decimal(repr(value))
    elif isinstance(value, str) and _DECIMAL_RE.fullmatch(value.strip()):
        try:
            number = Decimal(value.strip())
        except InvalidOperation as exc:  # pragma: no cover - the pattern admits only numbers
            raise wrong() from exc
    else:
        raise wrong()
    _sign, digits, exponent = number.as_tuple()
    scale = max(0, -int(exponent))
    whole = max(0, len(digits) + int(exponent))
    if scale + whole > DECIMAL_PRECISION:
        raise wrong()
    return number


def validate_new_column_name(name: str, node_id: str, field: str) -> None:
    """A column created by a node must follow the same rules as imported columns."""
    if (
        len(name) > MAX_COLUMN_NAME_LENGTH
        or not _COLUMN_NAME_RE.fullmatch(name)
        or name.startswith("__")
        or name[0].isdigit()
        or unicodedata.normalize("NFC", name) != name
    ):
        raise NodeValidationError(
            node_id,
            field,
            f"‘{name}’은(는) 열 이름으로 쓸 수 없습니다. 글자, 숫자, 밑줄만 사용하고 "
            "숫자나 밑줄 두 개로 시작하지 마세요.",
        )


# --- source -----------------------------------------------------------------


def _infer_source(
    node: SourceNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    # The executor resolves the dataset version and supplies its schema.
    return inputs[INPUT_PORT]


def _build_source(
    node: SourceNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    return inputs[INPUT_PORT]


# --- select -----------------------------------------------------------------


def _infer_select(
    node: SelectNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    if not node.params.columns:
        raise _not_set(node.id, "columns", "남길 열을 하나 이상 선택해 주세요.")
    _require_unique(node.params.columns, node.id, "columns")
    return TableSchema(
        tuple(
            ColumnSchema(name, _require_column(schema, name, node.id, "columns"))
            for name in node.params.columns
        )
    )


def _build_select(
    node: SelectNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    return inputs[INPUT_PORT].select([pl.col(name) for name in node.params.columns])


# --- filter -----------------------------------------------------------------


def _filter_literals(node: FilterNode, column_type: LogicalType) -> Any:
    operator, value = node.params.operator, node.params.value
    if operator in {"is_null", "not_null"}:
        if value is not None:
            raise NodeValidationError(node.id, "value", "이 조건에는 비교 값을 지정하지 않습니다.")
        return None
    if operator == "in":
        if value is None or value == []:
            raise _not_set(node.id, "value", "비교할 값을 하나 이상 지정해 주세요.")
        if not isinstance(value, list):
            raise NodeValidationError(node.id, "value", "비교할 값을 하나 이상 지정해 주세요.")
        return [coerce_literal(item, column_type, node.id, "value") for item in value]
    if value is None:
        raise _not_set(node.id, "value", "비교할 값 하나를 지정해 주세요.")
    if isinstance(value, list):
        raise NodeValidationError(node.id, "value", "비교할 값 하나를 지정해 주세요.")
    if operator in {"gt", "gte", "lt", "lte"} and column_type not in _ORDERED:
        raise NodeValidationError(
            node.id, "operator", f"{TYPE_LABELS[column_type]} 열에는 크기 비교를 쓸 수 없습니다."
        )
    return coerce_literal(value, column_type, node.id, "value")


def _infer_filter(
    node: FilterNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    column_type = _require_column(schema, node.params.column, node.id, "column")
    _filter_literals(node, column_type)
    return schema


def _build_filter(
    node: FilterNode,
    inputs: Mapping[str, pl.LazyFrame],
    schemas: Mapping[str, TableSchema],
    settings: GraphSettings,
) -> pl.LazyFrame:
    column_type = schemas[INPUT_PORT].type_of(node.params.column)
    if column_type is None:  # pragma: no cover - guaranteed by infer_schema
        raise NodeExecutionError("column disappeared")
    # A decimal literal carries its own scale; Polars compares decimals of any scale.
    dtype = POLARS_DTYPES.get(column_type)
    column = pl.col(node.params.column)
    operator = node.params.operator
    literal = _filter_literals(node, column_type)

    if operator == "is_null":
        return inputs[INPUT_PORT].filter(column.is_null())
    if operator == "not_null":
        return inputs[INPUT_PORT].filter(column.is_not_null())

    if operator == "in":
        predicate = column.is_in(pl.Series(literal, dtype=dtype).implode())
    else:
        value = pl.lit(literal, dtype=dtype)
        predicate = {
            "eq": column == value,
            "ne": column != value,
            "gt": column > value,
            "gte": column >= value,
            "lt": column < value,
            "lte": column <= value,
        }[operator]
    # A comparison with a null value is neither true nor false; the graph
    # setting decides whether such rows are dropped or kept.
    keep_nulls = settings.on_null_comparison == "include"
    predicate = pl.when(column.is_null()).then(pl.lit(keep_nulls)).otherwise(predicate)
    return inputs[INPUT_PORT].filter(predicate)


# --- fill_null --------------------------------------------------------------


def _infer_fill_null(
    node: FillNullNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    column_type = _require_column(schema, node.params.column, node.id, "column")
    if node.params.value is None:
        raise _not_set(node.id, "value", "빈 값을 채울 값을 입력해 주세요.")
    coerce_literal(node.params.value, column_type, node.id, "value")
    return schema


def _build_fill_null(
    node: FillNullNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    column_type = schemas[INPUT_PORT].type_of(node.params.column)
    if column_type is None or node.params.value is None:  # pragma: no cover - see infer_schema
        raise NodeExecutionError("fill_null was not validated")
    literal = coerce_literal(node.params.value, column_type, node.id, "value")
    # A decimal column widens its scale when the value has more digits after
    # the point, so no digit of either is lost.
    replacement = pl.lit(literal, dtype=POLARS_DTYPES.get(column_type))
    return inputs[INPUT_PORT].with_columns(pl.col(node.params.column).fill_null(replacement))


# --- drop_duplicates --------------------------------------------------------


def _infer_drop_duplicates(
    node: DropDuplicatesNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    if node.params.subset is not None:
        if not node.params.subset:
            raise _not_set(
                node.id, "subset", "중복을 판단할 열을 선택하거나 모든 열 기준으로 바꿔 주세요."
            )
        _require_unique(node.params.subset, node.id, "subset")
        for name in node.params.subset:
            _require_column(schema, name, node.id, "subset")
    return schema


def _build_drop_duplicates(
    node: DropDuplicatesNode,
    inputs: Mapping[str, pl.LazyFrame],
    schemas: Mapping[str, TableSchema],
) -> pl.LazyFrame:
    # The first occurrence is kept and the original row order is preserved.
    return inputs[INPUT_PORT].unique(subset=node.params.subset, keep="first", maintain_order=True)


# --- group_by ---------------------------------------------------------------


def _aggregate_type(function: str, column_type: LogicalType | None) -> LogicalType:
    if function == "count":
        return "integer"
    if function == "mean":
        return "float"
    if column_type is None:  # pragma: no cover - the model requires a column
        raise ValueError("column required")
    return column_type


def _infer_group_by(
    node: GroupByNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    if not node.params.keys:
        raise _not_set(node.id, "keys", "묶을 기준 열을 하나 이상 선택해 주세요.")
    if not node.params.aggregations:
        raise _not_set(node.id, "aggregations", "집계를 하나 이상 추가해 주세요.")
    _require_unique(node.params.keys, node.id, "keys")
    columns = [
        ColumnSchema(name, _require_column(schema, name, node.id, "keys"))
        for name in node.params.keys
    ]
    taken = {name.casefold() for name in node.params.keys}

    for index, aggregation in enumerate(node.params.aggregations):
        field = f"aggregations.{index}"
        column_type: LogicalType | None = None
        function = aggregation.function
        if aggregation.column is not None:
            column_type = _require_column(schema, aggregation.column, node.id, f"{field}.column")
        elif function != "count":
            raise _not_set(node.id, f"{field}.column", "집계할 열을 선택해 주세요.")
        if function in {"sum", "mean"} and column_type not in _NUMERIC:
            raise NodeValidationError(
                node.id, f"{field}.function", "합계와 평균은 숫자 열에만 쓸 수 있습니다."
            )
        if function in {"min", "max"} and column_type not in _ORDERED:
            raise NodeValidationError(
                node.id, f"{field}.function", "최솟값과 최댓값은 참/거짓 열에 쓸 수 없습니다."
            )
        name = aggregation.output_name
        validate_new_column_name(name, node.id, f"{field}.alias")
        if name.casefold() in taken:
            raise NodeValidationError(
                node.id, f"{field}.alias", f"결과 열 이름 ‘{name}’이(가) 겹칩니다."
            )
        taken.add(name.casefold())
        columns.append(ColumnSchema(name, _aggregate_type(function, column_type)))
    return TableSchema(tuple(columns))


def _build_group_by(
    node: GroupByNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    schema = schemas[INPUT_PORT]
    expressions: list[pl.Expr] = []
    for aggregation in node.params.aggregations:
        name = aggregation.output_name
        function = aggregation.function
        if aggregation.column is None:
            expressions.append(pl.len().cast(pl.Int64).alias(name))
            continue
        column = pl.col(aggregation.column)
        has_values = column.count() > 0
        if function == "count":
            # Counts non-null values of the column.
            expression = column.count().cast(pl.Int64)
        elif function == "sum":
            if schema.type_of(aggregation.column) == "integer":
                # Summed in 128 bits; the strict cast back raises on overflow
                # instead of wrapping around silently.
                total = column.cast(pl.Int128).sum().cast(pl.Int64, strict=True)
            else:
                # A decimal sum is exact and raises when it leaves 38 digits.
                total = column.sum()
            # A group with no values has no sum (null), as in SQL - not zero.
            expression = pl.when(has_values).then(total)
        elif function == "mean":
            expression = column.mean().cast(pl.Float64)
        elif function == "min":
            expression = column.min()
        else:
            expression = column.max()
        expressions.append(expression.alias(name))
    # Groups appear in order of first occurrence, which makes results repeatable.
    return inputs[INPUT_PORT].group_by(node.params.keys, maintain_order=True).agg(expressions)


# --- rename -----------------------------------------------------------------


def _infer_rename(
    node: RenameNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    if not node.params.renames:
        raise _not_set(node.id, "renames", "이름을 바꿀 열을 하나 이상 추가해 주세요.")
    mapping: dict[str, str] = {}
    for index, item in enumerate(node.params.renames):
        field = f"renames.{index}"
        _require_column(schema, item.column, node.id, f"{field}.column")
        if item.column in mapping:
            raise NodeValidationError(
                node.id, f"{field}.column", f"‘{item.column}’ 열을 두 번 지정했습니다."
            )
        if not item.new_name:
            raise _not_set(node.id, f"{field}.new_name", "새 이름을 입력해 주세요.")
        validate_new_column_name(item.new_name, node.id, f"{field}.new_name")
        if item.new_name == item.column:
            raise NodeValidationError(
                node.id, f"{field}.new_name", "새 이름이 지금 이름과 같습니다."
            )
        mapping[item.column] = item.new_name

    # All renames apply at once, so two columns may swap names. What must not
    # happen is two columns ending up with the same name (in any letter case).
    columns = [ColumnSchema(mapping.get(c.name, c.name), c.type) for c in schema.columns]
    taken: set[str] = set()
    for column in columns:
        key = column.name.casefold()
        if key in taken:
            index = next(
                (
                    position
                    for position, item in enumerate(node.params.renames)
                    if item.new_name.casefold() == key
                ),
                0,
            )
            raise NodeValidationError(
                node.id,
                f"renames.{index}.new_name",
                f"바꾼 뒤 열 이름 ‘{column.name}’이(가) 겹칩니다.",
            )
        taken.add(key)
    return TableSchema(tuple(columns))


def _build_rename(
    node: RenameNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    mapping = {item.column: item.new_name for item in node.params.renames}
    return inputs[INPUT_PORT].rename(mapping, strict=True)


# --- sort -------------------------------------------------------------------


def _infer_sort(
    node: SortNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    if not node.params.keys:
        raise _not_set(node.id, "keys", "정렬 기준 열을 하나 이상 추가해 주세요.")
    seen: set[str] = set()
    for index, key in enumerate(node.params.keys):
        field = f"keys.{index}.column"
        _require_column(schema, key.column, node.id, field)
        if key.column in seen:
            raise NodeValidationError(node.id, field, f"‘{key.column}’ 열을 두 번 지정했습니다.")
        seen.add(key.column)
    return schema


def _build_sort(
    node: SortNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    # Stable: rows equal on every key keep their input order, so the result is
    # repeatable. Empty values go where ``nulls`` says for every key; a float
    # NaN is a value and sorts above every number.
    return inputs[INPUT_PORT].sort(
        [key.column for key in node.params.keys],
        descending=[key.descending for key in node.params.keys],
        nulls_last=node.params.nulls == "last",
        maintain_order=True,
    )


# --- drop_null --------------------------------------------------------------


def _infer_drop_null(
    node: DropNullNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    if node.params.subset is not None:
        if not node.params.subset:
            raise _not_set(
                node.id, "subset", "빈 값을 확인할 열을 선택하거나 모든 열 기준으로 바꿔 주세요."
            )
        _require_unique(node.params.subset, node.id, "subset")
        for name in node.params.subset:
            _require_column(schema, name, node.id, "subset")
    return schema


def _build_drop_null(
    node: DropNullNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    # Removes a row when any checked column is empty; the other rows keep
    # their order. A float NaN is a value, not an empty cell.
    return inputs[INPUT_PORT].drop_nulls(subset=node.params.subset)


# --- join -------------------------------------------------------------------


def _join_right_names(node: JoinNode, left: TableSchema, right: TableSchema) -> dict[str, str]:
    """Output name of every right column that is kept (the right keys are not).

    A right column whose name the left input already uses gets the suffix.
    """
    right_keys = {key.right for key in node.params.keys}
    used = {name.casefold() for name in left.names}
    names: dict[str, str] = {}
    for column in right.columns:
        if column.name in right_keys:
            continue
        name = column.name
        if name.casefold() in used:
            name = f"{name}{node.params.right_suffix}"
            if not node.params.right_suffix:
                raise NodeValidationError(
                    node.id,
                    "right_suffix",
                    f"양쪽에 ‘{column.name}’ 열이 있습니다. 구분할 접미사를 입력해 주세요.",
                )
            validate_new_column_name(name, node.id, "right_suffix")
        if name.casefold() in used:
            raise NodeValidationError(
                node.id,
                "right_suffix",
                f"결합한 뒤 열 이름 ‘{name}’이(가) 겹칩니다. 접미사를 바꾸거나 "
                "결합 전에 열 이름을 바꿔 주세요.",
            )
        used.add(name.casefold())
        names[column.name] = name
    return names


def _infer_join(
    node: JoinNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    left, right = inputs[LEFT_PORT], inputs[RIGHT_PORT]
    if not node.params.keys:
        raise _not_set(node.id, "keys", "결합할 키 열을 하나 이상 추가해 주세요.")
    left_seen: set[str] = set()
    right_seen: set[str] = set()
    for index, key in enumerate(node.params.keys):
        left_field, right_field = f"keys.{index}.left", f"keys.{index}.right"
        left_type = _require_column(left, key.left, node.id, left_field)
        right_type = _require_column(right, key.right, node.id, right_field)
        if key.left in left_seen:
            raise NodeValidationError(node.id, left_field, f"‘{key.left}’ 열을 두 번 지정했습니다.")
        if key.right in right_seen:
            raise NodeValidationError(
                node.id, right_field, f"‘{key.right}’ 열을 두 번 지정했습니다."
            )
        left_seen.add(key.left)
        right_seen.add(key.right)
        # Keys are never converted: 1 and "1", or 1 and 1.0, are different kinds.
        if left_type != right_type:
            raise NodeValidationError(
                node.id,
                right_field,
                f"키의 자료형이 다릅니다. 왼쪽 ‘{key.left}’은(는) {TYPE_LABELS[left_type]}, "
                f"오른쪽 ‘{key.right}’은(는) {TYPE_LABELS[right_type]}입니다.",
            )
    right_names = _join_right_names(node, left, right)
    kept = [
        ColumnSchema(right_names[c.name], c.type) for c in right.columns if c.name in right_names
    ]
    return TableSchema((*left.columns, *kept))


def _key_casts(
    node: JoinNode, left: Mapping[str, pl.DataType], right: Mapping[str, pl.DataType]
) -> list[pl.DataType | None]:
    """Per key pair, the common type both sides are cast to before joining, or None.

    Only decimal keys of different scales need one: Polars joins equal types
    only, and widening the scale keeps every digit (1.5 matches 1.50).
    """
    casts: list[pl.DataType | None] = []
    for key in node.params.keys:
        left_type, right_type = left[key.left], right[key.right]
        if (
            isinstance(left_type, pl.Decimal)
            and isinstance(right_type, pl.Decimal)
            and left_type.scale != right_type.scale
        ):
            scale = max(left_type.scale or 0, right_type.scale or 0)
            casts.append(pl.Decimal(DECIMAL_PRECISION, scale))
        else:
            casts.append(None)
    return casts


def _build_join(
    node: JoinNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    """Join with a fixed, documented result shape for every join type.

    Columns: all left columns, then the right columns that are not keys. For
    ``right`` and ``full`` the key columns also take the right side's values
    where the left side has no row. An empty key never matches (as in SQL).
    Rows: left input order (``right``: right input order); a ``full`` join
    appends the unmatched right rows last. Polars names and orders the columns
    differently per join type, so the result is assembled explicitly here.
    """
    left_schema, right_schema = schemas[LEFT_PORT], schemas[RIGHT_PORT]
    right_names = _join_right_names(node, left_schema, right_schema)
    left_keys = [key.left for key in node.params.keys]
    taken = set(left_schema.names) | set(right_names.values())
    # The right keys travel under names no column uses and are dropped again.
    temporary: list[str] = []
    for index in range(len(left_keys)):
        name = f"__join_key_{index}"
        while name in taken:
            name += "_"
        taken.add(name)
        temporary.append(name)

    left = inputs[LEFT_PORT]
    casts = _key_casts(node, left.collect_schema(), inputs[RIGHT_PORT].collect_schema())
    if any(cast is not None for cast in casts):
        left = left.with_columns(
            [
                pl.col(key.left).cast(cast)
                for key, cast in zip(node.params.keys, casts, strict=True)
                if cast is not None
            ]
        )
    right = inputs[RIGHT_PORT].select(
        [
            (pl.col(key.right) if cast is None else pl.col(key.right).cast(cast)).alias(alias)
            for key, alias, cast in zip(node.params.keys, temporary, casts, strict=True)
        ]
        + [pl.col(name).alias(alias) for name, alias in right_names.items()]
    )
    how = node.params.how
    if how == "right":
        joined = right.join(
            left,
            left_on=temporary,
            right_on=left_keys,
            how="left",
            coalesce=False,
            nulls_equal=False,
            maintain_order="left_right",
        )
    else:
        joined = left.join(
            right,
            left_on=left_keys,
            right_on=temporary,
            how=how,
            coalesce=False,
            nulls_equal=False,
            maintain_order="left_right",
        )
    if how in {"right", "full"}:
        joined = joined.with_columns(
            [
                pl.coalesce(pl.col(name), pl.col(alias)).alias(name)
                for name, alias in zip(left_keys, temporary, strict=True)
            ]
        )
    return joined.select([*left_schema.names, *right_names.values()])


def join_row_count(
    node: JoinNode,
    left: pl.DataFrame,
    right: pl.DataFrame,
    checkpoint: Callable[[], None] | None = None,
) -> int:
    """Exactly how many rows the join produces, without building them.

    Counts rows per key on each side and multiplies the matching counts, so a
    join that repeated keys would blow up is found before any memory is spent.
    The count is stopped like ``collect`` when ``checkpoint`` raises.
    """
    names = [f"k{index}" for index in range(len(node.params.keys))]
    casts = _key_casts(node, left.schema, right.schema)

    def counts(frame: pl.DataFrame, columns: list[str], label: str) -> pl.LazyFrame:
        keys = [
            (pl.col(column) if cast is None else pl.col(column).cast(cast)).alias(name)
            for column, name, cast in zip(columns, names, casts, strict=True)
        ]
        return frame.lazy().select(keys).group_by(names).agg(pl.len().cast(pl.Int64).alias(label))

    pairs = counts(left, [key.left for key in node.params.keys], "n_left").join(
        counts(right, [key.right for key in node.params.keys], "n_right"),
        on=names,
        how="full",
        coalesce=True,
        nulls_equal=False,
    )
    n_left, n_right = pl.col("n_left"), pl.col("n_right")
    how = node.params.how
    totals = collect_stoppable(
        pairs.select(
            (n_left * n_right).sum().alias("matched"),
            n_left.filter(n_right.is_null()).sum().alias("left_only"),
            n_right.filter(n_left.is_null()).sum().alias("right_only"),
        ),
        checkpoint,
    )
    matched, left_only, right_only = (int(value or 0) for value in totals.row(0))
    return (
        matched
        + (left_only if how in {"left", "full"} else 0)
        + (right_only if how in {"right", "full"} else 0)
    )


# --- output -----------------------------------------------------------------


def _infer_output(
    node: OutputNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    name = unicodedata.normalize("NFC", node.params.dataset_name).strip()
    if not name:
        raise _not_set(node.id, "dataset_name", "결과 데이터셋 이름을 입력해 주세요.")
    if len(name) > MAX_OUTPUT_NAME_LENGTH or any(
        unicodedata.category(ch) in {"Cc", "Cf", "Cs", "Co", "Cn"} for ch in name
    ):
        raise NodeValidationError(
            node.id, "dataset_name", "결과 데이터셋 이름이 올바르지 않습니다."
        )
    schema = inputs[INPUT_PORT]
    if not schema.columns:
        raise NodeValidationError(node.id, "input", "저장할 열이 없습니다.")
    return schema


def _build_output(
    node: OutputNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    return inputs[INPUT_PORT]


# --- registry ---------------------------------------------------------------

#: Input ports of each node type. A source has none: its data comes from a
#: dataset version resolved by the executor.
NODE_INPUT_PORTS: dict[str, tuple[str, ...]] = {
    "source": (),
    "select": (INPUT_PORT,),
    "filter": (INPUT_PORT,),
    "fill_null": (INPUT_PORT,),
    "drop_duplicates": (INPUT_PORT,),
    "group_by": (INPUT_PORT,),
    "rename": (INPUT_PORT,),
    "sort": (INPUT_PORT,),
    "join": (LEFT_PORT, RIGHT_PORT),
    "drop_null": (INPUT_PORT,),
    "output": (INPUT_PORT,),
}


def infer_schema(
    node: Node, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    """Validate ``node`` against its input schema(s) and return its output schema.

    For a source node, ``inputs["input"]`` is the schema of its dataset version.
    """
    if isinstance(node, SourceNode):
        return _infer_source(node, inputs, settings)
    if isinstance(node, SelectNode):
        return _infer_select(node, inputs, settings)
    if isinstance(node, FilterNode):
        return _infer_filter(node, inputs, settings)
    if isinstance(node, FillNullNode):
        return _infer_fill_null(node, inputs, settings)
    if isinstance(node, DropDuplicatesNode):
        return _infer_drop_duplicates(node, inputs, settings)
    if isinstance(node, GroupByNode):
        return _infer_group_by(node, inputs, settings)
    if isinstance(node, RenameNode):
        return _infer_rename(node, inputs, settings)
    if isinstance(node, SortNode):
        return _infer_sort(node, inputs, settings)
    if isinstance(node, JoinNode):
        return _infer_join(node, inputs, settings)
    if isinstance(node, DropNullNode):
        return _infer_drop_null(node, inputs, settings)
    return _infer_output(node, inputs, settings)


def build(
    node: Node,
    inputs: Mapping[str, pl.LazyFrame],
    schemas: Mapping[str, TableSchema],
    settings: GraphSettings,
) -> pl.LazyFrame:
    """Build the node's output LazyFrame. Call only after ``infer_schema`` succeeded.

    For a source node, ``inputs["input"]`` is the LazyFrame of its dataset version.
    """
    if isinstance(node, SourceNode):
        return _build_source(node, inputs, schemas)
    if isinstance(node, SelectNode):
        return _build_select(node, inputs, schemas)
    if isinstance(node, FilterNode):
        return _build_filter(node, inputs, schemas, settings)
    if isinstance(node, FillNullNode):
        return _build_fill_null(node, inputs, schemas)
    if isinstance(node, DropDuplicatesNode):
        return _build_drop_duplicates(node, inputs, schemas)
    if isinstance(node, GroupByNode):
        return _build_group_by(node, inputs, schemas)
    if isinstance(node, RenameNode):
        return _build_rename(node, inputs, schemas)
    if isinstance(node, SortNode):
        return _build_sort(node, inputs, schemas)
    if isinstance(node, JoinNode):
        return _build_join(node, inputs, schemas)
    if isinstance(node, DropNullNode):
        return _build_drop_null(node, inputs, schemas)
    return _build_output(node, inputs, schemas)


_POLL_SECONDS = 0.02


def collect_stoppable(
    frame: pl.LazyFrame, checkpoint: Callable[[], None] | None = None
) -> pl.DataFrame:
    """``frame.collect()``, stopped as soon as ``checkpoint`` raises.

    With a ``checkpoint`` the query runs in the background and ``checkpoint``
    is called while it does. If it raises (cancelled, out of time), the query
    is cancelled and the exception passes through.
    """
    if checkpoint is None:
        return frame.collect()
    query = frame.collect(background=True)
    while (finished := query.fetch()) is None:
        try:
            checkpoint()
        except BaseException:
            query.cancel()
            # Wait for the worker to hand over its (interrupted) result
            # before letting go of the query; dropping it earlier makes
            # the Polars worker thread panic with nowhere to send it.
            with contextlib.suppress(pl.exceptions.PolarsError):
                query.fetch_blocking()
            raise
        time.sleep(_POLL_SECONDS)
    return finished


def collect(
    frame: pl.LazyFrame, expected: TableSchema, checkpoint: Callable[[], None] | None = None
) -> pl.DataFrame:
    """Materialize a LazyFrame and verify it has exactly the inferred schema.

    With a ``checkpoint`` the query runs in the background and ``checkpoint``
    is called while it does. If it raises (cancelled, out of time), the query
    is stopped and the exception passes through.
    """
    try:
        result = collect_stoppable(frame, checkpoint)
    except pl.exceptions.PolarsError as exc:
        raise NodeExecutionError(
            "데이터를 처리하는 중 오류가 발생했습니다. 합계가 표현 범위를 넘었을 수 있습니다."
        ) from exc
    if not expected.matches(result.schema):
        raise NodeExecutionError("처리 결과의 스키마가 예상과 다릅니다.")
    return result
