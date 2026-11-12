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

import datetime as dt
import math
import re
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import polars as pl

from app.domain.pipeline import (
    MAX_TEXT_LITERAL_LENGTH,
    DropDuplicatesNode,
    FillNullNode,
    FilterNode,
    GraphSettings,
    GroupByNode,
    Node,
    OutputNode,
    Scalar,
    SelectNode,
    SourceNode,
)
from app.services.parsing import LogicalType

INPUT_PORT = "input"
MAX_OUTPUT_NAME_LENGTH = 200
MAX_COLUMN_NAME_LENGTH = 128
INT64_MIN, INT64_MAX = -(2**63), 2**63 - 1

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
    "boolean": "참/거짓",
    "string": "문자열",
    "date": "날짜",
    "datetime": "날짜·시간",
    "time": "시간",
}
_NUMERIC: frozenset[LogicalType] = frozenset({"integer", "float"})
_ORDERED: frozenset[LogicalType] = frozenset(
    {"integer", "float", "string", "date", "datetime", "time"}
)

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

    def polars_schema(self) -> dict[str, pl.DataType]:
        return {column.name: POLARS_DTYPES[column.type] for column in self.columns}


class NodeValidationError(Exception):
    """A node's parameters do not fit its input. ``message`` is user-facing Korean."""

    def __init__(self, node_id: str, field: str, message: str) -> None:
        super().__init__(f"{node_id}.{field}")
        self.node_id = node_id
        self.field = field
        self.message = message


class NodeExecutionError(Exception):
    """A node failed while processing data (for example an integer overflow)."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


# --- shared checks ----------------------------------------------------------


def _require_column(schema: TableSchema, name: str, node_id: str, field: str) -> LogicalType:
    if not name:
        raise NodeValidationError(node_id, field, "열을 선택해 주세요.")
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
    and times are ISO 8601 text.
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
        raise NodeValidationError(node.id, "columns", "남길 열을 하나 이상 선택해 주세요.")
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
        if not isinstance(value, list) or not value:
            raise NodeValidationError(node.id, "value", "비교할 값을 하나 이상 지정해 주세요.")
        return [coerce_literal(item, column_type, node.id, "value") for item in value]
    if value is None or isinstance(value, list):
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
    dtype = POLARS_DTYPES[column_type]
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
        raise NodeValidationError(node.id, "value", "빈 값을 채울 값을 입력해 주세요.")
    coerce_literal(node.params.value, column_type, node.id, "value")
    return schema


def _build_fill_null(
    node: FillNullNode, inputs: Mapping[str, pl.LazyFrame], schemas: Mapping[str, TableSchema]
) -> pl.LazyFrame:
    column_type = schemas[INPUT_PORT].type_of(node.params.column)
    if column_type is None or node.params.value is None:  # pragma: no cover - see infer_schema
        raise NodeExecutionError("fill_null was not validated")
    literal = coerce_literal(node.params.value, column_type, node.id, "value")
    replacement = pl.lit(literal, dtype=POLARS_DTYPES[column_type])
    return inputs[INPUT_PORT].with_columns(pl.col(node.params.column).fill_null(replacement))


# --- drop_duplicates --------------------------------------------------------


def _infer_drop_duplicates(
    node: DropDuplicatesNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    schema = inputs[INPUT_PORT]
    if node.params.subset is not None:
        if not node.params.subset:
            raise NodeValidationError(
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
        raise NodeValidationError(node.id, "keys", "묶을 기준 열을 하나 이상 선택해 주세요.")
    if not node.params.aggregations:
        raise NodeValidationError(node.id, "aggregations", "집계를 하나 이상 추가해 주세요.")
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
            raise NodeValidationError(node.id, f"{field}.column", "집계할 열을 선택해 주세요.")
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


# --- output -----------------------------------------------------------------


def _infer_output(
    node: OutputNode, inputs: Mapping[str, TableSchema], settings: GraphSettings
) -> TableSchema:
    name = unicodedata.normalize("NFC", node.params.dataset_name).strip()
    if (
        not name
        or len(name) > MAX_OUTPUT_NAME_LENGTH
        or any(unicodedata.category(ch) in {"Cc", "Cf", "Cs", "Co", "Cn"} for ch in name)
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
    return _build_output(node, inputs, schemas)


def collect(frame: pl.LazyFrame, expected: TableSchema) -> pl.DataFrame:
    """Materialize a LazyFrame and verify it has exactly the inferred schema."""
    try:
        result = frame.collect()
    except pl.exceptions.PolarsError as exc:
        raise NodeExecutionError(
            "데이터를 처리하는 중 오류가 발생했습니다. 정수 합계가 표현 범위를 넘었을 수 있습니다."
        ) from exc
    if dict(result.schema) != expected.polars_schema():
        raise NodeExecutionError("처리 결과의 스키마가 예상과 다릅니다.")
    return result
