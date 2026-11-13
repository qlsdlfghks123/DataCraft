"""Pipeline graph document (ARCHITECTURE.md section 6).

A graph is plain data: typed nodes with typed parameters. Nothing in it is
ever evaluated as code. Unknown node types, unknown parameters and loosely
typed values are rejected when the document is parsed.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import Field, StrictBool, StrictFloat, StrictInt, StrictStr

from app.schemas.common import ApiModel

GRAPH_SCHEMA_VERSION = 1
MAX_NODES = 200
MAX_COLUMNS_PER_PARAM = 1000
MAX_IN_VALUES = 1000
MAX_AGGREGATIONS = 100
MAX_SORT_KEYS = 20
MAX_JOIN_KEYS = 20
MAX_TEXT_LITERAL_LENGTH = 1000

# A JSON scalar with no implicit conversion ("1" is not 1, true is not 1).
Scalar = StrictBool | StrictInt | StrictFloat | StrictStr

NodeId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
ColumnName = Annotated[str, Field(min_length=1, max_length=128)]
# A document may be an unfinished draft: "not chosen yet" (empty text, empty
# list, null) is storable. Completeness is checked when the graph is validated.
ColumnRef = Annotated[str, Field(max_length=128)]
ColumnList = Annotated[list[ColumnName], Field(max_length=MAX_COLUMNS_PER_PARAM)]
UuidText = Annotated[
    str, Field(pattern=r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
]

FilterOperator = Literal["eq", "ne", "gt", "gte", "lt", "lte", "in", "is_null", "not_null"]
AggregateFunction = Literal["sum", "mean", "min", "max", "count"]
NullComparisonPolicy = Literal["exclude", "include"]
NullPlacement = Literal["first", "last"]
JoinType = Literal["inner", "left", "right", "full"]


# --- node parameters --------------------------------------------------------


class SourceParams(ApiModel):
    dataset_version_id: UuidText | None = None


class SelectParams(ApiModel):
    columns: ColumnList = Field(default_factory=list)


class FilterParams(ApiModel):
    column: ColumnRef = ""
    operator: FilterOperator = "eq"
    # A scalar, a list of scalars for ``in``, or absent for the null operators.
    value: Scalar | Annotated[list[Scalar], Field(max_length=MAX_IN_VALUES)] | None = None


class FillNullParams(ApiModel):
    column: ColumnRef = ""
    value: Scalar | None = None


class DropDuplicatesParams(ApiModel):
    # Columns that define a duplicate. ``None`` means every column.
    subset: ColumnList | None = None


class Aggregation(ApiModel):
    function: AggregateFunction
    # ``count`` without a column counts rows; every other function needs one.
    column: ColumnName | None = None
    # Name of the result column. Defaults to ``<function>_<column>`` or ``count``.
    alias: ColumnRef | None = None

    @property
    def output_name(self) -> str:
        if self.alias:
            return self.alias
        return self.function if self.column is None else f"{self.function}_{self.column}"


class GroupByParams(ApiModel):
    keys: ColumnList = Field(default_factory=list)
    aggregations: Annotated[list[Aggregation], Field(max_length=MAX_AGGREGATIONS)] = Field(
        default_factory=list
    )


class Rename(ApiModel):
    column: ColumnRef = ""
    new_name: ColumnRef = ""


class RenameParams(ApiModel):
    # Applied together, so two columns can swap names.
    renames: Annotated[list[Rename], Field(max_length=MAX_COLUMNS_PER_PARAM)] = Field(
        default_factory=list
    )


class SortKey(ApiModel):
    column: ColumnRef = ""
    descending: StrictBool = False


class SortParams(ApiModel):
    # Earlier keys take precedence. Rows equal on every key keep their order.
    keys: Annotated[list[SortKey], Field(max_length=MAX_SORT_KEYS)] = Field(default_factory=list)
    # Where rows with an empty value go, whatever the direction.
    nulls: NullPlacement = "last"


class JoinKey(ApiModel):
    left: ColumnRef = ""
    right: ColumnRef = ""


class JoinParams(ApiModel):
    how: JoinType = "inner"
    # Rows match when every pair is equal. An empty value never matches.
    keys: Annotated[list[JoinKey], Field(max_length=MAX_JOIN_KEYS)] = Field(default_factory=list)
    # Added to a right column whose name the left input already uses.
    right_suffix: Annotated[str, Field(max_length=32)] = "_right"


class DropNullParams(ApiModel):
    # A row is removed when any of these columns is empty. ``None`` means any column.
    subset: ColumnList | None = None


class OutputParams(ApiModel):
    dataset_name: Annotated[str, Field(max_length=200)] = ""


# --- nodes ------------------------------------------------------------------


class Position(ApiModel):
    """Where the editor draws the node. Has no effect on the result."""

    x: Annotated[float, Field(ge=-1_000_000, le=1_000_000, allow_inf_nan=False)]
    y: Annotated[float, Field(ge=-1_000_000, le=1_000_000, allow_inf_nan=False)]


class _NodeBase(ApiModel):
    id: NodeId
    position: Position | None = None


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


class RenameNode(_NodeBase):
    type: Literal["rename"]
    params: RenameParams


class SortNode(_NodeBase):
    type: Literal["sort"]
    params: SortParams


class JoinNode(_NodeBase):
    type: Literal["join"]
    params: JoinParams


class DropNullNode(_NodeBase):
    type: Literal["drop_null"]
    params: DropNullParams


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
    | RenameNode
    | SortNode
    | JoinNode
    | DropNullNode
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
