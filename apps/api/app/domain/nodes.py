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
    CastNode,
    CheckNode,
    CleanTextNode,
    CleanTextParams,
    ComputeNode,
    DropDuplicatesNode,
    DropNullNode,
    FillNullNode,
    FilterNode,
    GraphSettings,
    GroupByNode,
    JoinNode,
    Node,
    OutputNode,
    ParseDateNode,
    PivotNode,
    RenameNode,
    Scalar,
    SelectNode,
    SortNode,
    SourceNode,
    UnionNode,
    WindowCalculation,
    WindowNode,
)
from app.domain.text_types import (
    BOOLEAN_PATTERN,
    DATE_PATTERN,
    DATETIME_PATTERN,
    FLOAT_PATTERN,
    INTEGER_PATTERN,
)
from app.services.parsing import LogicalType

INPUT_PORT = "input"
LEFT_PORT = "left"
RIGHT_PORT = "right"
FIRST_PORT = "first"
SECOND_PORT = "second"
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


# --- cast (T32) -------------------------------------------------------------

#: The conversions a cast node makes, by the type of the column. Text is read
#: with the importer's patterns (``app.domain.text_types``) after trimming.
CAST_TARGETS: dict[LogicalType, frozenset[LogicalType]] = {
    "string": frozenset({"integer", "float", "decimal", "boolean", "date", "datetime"}),
    "integer": frozenset({"float", "decimal", "string"}),
    "float": frozenset({"integer", "decimal", "string"}),
    "decimal": frozenset({"integer", "float", "string"}),
    "boolean": frozenset({"string"}),
    "date": frozenset({"datetime", "string"}),
    "datetime": frozenset({"date", "string"}),
    "time": frozenset({"string"}),
}
_DATETIME_WITHOUT_SECONDS = r"^([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2})$"
#: Longest example value quoted in a conversion error.
_MAX_EXAMPLE_LENGTH = 40


def cast_expression(column: str, source: LogicalType, target: LogicalType, scale: int) -> pl.Expr:
    """``column`` converted from ``source`` to ``target``.

    A value that does not convert becomes null. Nothing is truncated: a float
    or decimal with a fraction does not become an integer, and text is read
    only when it matches the importer's pattern for the type. The one rounding
    is into the scale of a decimal result (half to even); a float goes there
    through its shortest text, so 1.015 is read as written.
    """
    value = pl.col(column)
    if source == "string":
        text = value.str.strip_chars()
        if target == "integer":
            return pl.when(text.str.contains(INTEGER_PATTERN)).then(
                text.cast(pl.Int64, strict=False)
            )
        if target == "float":
            number = text.cast(pl.Float64, strict=False)
            return pl.when(text.str.contains(FLOAT_PATTERN) & number.is_finite()).then(number)
        if target == "decimal":
            return pl.when(text.str.contains(FLOAT_PATTERN)).then(
                text.cast(pl.Decimal(DECIMAL_PRECISION, scale), strict=False)
            )
        if target == "boolean":
            return pl.when(text.str.contains(BOOLEAN_PATTERN)).then(
                text.str.to_lowercase() == "true"
            )
        if target == "date":
            return pl.when(text.str.contains(DATE_PATTERN)).then(
                text.str.to_date("%Y-%m-%d", strict=False)
            )
        normalized = text.str.replace("T", " ", literal=True).str.replace(
            _DATETIME_WITHOUT_SECONDS, "${1}:00"
        )
        return pl.when(text.str.contains(DATETIME_PATTERN)).then(
            normalized.str.to_datetime("%Y-%m-%d %H:%M:%S%.f", strict=False, time_unit="us")
        )
    if target == "string":
        if source == "datetime":
            return value.dt.to_string("%Y-%m-%d %H:%M:%S%.f")
        return value.cast(pl.String)
    if source == "integer":
        if target == "decimal":
            return value.cast(pl.Decimal(DECIMAL_PRECISION, scale))
        return value.cast(pl.Float64)
    if source == "float":
        if target == "integer":
            return pl.when(value.is_finite() & (value == value.round(0))).then(
                value.cast(pl.Int64, strict=False)
            )
        return pl.when(value.is_finite()).then(
            value.cast(pl.String).cast(pl.Decimal(DECIMAL_PRECISION, scale), strict=False)
        )
    if source == "decimal":
        if target == "integer":
            return pl.when(value == value.round(0)).then(value.cast(pl.Int64, strict=False))
        return value.cast(pl.Float64)
    if source == "date":
        return value.cast(pl.Datetime("us"))
    return value.dt.date()


