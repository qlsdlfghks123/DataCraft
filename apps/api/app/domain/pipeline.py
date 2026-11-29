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


# Conversion nodes (T32). Each picks from closed lists; nothing is an expression.

CastTarget = Literal["integer", "float", "decimal", "string", "boolean", "date", "datetime"]
#: What a value that cannot be converted does: becomes empty, or stops the run.
OnConversionError = Literal["null", "fail"]
TextCase = Literal["keep", "lower", "upper"]
DateFormat = Literal[
    "YYYY-MM-DD",
    "YYYY/MM/DD",
    "YYYY.MM.DD",
    "YYYYMMDD",
    "DD/MM/YYYY",
    "MM/DD/YYYY",
    "YYYY년 MM월 DD일",
    "YYYY-MM-DD HH:mm",
    "YYYY-MM-DD HH:mm:ss",
    "YYYY/MM/DD HH:mm:ss",
]
ComputeOperation = Literal["add", "subtract", "multiply", "divide", "concat"]
MAX_CAST_SCALE = 18


class CastParams(ApiModel):
    column: ColumnRef = ""
    to: CastTarget | None = None
    # Digits after the point of a decimal result; longer fractions are rounded
    # half to even.
    scale: Annotated[StrictInt, Field(ge=0, le=MAX_CAST_SCALE)] = 2
    on_error: OnConversionError = "null"


class CleanTextParams(ApiModel):
    # Text columns cleaned in place, each the same way.
    columns: ColumnList = Field(default_factory=list)
    # Every one of these characters is removed. They are taken literally.
    remove_characters: Annotated[str, Field(max_length=50)] = ""
    # Whitespace at both ends is removed.
    trim: StrictBool = True
    # Runs of whitespace inside become one space.
    collapse_spaces: StrictBool = False
    case: TextCase = "keep"
    # Text that is empty (or only whitespace) after cleaning becomes an empty value.
    blank_to_null: StrictBool = False


class ParseDateParams(ApiModel):
    column: ColumnRef = ""
    format: DateFormat | None = None
    # A new column for the result; empty replaces the text column.
    new_column: ColumnRef = ""
    on_error: OnConversionError = "null"


class ComputeParams(ApiModel):
    new_column: ColumnRef = ""
    operation: ComputeOperation = "add"
    left: ColumnRef = ""
    # The right operand: this column, or ``right_value`` when it is empty.
    right_column: ColumnRef = ""
    right_value: Scalar | None = None
    # Put between the two texts of ``concat``.
    separator: Annotated[str, Field(max_length=20)] = ""


#: Which columns stacked rows keep (T41): every column of either input
#: (a missing value becomes empty) or only the columns both inputs have.
UnionColumns = Literal["all", "common"]
UnionLabel = Annotated[str, Field(max_length=100)]


class UnionParams(ApiModel):
    columns: UnionColumns = "all"
    # A new text column saying which input each row came from; empty for none.
    source_column: ColumnRef = ""
    first_label: UnionLabel = "1"
    second_label: UnionLabel = "2"


# Expectations (T42): rules a table should meet. Saved per dataset and used
# by the check node. A closed list; nothing is an expression.

MAX_EXPECTATIONS = 20
MAX_UNIQUE_COLUMNS = 10
MAX_ALLOWED_VALUES = 100


class NotNullRule(ApiModel):
    """No empty value in ``column``."""

    kind: Literal["not_null"]
    column: ColumnRef = ""


class UniqueRule(ApiModel):
    """No two rows share the values of ``columns`` (together)."""

    kind: Literal["unique"]
    columns: Annotated[list[ColumnName], Field(max_length=MAX_UNIQUE_COLUMNS)] = Field(
        default_factory=list
    )


class RangeRule(ApiModel):
    """Every value of ``column`` lies within ``min`` and ``max`` (inclusive; empty values pass)."""

    kind: Literal["range"]
    column: ColumnRef = ""
    min: Scalar | None = None
    max: Scalar | None = None


