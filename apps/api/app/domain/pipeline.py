"""Pipeline graph document (ARCHITECTURE.md section 6).

A graph is plain data: typed nodes with typed parameters. Nothing in it is
ever evaluated as code. Unknown node types, unknown parameters and loosely
typed values are rejected when the document is parsed.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field, StrictBool, StrictFloat, StrictInt, StrictStr, model_validator

from app.schemas.common import ApiModel

GRAPH_SCHEMA_VERSION = 1
MAX_NODES = 200
MAX_COLUMNS_PER_PARAM = 1000
MAX_IN_VALUES = 1000
MAX_AGGREGATIONS = 100
MAX_TEXT_LITERAL_LENGTH = 1000

# A JSON scalar with no implicit conversion ("1" is not 1, true is not 1).
Scalar = StrictBool | StrictInt | StrictFloat | StrictStr

NodeId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
ColumnName = Annotated[str, Field(min_length=1, max_length=128)]
ColumnList = Annotated[list[ColumnName], Field(min_length=1, max_length=MAX_COLUMNS_PER_PARAM)]
UuidText = Annotated[
    str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
]

FilterOperator = Literal["eq", "ne", "gt", "gte", "lt", "lte", "in", "is_null", "not_null"]
AggregateFunction = Literal["sum", "mean", "min", "max", "count"]
NullComparisonPolicy = Literal["exclude", "include"]


# --- node parameters --------------------------------------------------------


class SourceParams(ApiModel):
    dataset_version_id: UuidText


class SelectParams(ApiModel):
    columns: ColumnList


class FilterParams(ApiModel):
    column: ColumnName
    operator: FilterOperator
    # A scalar, a list of scalars for ``in``, or absent for the null operators.
    value: Scalar | Annotated[list[Scalar], Field(max_length=MAX_IN_VALUES)] | None = None


class FillNullParams(ApiModel):
    column: ColumnName
    value: Scalar


class DropDuplicatesParams(ApiModel):
    # Columns that define a duplicate. ``None`` means every column.
    subset: ColumnList | None = None


class Aggregation(ApiModel):
    function: AggregateFunction
    # ``count`` without a column counts rows; every other function needs one.
    column: ColumnName | None = None
    # Name of the result column. Defaults to ``<function>_<column>`` or ``count``.
    alias: ColumnName | None = None

    @model_validator(mode="after")
    def _column_required(self) -> Aggregation:
        if self.function != "count" and self.column is None:
            raise ValueError("column is required for this function")
        return self

    @property
    def output_name(self) -> str:
        if self.alias is not None:
            return self.alias
        return self.function if self.column is None else f"{self.function}_{self.column}"


class GroupByParams(ApiModel):
    keys: ColumnList
    aggregations: Annotated[list[Aggregation], Field(min_length=1, max_length=MAX_AGGREGATIONS)]


class OutputParams(ApiModel):
    dataset_name: Annotated[str, Field(min_length=1, max_length=200)]


# --- nodes ------------------------------------------------------------------


class _NodeBase(ApiModel):
    id: NodeId


class SourceNode(_NodeBase):
    type: Literal["source"]
    params: SourceParams


class SelectNode(_NodeBase):
    type: Literal["select"]
    params: SelectParams


class FilterNode(_NodeBase):
    type: Literal["filter"]
    params: FilterParams


class FillNullNode(_NodeBase):
    type: Literal["fill_null"]
    params: FillNullParams


class DropDuplicatesNode(_NodeBase):
    type: Literal["drop_duplicates"]
    params: DropDuplicatesParams


class GroupByNode(_NodeBase):
    type: Literal["group_by"]
    params: GroupByParams


class OutputNode(_NodeBase):
    type: Literal["output"]
    params: OutputParams


Node = Annotated[
    SourceNode
    | SelectNode
    | FilterNode
    | FillNullNode
    | DropDuplicatesNode
    | GroupByNode
    | OutputNode,
    Field(discriminator="type"),
]


class Edge(ApiModel):
    source: NodeId
    target: NodeId
    target_handle: Annotated[str, Field(pattern=r"^[a-z_]{1,32}$")] = "input"


class GraphSettings(ApiModel):
    """How comparisons treat rows whose compared value is null.

    ``exclude`` (default): such rows never match, as in SQL.
    ``include``: such rows always match, so a filter only removes rows that
    definitely fail the comparison.
    """

    on_null_comparison: NullComparisonPolicy = "exclude"


class PipelineGraph(ApiModel):
    schema_version: Literal[1]
    nodes: Annotated[list[Node], Field(max_length=MAX_NODES)]
    edges: Annotated[list[Edge], Field(max_length=MAX_NODES * 2)]
    settings: GraphSettings = Field(default_factory=GraphSettings)