def _infer_cast(
    node: CastNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    column_type = _require_column(schema, node.params.column, node.id, "column")
    target = node.params.to
    if target is None:
        raise _not_set(node.id, "to", "바꿀 자료형을 선택해 주세요.")
    if target == column_type:
        raise NodeValidationError(node.id, "to", f"이미 {TYPE_LABELS[target]} 열입니다.")
    if target not in CAST_TARGETS[column_type]:
        raise NodeValidationError(
            node.id,
            "to",
            f"{TYPE_LABELS[column_type]} 열은 {TYPE_LABELS[target]}(으)로 바꿀 수 없습니다.",
        )
    return TableSchema(
        tuple(
            ColumnSchema(column.name, target) if column.name == node.params.column else column
            for column in schema.columns
        )
    )


def _build_cast(
    node: CastNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    source = schemas[INPUT_PORT].type_of(node.params.column)
    target = node.params.to
    if source is None or target is None:  # pragma: no cover - guaranteed by infer_schema
        raise NodeExecutionError("column disappeared")
    expression = cast_expression(node.params.column, source, target, node.params.scale)
    return inputs[INPUT_PORT].with_columns(expression.alias(node.params.column))


# --- clean_text (T32) -------------------------------------------------------


def _infer_clean_text(
    node: CleanTextNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    params = node.params
    if not params.columns:
        raise _not_set(node.id, "columns", "정리할 문자열 열을 하나 이상 선택해 주세요.")
    _require_unique(params.columns, node.id, "columns")
    for name in params.columns:
        column_type = _require_column(schema, name, node.id, "columns")
        if column_type != "string":
            raise NodeValidationError(
                node.id,
                "columns",
                f"‘{name}’ 열은 {TYPE_LABELS[column_type]} 열입니다. 문자열 열만 정리할 수 "
                "있습니다. 먼저 형변환 노드로 문자열로 바꿔 주세요.",
            )
    if not (
        params.remove_characters
        or params.trim
        or params.collapse_spaces
        or params.case != "keep"
        or params.blank_to_null
    ):
        raise _not_set(node.id, "trim", "할 정리를 하나 이상 골라 주세요.")
    return schema


def clean_text_expression(column: str, params: CleanTextParams) -> pl.Expr:
    """The cleaned text. The steps run in a fixed order: remove the listed
    characters, trim, collapse whitespace, change case, empty text to null."""
    value = pl.col(column)
    if params.remove_characters:
        characters = "".join(re.escape(char) for char in dict.fromkeys(params.remove_characters))
        value = value.str.replace_all(f"[{characters}]", "")
    if params.trim:
        value = value.str.strip_chars()
    if params.collapse_spaces:
        value = value.str.replace_all(r"\s+", " ")
    if params.case == "lower":
        value = value.str.to_lowercase()
    elif params.case == "upper":
        value = value.str.to_uppercase()
    if params.blank_to_null:
        value = pl.when(value.str.contains(r"^\s*$")).then(None).otherwise(value)
    return value.alias(column)


def _build_clean_text(
    node: CleanTextNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    return inputs[INPUT_PORT].with_columns(
        [clean_text_expression(name, node.params) for name in node.params.columns]
    )


# --- parse_date (T32) -------------------------------------------------------

#: The closed list of date formats: the shape a value must have, its chrono
#: format and the result type. Month, day and hour may have one digit where
#: the shape says so.
DATE_FORMATS: dict[str, tuple[str, str, LogicalType]] = {
    "YYYY-MM-DD": (r"^\d{4}-\d{1,2}-\d{1,2}$", "%Y-%m-%d", "date"),
    "YYYY/MM/DD": (r"^\d{4}/\d{1,2}/\d{1,2}$", "%Y/%m/%d", "date"),
    "YYYY.MM.DD": (r"^\d{4}\.\d{1,2}\.\d{1,2}$", "%Y.%m.%d", "date"),
    "YYYYMMDD": (r"^\d{8}$", "%Y%m%d", "date"),
    "DD/MM/YYYY": (r"^\d{1,2}/\d{1,2}/\d{4}$", "%d/%m/%Y", "date"),
    "MM/DD/YYYY": (r"^\d{1,2}/\d{1,2}/\d{4}$", "%m/%d/%Y", "date"),
    "YYYY년 MM월 DD일": (r"^\d{4}년 \d{1,2}월 \d{1,2}일$", "%Y년 %m월 %d일", "date"),
    "YYYY-MM-DD HH:mm": (r"^\d{4}-\d{1,2}-\d{1,2} \d{1,2}:\d{2}$", "%Y-%m-%d %H:%M", "datetime"),
    "YYYY-MM-DD HH:mm:ss": (
        r"^\d{4}-\d{1,2}-\d{1,2} \d{1,2}:\d{2}:\d{2}$",
        "%Y-%m-%d %H:%M:%S",
        "datetime",
    ),
    "YYYY/MM/DD HH:mm:ss": (
        r"^\d{4}/\d{1,2}/\d{1,2} \d{1,2}:\d{2}:\d{2}$",
        "%Y/%m/%d %H:%M:%S",
        "datetime",
    ),
}


def parse_date_expression(column: str, date_format: str) -> pl.Expr:
    """Dates read from ``column`` in ``date_format``; anything else (another
    shape, a day that does not exist) becomes null."""
    shape, chrono, result = DATE_FORMATS[date_format]
    text = pl.col(column).str.strip_chars()
    parsed = (
        text.str.to_date(chrono, strict=False)
        if result == "date"
        else text.str.to_datetime(chrono, strict=False, time_unit="us")
    )
    return pl.when(text.str.contains(shape)).then(parsed)


def _parse_date_target(node: ParseDateNode) -> str:
    return node.params.new_column or node.params.column


def _infer_parse_date(
    node: ParseDateNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    params = node.params
    column_type = _require_column(schema, params.column, node.id, "column")
    if column_type != "string":
        raise NodeValidationError(
            node.id,
            "column",
            f"‘{params.column}’ 열은 이미 {TYPE_LABELS[column_type]} 열입니다. "
            "날짜 해석은 문자열 열에만 씁니다.",
        )
    if params.format is None:
        raise _not_set(node.id, "format", "날짜 형식을 선택해 주세요.")
    result = DATE_FORMATS[params.format][2]
    if not params.new_column:
        return TableSchema(
            tuple(
                ColumnSchema(column.name, result) if column.name == params.column else column
                for column in schema.columns
            )
        )
    validate_new_column_name(params.new_column, node.id, "new_column")
    _require_free_name(schema, params.new_column, node.id, "new_column")
    return TableSchema((*schema.columns, ColumnSchema(params.new_column, result)))


def _build_parse_date(
    node: ParseDateNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    if node.params.format is None:  # pragma: no cover - guaranteed by infer_schema
        raise NodeExecutionError("format missing")
    expression = parse_date_expression(node.params.column, node.params.format)
    return inputs[INPUT_PORT].with_columns(expression.alias(_parse_date_target(node)))


def _require_free_name(schema: TableSchema, name: str, node_id: str, field: str) -> None:
    if name.casefold() in {existing.casefold() for existing in schema.names}:
        raise NodeValidationError(node_id, field, f"‘{name}’ 열이 이미 있습니다.")


# --- conversion failures (T32) ----------------------------------------------


def conversion_expression(
    node: CastNode | ParseDateNode, schema: TableSchema
) -> tuple[str, pl.Expr]:
    """The column a conversion node reads and its converted values."""
    if isinstance(node, CastNode):
        source = schema.type_of(node.params.column)
        if source is None or node.params.to is None:  # pragma: no cover - checked before
            raise NodeExecutionError("column disappeared")
        return node.params.column, cast_expression(
            node.params.column, source, node.params.to, node.params.scale
        )
    if node.params.format is None:  # pragma: no cover - checked before
        raise NodeExecutionError("format missing")
    return node.params.column, parse_date_expression(node.params.column, node.params.format)


def check_conversion(
    node: CastNode | ParseDateNode,
    frame: pl.DataFrame,
    schema: TableSchema,
    checkpoint: Callable[[], None] | None = None,
) -> None:
    """Raise when a value of ``frame`` cannot be converted by ``node``.

    Only for ``on_error="fail"``: the executor materializes the node's input
    and calls this before the node is built. The message gives how many values
    failed and a few of them (in the run record, never in a log).
    """
    column, converted = conversion_expression(node, schema)
    failed = frame.lazy().filter(pl.col(column).is_not_null() & converted.is_null())
    count = int(collect_stoppable(failed.select(pl.len()), checkpoint).item())
    if count == 0:
        return
    examples = (
        collect_stoppable(
            failed.select(pl.col(column).cast(pl.String).unique(maintain_order=True).head(3)),
            checkpoint,
        )
        .to_series()
        .to_list()
    )
    shown = ", ".join(
        f"‘{text if len(text) <= _MAX_EXAMPLE_LENGTH else text[:_MAX_EXAMPLE_LENGTH] + '…'}’"
        for text in (str(value) for value in examples)
    )
    kind = "형변환" if isinstance(node, CastNode) else "날짜 해석"
    raise NodeExecutionError(
        f"{kind} 노드 ‘{node.id}’에서 ‘{column}’ 열의 값 {count:,}개를 바꿀 수 없어 실행을 "
        f"멈췄습니다(예: {shown}). 바꿀 수 없는 값을 빈 값으로 두려면 노드 설정에서 "
        "‘빈 값으로 둠’을 고르세요."
    )


# --- compute (T32) ----------------------------------------------------------


def _right_literal_type(value: Scalar, left: LogicalType, node_id: str) -> LogicalType:
    """The type of the value an arithmetic uses on its right."""
    wrong = NodeValidationError(node_id, "right_value", "계산할 숫자를 입력해 주세요.")
    if isinstance(value, bool):
        raise wrong
    if isinstance(value, int):
        if not INT64_MIN <= value <= INT64_MAX:
            raise wrong
        return "integer"
    if isinstance(value, float):
        if not math.isfinite(value):
            raise wrong
        return "float"
    if left == "decimal":
        _decimal_literal(value, lambda: wrong)
        return "decimal"
    raise wrong


def _compute_types(
    node: ComputeNode, schema: TableSchema
) -> tuple[LogicalType, LogicalType, LogicalType]:
    """``(left type, right type, result type)``, after checking the operands."""
    params = node.params
    left = _require_column(schema, params.left, node.id, "left")
    if params.right_column:
        right = _require_column(schema, params.right_column, node.id, "right_column")
    elif params.right_value is None:
        raise _not_set(node.id, "right_value", "오른쪽 열을 고르거나 값을 입력해 주세요.")
    elif params.operation == "concat":
        if not isinstance(params.right_value, str):
            raise NodeValidationError(node.id, "right_value", "이어 붙일 글자를 입력해 주세요.")
        right = "string"
    else:
        right = _right_literal_type(params.right_value, left, node.id)
    if params.operation == "concat":
        return left, right, "string"
    for operand, field in ((left, "left"), (right, "right_column")):
        if operand not in _NUMERIC:
            raise NodeValidationError(
                node.id,
                field,
                f"{TYPE_LABELS[operand]} 열로는 계산할 수 없습니다. 숫자 열을 골라 주세요.",
            )
    if params.operation == "divide" or "float" in (left, right):
        return left, right, "float"
    if "decimal" in (left, right):
        return left, right, "decimal"
    return left, right, "integer"


def _infer_compute(
    node: ComputeNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    _left, _right, result = _compute_types(node, schema)
    name = node.params.new_column
    if not name:
        raise _not_set(node.id, "new_column", "새 열 이름을 입력해 주세요.")
    validate_new_column_name(name, node.id, "new_column")
    _require_free_name(schema, name, node.id, "new_column")
    return TableSchema((*schema.columns, ColumnSchema(name, result)))


def _decimal_scale(dtype: pl.DataType) -> int:
    return dtype.scale if isinstance(dtype, pl.Decimal) and dtype.scale is not None else 0


def _build_compute(
    node: ComputeNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    params = node.params
    frame = inputs[INPUT_PORT]
    left_type, right_type, result = _compute_types(node, schemas[INPUT_PORT])
    left = pl.col(params.left)
    right_literal: Any = None
    if params.right_column:
        right = pl.col(params.right_column)
    else:
        if params.right_value is None:  # pragma: no cover - guaranteed by infer_schema
            raise NodeExecutionError("right value missing")
        right_literal = coerce_literal(params.right_value, right_type, node.id, "right_value")
        right = pl.lit(right_literal)

    if params.operation == "concat":

        def as_text(expression: pl.Expr, kind: LogicalType) -> pl.Expr:
            if kind == "datetime":
                return expression.dt.to_string("%Y-%m-%d %H:%M:%S%.f")
            return expression.cast(pl.String)

        value = pl.concat_str(
            [as_text(left, left_type), as_text(right, right_type)], separator=params.separator
        )
        return frame.with_columns(value.alias(params.new_column))

    operation = params.operation
    if result == "float":
        left, right = left.cast(pl.Float64), right.cast(pl.Float64)
        if operation == "divide":
            value = pl.when(right == 0).then(None).otherwise(left / right)
        else:
            value = {"add": left + right, "subtract": left - right, "multiply": left * right}[
                operation
            ]
    elif result == "integer":
        # 128-bit, then back to 64-bit strictly: an overflow fails the run
        # instead of wrapping around.
        wide_left, wide_right = left.cast(pl.Int128), right.cast(pl.Int128)
        wide = {
            "add": wide_left + wide_right,
            "subtract": wide_left - wide_right,
            "multiply": wide_left * wide_right,
        }[operation]
        value = wide.cast(pl.Int64, strict=True)
    else:
        columns = frame.collect_schema()
        scales = [
            _decimal_scale(columns[name]) for name in (params.left, params.right_column) if name
        ]
        if right_literal is not None and isinstance(right_literal, Decimal):
            exponent = int(right_literal.as_tuple().exponent)
            scales.append(max(0, -exponent))
        if operation == "multiply":
            # The exact product needs the sum of both scales.
            scale = sum(scales) if len(scales) == 2 else scales[0]
            if scale > DECIMAL_PRECISION:
                raise NodeExecutionError(
                    f"계산 노드 ‘{node.id}’: 곱한 결과의 소수 자릿수({scale})가 "
                    f"{DECIMAL_PRECISION}자리를 넘어 정확하게 계산할 수 없습니다."
                )
            dtype = pl.Decimal(DECIMAL_PRECISION, scale)
            value = left.cast(dtype) * right.cast(dtype)
        else:
            dtype = pl.Decimal(DECIMAL_PRECISION, max(scales))
            if operation == "add":
                value = left.cast(dtype) + right.cast(dtype)
            else:
                value = left.cast(dtype) - right.cast(dtype)
    return frame.with_columns(value.alias(params.new_column))


# --- union (T41) ---------------------------------------------------------------


def _union_columns(node: UnionNode, first: TableSchema, second: TableSchema) -> list[ColumnSchema]:
    """The stacked columns: matched by exact name, in the first input's order.

    A column both inputs have must have the same type in both (nothing is
    converted). Names that differ only in letter case are refused: the
    analytics store does not tell them apart.
    """
    second_types = {column.name: column.type for column in second.columns}
    second_folded = {column.name.casefold(): column.name for column in second.columns}
    for column in first.columns:
        other = second_folded.get(column.name.casefold())
        if other is not None and other != column.name:
            raise NodeValidationError(
                node.id,
                "columns",
                f"첫 번째 입력의 ‘{column.name}’과(와) 두 번째 입력의 ‘{other}’은(는) 대소문자만 "
                "다릅니다. 열 이름 바꾸기로 이름을 같게 맞춰 주세요.",
            )
        other_type = second_types.get(column.name)
        if other_type is not None and other_type != column.type:
            raise NodeValidationError(
                node.id,
                "columns",
                f"‘{column.name}’ 열의 자료형이 다릅니다. 첫 번째 입력은 "
                f"{TYPE_LABELS[column.type]}, 두 번째 입력은 {TYPE_LABELS[other_type]}입니다. "
                "형변환 노드로 맞춰 주세요.",
            )
    first_names = set(first.names)
    if node.params.columns == "common":
        columns = [column for column in first.columns if column.name in second_types]
        if not columns:
            raise NodeValidationError(node.id, "columns", "두 입력에 같은 이름의 열이 없습니다.")
        return columns
    return [*first.columns, *(c for c in second.columns if c.name not in first_names)]


def _infer_union(
    node: UnionNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    columns = _union_columns(node, inputs[FIRST_PORT], inputs[SECOND_PORT])
    marker = node.params.source_column
    if marker:
        validate_new_column_name(marker, node.id, "source_column")
        if marker.casefold() in {column.name.casefold() for column in columns}:
            raise NodeValidationError(
                node.id,
                "source_column",
                f"‘{marker}’ 열이 이미 있습니다. 다른 이름을 입력해 주세요.",
            )
        for field in ("first_label", "second_label"):
            if not getattr(node.params, field).strip():
                raise _not_set(node.id, field, "출처 열에 넣을 값을 입력해 주세요.")
        columns.append(ColumnSchema(marker, "string"))
    return TableSchema(tuple(columns))


def _build_union(
    node: UnionNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    """The first input's rows, then the second's, with the inferred columns.

    A column one input lacks is empty there. Decimal columns of different
    scales are widened to the larger scale, which keeps every digit.
    """
    frames = {port: inputs[port] for port in (FIRST_PORT, SECOND_PORT)}
    dtypes = {port: frame.collect_schema() for port, frame in frames.items()}
    columns = _union_columns(node, schemas[FIRST_PORT], schemas[SECOND_PORT])
    targets: dict[str, pl.DataType] = {}
    for column in columns:
        present = [dtypes[port][column.name] for port in frames if column.name in dtypes[port]]
        if column.type == "decimal":
            scale = max((dtype.scale or 0) for dtype in present if isinstance(dtype, pl.Decimal))
            targets[column.name] = pl.Decimal(DECIMAL_PRECISION, scale)
        else:
            targets[column.name] = POLARS_DTYPES[column.type]
    labels = {
        FIRST_PORT: node.params.first_label.strip(),
        SECOND_PORT: node.params.second_label.strip(),
    }
    parts = []
    for port, frame in frames.items():
        expressions = [
            pl.col(column.name).cast(targets[column.name])
            if column.name in dtypes[port]
            else pl.lit(None, dtype=targets[column.name]).alias(column.name)
            for column in columns
        ]
        if node.params.source_column:
            expressions.append(
                pl.lit(labels[port], dtype=pl.String).alias(node.params.source_column)
            )
        parts.append(frame.select(expressions))
    return pl.concat(parts, how="vertical")


# --- check (T42) ----------------------------------------------------------------


def _infer_check(
    node: CheckNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    """The input unchanged; every rule must fit it. Rows are checked during the run."""
    # Imported here: the expectation rules are built on this module's checks.
    from app.domain.expectations import check_rules

    schema = inputs[INPUT_PORT]
    if not node.params.rules:
        raise _not_set(node.id, "rules", "검사할 규칙을 하나 이상 추가해 주세요.")
    check_rules(node.params.rules, schema, node.id)
    return schema


def _build_check(
    node: CheckNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    return inputs[INPUT_PORT]


# --- pivot (T45) ----------------------------------------------------------------

#: Column types whose values can become columns: compared exactly, unlike
#: floating point, and short enough to list.
PIVOT_TYPES: frozenset[LogicalType] = frozenset({"string", "integer", "boolean", "date"})


def _pivot_plan(node: PivotNode, schema: TableSchema) -> tuple[LogicalType, list[Any]]:
    """Check the settings; return the pivot column's type and the coerced values."""
    params = node.params
    if not params.index:
        raise _not_set(node.id, "index", "행으로 남길 기준 열을 하나 이상 선택해 주세요.")
    _require_unique(params.index, node.id, "index")
    for name in params.index:
        _require_column(schema, name, node.id, "index")
    pivot_type = _require_column(schema, params.pivot_column, node.id, "pivot_column")
    if pivot_type not in PIVOT_TYPES:
        raise NodeValidationError(
            node.id,
            "pivot_column",
            f"{TYPE_LABELS[pivot_type]} 열의 값은 열로 펼칠 수 없습니다. "
            "문자열·정수·참/거짓·날짜 열을 골라 주세요.",
        )
    if params.pivot_column in params.index:
        raise NodeValidationError(
            node.id, "pivot_column", "열로 펼칠 열은 행 기준 열과 달라야 합니다."
        )
    if params.value_column:
        value_type = _require_column(schema, params.value_column, node.id, "value_column")
        if params.function in {"sum", "mean"} and value_type not in _NUMERIC:
            raise NodeValidationError(
                node.id, "function", "합계와 평균은 숫자 열에만 쓸 수 있습니다."
            )
        if params.function in {"min", "max"} and value_type not in _ORDERED:
            raise NodeValidationError(
                node.id, "function", "최솟값과 최댓값은 참/거짓 열에 쓸 수 없습니다."
            )
    elif params.function != "count":
        raise _not_set(node.id, "value_column", "칸에 넣을 값 열을 선택해 주세요.")
    if not params.values:
        raise _not_set(node.id, "values", "열로 펼칠 값을 하나 이상 추가해 주세요.")
    taken = {name.casefold() for name in params.index}
    coerced: list[Any] = []
    for index, item in enumerate(params.values):
        field = f"values.{index}"
        if item.value is None:
            raise _not_set(node.id, f"{field}.value", "열로 펼칠 값을 입력해 주세요.")
        value = coerce_literal(item.value, pivot_type, node.id, f"{field}.value")
        if value in coerced:
            raise NodeValidationError(
                node.id, f"{field}.value", f"‘{item.value}’ 값을 두 번 추가했습니다."
            )
        coerced.append(value)
        if not item.name:
            raise _not_set(node.id, f"{field}.name", "새 열 이름을 입력해 주세요.")
        validate_new_column_name(item.name, node.id, f"{field}.name")
        if item.name.casefold() in taken:
            raise NodeValidationError(
                node.id, f"{field}.name", f"결과 열 이름 ‘{item.name}’이(가) 겹칩니다."
            )
        taken.add(item.name.casefold())
    return pivot_type, coerced


def _infer_pivot(
    node: PivotNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    _pivot_plan(node, schema)
    params = node.params
    value_type = schema.type_of(params.value_column) if params.value_column else None
    cell_type = _aggregate_type(params.function, value_type)
    return TableSchema(
        (
            *(
                ColumnSchema(name, _require_column(schema, name, node.id, "index"))
                for name in params.index
            ),
            *(ColumnSchema(item.name, cell_type) for item in params.values),
        )
    )


def _build_pivot(
    node: PivotNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    """One row per index combination, one column per listed value.

    A cell aggregates the rows with that value, like ``group_by``: a count of
    no rows is 0, any other aggregate of no values is empty.
    """
    schema = schemas[INPUT_PORT]
    params = node.params
    pivot_type, values = _pivot_plan(node, schema)
    key = pl.col(params.pivot_column)
    expressions: list[pl.Expr] = []
    for item, value in zip(params.values, values, strict=True):
        # Compared with the column's own type; an empty value matches nothing.
        match = key == pl.lit(value, dtype=POLARS_DTYPES[pivot_type])
        if not params.value_column:
            cell = match.sum().cast(pl.Int64)
        else:
            column = pl.col(params.value_column).filter(match)
            has_values = column.count() > 0
            function = params.function
            if function == "count":
                cell = column.count().cast(pl.Int64)
            elif function == "sum":
                if schema.type_of(params.value_column) == "integer":
                    total = column.cast(pl.Int128).sum().cast(pl.Int64, strict=True)
                else:
                    total = column.sum()
                cell = pl.when(has_values).then(total)
            elif function == "mean":
                cell = column.mean().cast(pl.Float64)
            elif function == "min":
                cell = column.min()
            else:
                cell = column.max()
        expressions.append(cell.alias(item.name))
    # Rows appear in order of first occurrence, which makes results repeatable.
    return inputs[INPUT_PORT].group_by(params.index, maintain_order=True).agg(expressions)


# --- window (T45) ---------------------------------------------------------------

#: Calculations that read the row before, so the rows need an order.
ORDERED_WINDOW_FUNCTIONS = frozenset({"cumulative_sum", "previous", "difference", "percent_change"})
_ROW_INDEX = "__row"


def _window_type(
    node: WindowNode, index: int, calculation: WindowCalculation, schema: TableSchema
) -> LogicalType:
    field = f"calculations.{index}"
    column_type = _require_column(schema, calculation.column, node.id, f"{field}.column")
    function = calculation.function
    if function == "previous":
        return column_type
    if function == "rank":
        if column_type not in _ORDERED:
            raise NodeValidationError(
                node.id, f"{field}.column", "참/거짓 열로는 순위를 매길 수 없습니다."
            )
        return "integer"
    if column_type not in _NUMERIC:
        raise NodeValidationError(
            node.id,
            f"{field}.column",
            f"{TYPE_LABELS[column_type]} 열로는 계산할 수 없습니다. 숫자 열을 골라 주세요.",
        )
    if function in {"percent_change", "percent_of_total"}:
        return "float"
    return column_type


def _window_types(node: WindowNode, schema: TableSchema) -> list[LogicalType]:
    params = node.params
    if not params.calculations:
        raise _not_set(node.id, "calculations", "계산을 하나 이상 추가해 주세요.")
    _require_unique(params.partition_by, node.id, "partition_by")
    for name in params.partition_by:
        _require_column(schema, name, node.id, "partition_by")
    seen: set[str] = set()
    for index, key in enumerate(params.order_by):
        field = f"order_by.{index}.column"
        _require_column(schema, key.column, node.id, field)
        if key.column in seen:
            raise NodeValidationError(node.id, field, f"‘{key.column}’ 열을 두 번 지정했습니다.")
        seen.add(key.column)
    taken = {name.casefold() for name in schema.names}
    types: list[LogicalType] = []
    for index, calculation in enumerate(params.calculations):
        types.append(_window_type(node, index, calculation, schema))
        if calculation.function in ORDERED_WINDOW_FUNCTIONS and not params.order_by:
            raise _not_set(
                node.id,
                "order_by",
                "순서 기준 열을 하나 이상 추가해 주세요. 누적·이전 행 계산은 행 순서가 필요합니다.",
            )
        name = calculation.new_column
        field = f"calculations.{index}.new_column"
        if not name:
            raise _not_set(node.id, field, "새 열 이름을 입력해 주세요.")
        validate_new_column_name(name, node.id, field)
        if name.casefold() in taken:
            raise NodeValidationError(
                node.id, field, f"‘{name}’ 열이 이미 있습니다. 다른 이름을 입력해 주세요."
            )
        taken.add(name.casefold())
    return types


def _infer_window(
    node: WindowNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    types = _window_types(node, schema)
    added = (
        ColumnSchema(calculation.new_column, kind)
        for calculation, kind in zip(node.params.calculations, types, strict=True)
    )
    return TableSchema((*schema.columns, *added))


def _window_expression(calculation: WindowCalculation, column_type: LogicalType) -> pl.Expr:
    column = pl.col(calculation.column)
    previous = column.shift(1)
    function = calculation.function
    if function == "previous":
        return previous
    if function == "rank":
        # Ties share the smallest rank (1, 2, 2, 4); an empty value has no rank.
        return column.rank(method="min", descending=calculation.descending).cast(pl.Int64)
    if function == "percent_change":
        before = previous.cast(pl.Float64)
        return (
            pl.when(before == 0)
            .then(None)
            .otherwise((column.cast(pl.Float64) - before) / before * 100)
        )
    if function == "percent_of_total":
        total = column.cast(pl.Float64).sum()
        return pl.when(total == 0).then(None).otherwise(column.cast(pl.Float64) / total * 100)
    if column_type == "integer":
        # 128-bit, then back to 64-bit strictly: an overflow fails the run
        # instead of wrapping around.
        wide = column.cast(pl.Int128)
        value = wide.cum_sum() if function == "cumulative_sum" else wide - wide.shift(1)
        return value.cast(pl.Int64, strict=True)
    # Decimals keep their scale and stay exact; floats are floats.
    return column.cum_sum() if function == "cumulative_sum" else column - previous


def _build_window(
    node: WindowNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    """The input with one new column per calculation, rows in their input order.

    With an order, the rows are sorted by group and order (stable, empty values
    last), calculated, and put back in their input order.
    """
    schema = schemas[INPUT_PORT]
    params = node.params
    frame = inputs[INPUT_PORT]
    expressions = []
    for calculation in params.calculations:
        column_type = schema.type_of(calculation.column)
        if column_type is None:  # pragma: no cover - guaranteed by infer_schema
            raise NodeExecutionError("column missing")
        expression = _window_expression(calculation, column_type)
        if params.partition_by:
            expression = expression.over(params.partition_by)
        expressions.append(expression.alias(calculation.new_column))
    if not params.order_by:
        return frame.with_columns(expressions)
    keys = [*params.partition_by, *(key.column for key in params.order_by)]
    descending = [False] * len(params.partition_by) + [key.descending for key in params.order_by]
    return (
        frame.with_row_index(_ROW_INDEX)
        .sort(keys, descending=descending, nulls_last=True, maintain_order=True)
        .with_columns(expressions)
        .sort(_ROW_INDEX)
        .drop(_ROW_INDEX)
    )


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
    "cast": (INPUT_PORT,),
    "clean_text": (INPUT_PORT,),
    "parse_date": (INPUT_PORT,),
    "compute": (INPUT_PORT,),
    "union": (FIRST_PORT, SECOND_PORT),
    "check": (INPUT_PORT,),
    "pivot": (INPUT_PORT,),
    "window": (INPUT_PORT,),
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
    if isinstance(node, CastNode):
        return _infer_cast(node, inputs, settings)
    if isinstance(node, CleanTextNode):
        return _infer_clean_text(node, inputs, settings)
    if isinstance(node, ParseDateNode):
        return _infer_parse_date(node, inputs, settings)
    if isinstance(node, ComputeNode):
        return _infer_compute(node, inputs, settings)
    if isinstance(node, UnionNode):
        return _infer_union(node, inputs, settings)
    if isinstance(node, CheckNode):
        return _infer_check(node, inputs, settings)
    if isinstance(node, PivotNode):
        return _infer_pivot(node, inputs, settings)
    if isinstance(node, WindowNode):
        return _infer_window(node, inputs, settings)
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
    if isinstance(node, CastNode):
        return _build_cast(node, inputs, schemas)
    if isinstance(node, CleanTextNode):
        return _build_clean_text(node, inputs, schemas)
    if isinstance(node, ParseDateNode):
        return _build_parse_date(node, inputs, schemas)
    if isinstance(node, ComputeNode):
        return _build_compute(node, inputs, schemas)
    if isinstance(node, UnionNode):
        return _build_union(node, inputs, schemas)
    if isinstance(node, CheckNode):
        return _build_check(node, inputs, schemas)
    if isinstance(node, PivotNode):
        return _build_pivot(node, inputs, schemas)
    if isinstance(node, WindowNode):
        return _build_window(node, inputs, schemas)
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