class AllowedValuesRule(ApiModel):
    """Every value of ``column`` is one of ``values`` (empty values pass)."""

    kind: Literal["allowed_values"]
    column: ColumnRef = ""
    values: Annotated[list[Scalar], Field(max_length=MAX_ALLOWED_VALUES)] = Field(
        default_factory=list
    )


ExpectationRule = Annotated[
    NotNullRule | UniqueRule | RangeRule | AllowedValuesRule, Field(discriminator="kind")
]
ExpectationList = Annotated[list[ExpectationRule], Field(max_length=MAX_EXPECTATIONS)]

#: What a check node does when a rule fails: stop the run, or record a warning.
CheckOnFail = Literal["stop", "warn"]


class CheckParams(ApiModel):
    rules: ExpectationList = Field(default_factory=list)
    on_fail: CheckOnFail = "stop"


# Reporting nodes (T45). Closed operations, like every other node: the output
# columns follow from the settings alone, never from the data.

MAX_PIVOT_INDEX = 10
MAX_PIVOT_VALUES = 50
MAX_WINDOW_PARTITION = 10
MAX_WINDOW_CALCULATIONS = 20


class PivotValue(ApiModel):
    """One value of the pivot column, spread into its own column."""

    value: Scalar | None = None
    # Name of the new column; the editor proposes one from the value.
    name: ColumnRef = ""


class PivotParams(ApiModel):
    # Columns kept as rows: one result row per distinct combination.
    index: Annotated[list[ColumnName], Field(max_length=MAX_PIVOT_INDEX)] = Field(
        default_factory=list
    )
    # The column whose values become columns. Only the listed values are used;
    # rows with any other value are left out.
    pivot_column: ColumnRef = ""
    values: Annotated[list[PivotValue], Field(max_length=MAX_PIVOT_VALUES)] = Field(
        default_factory=list
    )
    function: AggregateFunction = "sum"
    # Aggregated into each cell. Empty with ``count`` counts rows.
    value_column: ColumnRef = ""


#: Calculations over neighbouring rows (T45).
WindowFunction = Literal[
    "cumulative_sum",  # running total in order
    "previous",  # the value of the row before
    "difference",  # this value minus the one before
    "percent_change",  # change from the row before, in percent
    "rank",  # 1 for the largest (or smallest) value; ties share a rank
    "percent_of_total",  # share of the group's total, in percent
]


class WindowCalculation(ApiModel):
    function: WindowFunction = "cumulative_sum"
    column: ColumnRef = ""
    new_column: ColumnRef = ""
    # ``rank`` only: true gives the largest value rank 1.
    descending: StrictBool = True


class WindowParams(ApiModel):
    # Each group is calculated on its own; empty treats all rows as one group.
    partition_by: Annotated[list[ColumnName], Field(max_length=MAX_WINDOW_PARTITION)] = Field(
        default_factory=list
    )
    # Row order within a group, for running totals and the row before.
    order_by: Annotated[list[SortKey], Field(max_length=MAX_SORT_KEYS)] = Field(
        default_factory=list
    )
    calculations: Annotated[list[WindowCalculation], Field(max_length=MAX_WINDOW_CALCULATIONS)] = (
        Field(default_factory=list)
    )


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


class CastNode(_NodeBase):
    type: Literal["cast"]
    params: CastParams


class CleanTextNode(_NodeBase):
    type: Literal["clean_text"]
    params: CleanTextParams


class ParseDateNode(_NodeBase):
    type: Literal["parse_date"]
    params: ParseDateParams


class ComputeNode(_NodeBase):
    type: Literal["compute"]
    params: ComputeParams


class UnionNode(_NodeBase):
    type: Literal["union"]
    params: UnionParams


class CheckNode(_NodeBase):
    type: Literal["check"]
    params: CheckParams


class PivotNode(_NodeBase):
    type: Literal["pivot"]
    params: PivotParams


class WindowNode(_NodeBase):
    type: Literal["window"]
    params: WindowParams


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
    | CastNode
    | CleanTextNode
    | ParseDateNode
    | ComputeNode
    | UnionNode
    | CheckNode
    | PivotNode
    | WindowNode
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
