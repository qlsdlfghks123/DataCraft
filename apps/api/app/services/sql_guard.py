"""SQL Studio gate: decides whether a query may run and rewrites it so it can.

The text a user types is never sent to DuckDB. ``approve`` parses it with
sqlglot (DuckDB dialect), checks the *whole* syntax tree against allowlists,
binds every table to a registered dataset, and returns SQL **generated from
the checked tree**. What DuckDB executes is therefore exactly what was
checked: there is no second parse of user text that could read it differently.

Rules (fail closed - anything not listed is refused):

* One statement, and it is a ``SELECT`` (optionally ``WITH ... SELECT`` and
  ``UNION`` / ``INTERSECT`` / ``EXCEPT`` of selects).
* Every node of the tree has an allowlisted type, and carries only
  allowlisted arguments for that type. A new sqlglot feature, an unknown
  clause or a parser fallback is refused because it is not on the list.
* Functions come from a closed list. No table functions at all, so nothing
  can read a file or a URL, list settings, or run a string as SQL.
* A table is a plain name: a dataset, or a CTE of the query. No schema or
  catalog qualifier, no string or function in its place. A dataset name is
  replaced by a subquery over its ``ds_<uuidhex>`` table that selects only the
  user-visible columns, so internal names and the row index stay hidden.
* CTE names are replaced by generated ones. If this module's idea of a CTE's
  scope ever differed from DuckDB's, the stray reference would point at a
  name that does not exist instead of at a system table.
* Size limits: text length, node count, nesting depth, number of joins.
  Every join needs a condition. The outermost ``LIMIT`` is capped.

The result is checked once more with DuckDB's own parser (exactly one
``SELECT``, no parameters). Execution adds independent protection: a
read-only transaction, external access disabled, a row cap, a timeout and a
memory limit (``AnalyticsStore.run_approved_select``).
"""

from __future__ import annotations

import functools
import logging
import re
import unicodedata
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from typing import Literal

import duckdb
import sqlglot
from sqlglot import exp
from sqlglot.dialects.duckdb import DuckDB

from app.db.types import is_physical_table_name

# sqlglot logs the statement text when it falls back to a generic command.
# Query text may contain literals from the user's data, so it stays out of logs.
logging.getLogger("sqlglot").setLevel(logging.CRITICAL)

MAX_SQL_LENGTH = 20_000
MAX_NODES = 5_000
MAX_DEPTH = 150
MAX_JOINS = 10
MAX_IDENTIFIER_LENGTH = 200

DenyReason = Literal[
    "EMPTY",
    "TOO_LONG",
    "PARSE_ERROR",
    "MULTIPLE_STATEMENTS",
    "NOT_SELECT",
    "UNSUPPORTED_SYNTAX",
    "FUNCTION_NOT_ALLOWED",
    "TABLE_NOT_ALLOWED",
    "UNKNOWN_TABLE",
    "IDENTIFIER_NOT_ALLOWED",
    "TOO_COMPLEX",
]


class QueryDenied(Exception):
    """The query may not run. ``message`` is user-facing Korean; ``reason`` is stable."""

    def __init__(self, reason: DenyReason, message: str) -> None:
        super().__init__(reason)
        self.reason: DenyReason = reason
        self.message = message


@dataclass(frozen=True)
class QueryTable:
    """A dataset a query may read: its latest published version."""

    name: str
    physical_table: str
    #: User-visible columns in order (never the internal row index).
    columns: tuple[str, ...]
    dataset_id: str
    version_id: str
    version_number: int


@dataclass(frozen=True)
class ApprovedQuery:
    #: Generated from the checked tree. The only text that is ever executed.
    sql: str
    #: Datasets the query reads, in order of first use.
    tables: tuple[QueryTable, ...]
    #: Rows the caller may return. ``sql`` asks for at most one row more, so
    #: the caller can tell that the result was cut off.
    row_limit: int


# --- allowlists -------------------------------------------------------------

_BINARY = frozenset({"this", "expression"})
_UNARY = frozenset({"this"})
_NONE: frozenset[str] = frozenset()
_QUERY_MODIFIERS = frozenset({"order", "limit", "offset", "with_"})
_SET_OPERATION = frozenset({"this", "expression", "distinct"}) | _QUERY_MODIFIERS

#: Node type -> the arguments it may carry. Anything else is refused.
_STRUCTURE: dict[type[exp.Expression], frozenset[str]] = {
    exp.Select: frozenset(
        {"expressions", "from_", "joins", "where", "group", "having", "qualify", "distinct"}
    )
    | _QUERY_MODIFIERS,
    exp.Union: _SET_OPERATION,
    exp.Intersect: _SET_OPERATION,
    exp.Except: _SET_OPERATION,
    exp.With: frozenset({"expressions"}),
    exp.CTE: frozenset({"this", "alias"}),
    exp.Subquery: frozenset({"this", "alias"}),
    exp.From: _UNARY,
    exp.Join: frozenset({"this", "on", "using", "side", "kind"}),
    exp.Where: _UNARY,
    exp.Having: _UNARY,
    exp.Qualify: _UNARY,
    exp.Group: frozenset({"expressions"}),
    exp.Order: frozenset({"expressions"}),
    exp.Ordered: frozenset({"this", "desc", "nulls_first"}),
    exp.Limit: frozenset({"expression"}),
    exp.Offset: frozenset({"expression"}),
    exp.Distinct: frozenset({"expressions"}),
    exp.Table: frozenset({"this", "alias"}),
    exp.TableAlias: frozenset({"this", "columns"}),
    exp.Alias: frozenset({"this", "alias"}),
    exp.Column: frozenset({"this", "table"}),
    exp.Identifier: frozenset({"this", "quoted"}),
    exp.Star: _NONE,
    exp.Literal: frozenset({"this", "is_string"}),
    exp.Boolean: _UNARY,
    exp.Null: _NONE,
    exp.Paren: _UNARY,
    exp.Var: _UNARY,
    # Operators and predicates.
    exp.Add: _BINARY,
    exp.Sub: _BINARY,
    exp.Mul: _BINARY,
    exp.Div: _BINARY | {"typed", "safe"},
    exp.IntDiv: _BINARY,
    exp.Mod: _BINARY,
    exp.Neg: _UNARY,
    exp.DPipe: _BINARY | {"safe"},
    exp.EQ: _BINARY,
    exp.NEQ: _BINARY,
    exp.GT: _BINARY,
    exp.GTE: _BINARY,
    exp.LT: _BINARY,
    exp.LTE: _BINARY,
    exp.NullSafeEQ: _BINARY,
    exp.NullSafeNEQ: _BINARY,
    exp.And: _BINARY,
    exp.Or: _BINARY,
    exp.Not: _UNARY,
    exp.Is: _BINARY,
    exp.In: frozenset({"this", "expressions", "query"}),
    exp.Between: frozenset({"this", "low", "high"}),
    exp.Like: _BINARY | {"negate"},
    exp.ILike: _BINARY | {"negate"},
    exp.Escape: _BINARY,
    exp.Exists: _UNARY,
    exp.Any: _UNARY,
    exp.Case: frozenset({"this", "ifs", "default"}),
    exp.If: frozenset({"this", "true", "false"}),
    exp.Cast: frozenset({"this", "to"}),
    exp.TryCast: frozenset({"this", "to", "safe"}),
    exp.DataType: frozenset({"this", "expressions"}),
    exp.DataTypeParam: _UNARY,
    exp.Window: frozenset({"this", "partition_by", "order", "spec", "over"}),
    exp.WindowSpec: frozenset({"kind", "start", "start_side", "end", "end_side"}),
}

#: The closed list of functions, as sqlglot represents them. Deliberately
#: absent: anything that reads files or settings, table functions, lambdas and
#: list/struct functions, sequences, and functions whose result changes from
#: one run to the next (now, random, uuid).
_FUNCTIONS: dict[type[exp.Expression], frozenset[str]] = {
    # Aggregates.
    exp.Count: frozenset({"this", "big_int"}),
    exp.CountIf: _UNARY,
    exp.Sum: _UNARY,
    exp.Avg: _UNARY,
    exp.Min: _UNARY,
    exp.Max: _UNARY,
    exp.Median: _UNARY,
    exp.Stddev: _UNARY,
    exp.StddevPop: _UNARY,
    exp.StddevSamp: _UNARY,
    exp.Variance: _UNARY,
    exp.VariancePop: _UNARY,
    exp.AnyValue: _UNARY,
    # sqlglot wraps the argument of any_value in this marker for DuckDB.
    exp.IgnoreNulls: _UNARY,
    exp.LogicalAnd: _UNARY,
    exp.LogicalOr: _UNARY,
    exp.GroupConcat: frozenset({"this", "separator"}),
    # Window functions.
    exp.RowNumber: _NONE,
    exp.Rank: _NONE,
    exp.DenseRank: _NONE,
    exp.Ntile: _UNARY,
    exp.Lag: frozenset({"this", "offset", "default"}),
    exp.Lead: frozenset({"this", "offset", "default"}),
    exp.FirstValue: _UNARY,
    exp.LastValue: _UNARY,
    # Conditionals.
    exp.Coalesce: frozenset({"this", "expressions"}),
    exp.Nullif: _BINARY,
    exp.Greatest: frozenset({"this", "expressions", "ignore_nulls"}),
    exp.Least: frozenset({"this", "expressions", "ignore_nulls"}),
    # Numbers.
    exp.Abs: _UNARY,
    exp.Round: frozenset({"this", "decimals"}),
    exp.Floor: _UNARY,
    exp.Ceil: _UNARY,
    exp.Sqrt: _UNARY,
    exp.Pow: _BINARY,
    exp.Ln: _UNARY,
    exp.Log: _BINARY,
    exp.Exp: _UNARY,
    exp.Sign: _UNARY,
    # Text.
    exp.Lower: _UNARY,
    exp.Upper: _UNARY,
    exp.Length: _UNARY,
    exp.Substring: frozenset({"this", "start", "length"}),
    exp.Trim: frozenset({"this", "position"}),
    exp.Replace: frozenset({"this", "expression", "replacement"}),
    exp.Concat: frozenset({"expressions", "coalesce", "safe"}),
    exp.ConcatWs: frozenset({"expressions", "coalesce", "safe"}),
    exp.Left: _BINARY,
    exp.Right: _BINARY,
    exp.StrPosition: frozenset({"this", "substr"}),
    exp.StartsWith: _BINARY,
    exp.EndsWith: _BINARY,
    exp.Contains: _BINARY,
    exp.Reverse: _UNARY,
    # Dates and times.
    exp.Extract: _BINARY,
    exp.TimestampTrunc: frozenset({"this", "unit"}),
    exp.TimeToStr: frozenset({"this", "format"}),
    exp.DateDiff: frozenset({"this", "expression", "unit", "date_part_boundary"}),
    exp.Year: _UNARY,
    exp.Quarter: _UNARY,
    exp.Month: _UNARY,
    exp.Week: _UNARY,
    exp.Day: _UNARY,
    exp.DayOfWeek: _UNARY,
    exp.Hour: _UNARY,
    exp.Minute: _UNARY,
    exp.Second: _UNARY,
}

#: Functions sqlglot has no node type for, by lower-case name.
_NAMED_FUNCTIONS = frozenset({"date_part"})

_ALLOWED: dict[type[exp.Expression], frozenset[str]] = {
    **_STRUCTURE,
    **_FUNCTIONS,
    exp.Anonymous: frozenset({"this", "expressions"}),
}

_CAST_TYPES = frozenset(
    {
        exp.DataType.Type.TINYINT,
        exp.DataType.Type.SMALLINT,
        exp.DataType.Type.INT,
        exp.DataType.Type.BIGINT,
        exp.DataType.Type.FLOAT,
        exp.DataType.Type.DOUBLE,
        exp.DataType.Type.DECIMAL,
        exp.DataType.Type.VARCHAR,
        exp.DataType.Type.TEXT,
        exp.DataType.Type.BOOLEAN,
        exp.DataType.Type.DATE,
        exp.DataType.Type.TIMESTAMP,
        # How sqlglot names DuckDB's plain TIMESTAMP (without time zone).
        exp.DataType.Type.TIMESTAMPNTZ,
        exp.DataType.Type.TIME,
    }
)
_DATE_UNITS = frozenset(
    {
        "YEAR",
        "QUARTER",
        "MONTH",
        "WEEK",
        "DAY",
        "DAYOFWEEK",
        "DOW",
        "DAYOFYEAR",
        "DOY",
        "HOUR",
        "MINUTE",
        "SECOND",
        "MILLISECOND",
        "MICROSECOND",
        "EPOCH",
    }
)
#: Node types that may hold a unit such as YEAR as a bare word.
_UNIT_PARENTS = (exp.Extract, exp.TimestampTrunc, exp.DateDiff)
_JOIN_SIDES = frozenset({"", "LEFT", "RIGHT", "FULL"})
_JOIN_KINDS = frozenset({"", "INNER", "OUTER"})
_WINDOW_KINDS = frozenset({"", "ROWS", "RANGE"})
_ROOT_TYPES = (exp.Select, exp.Union, exp.Intersect, exp.Except)

_CTE_PREFIX = "dc_cte_"
_RESERVED_NAME_RE = re.compile(r"^dc_cte_\d+$", re.IGNORECASE)
_INTEGER_RE = re.compile(r"^\d{1,18}$")


def _unsupported(what: str) -> QueryDenied:
    return QueryDenied(
        "UNSUPPORTED_SYNTAX",
        f"지원하지 않는 SQL 구문입니다: {what}. SELECT 문에서 조회에 필요한 구문만 쓸 수 있습니다.",
    )


def _is_set(value: object) -> bool:
    return value is not None and value is not False and value != [] and value != ""


def _normalize(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


# --- checks on single nodes -------------------------------------------------


def _check_identifier(node: exp.Identifier) -> None:
    name = node.this
    if (
        not isinstance(name, str)
        or not name
        or len(name) > MAX_IDENTIFIER_LENGTH
        or any(unicodedata.category(ch) in {"Cc", "Cs", "Cn"} for ch in name)
    ):
        raise QueryDenied("IDENTIFIER_NOT_ALLOWED", "사용할 수 없는 이름이 들어 있습니다.")
    # Internal names are never reachable from a query, whatever else goes wrong.
    if (
        is_physical_table_name(name.lower())
        or name.startswith("__")
        or _RESERVED_NAME_RE.match(name)
    ):
        raise QueryDenied(
            "IDENTIFIER_NOT_ALLOWED",
            f"‘{name}’은(는) 앱 내부에서 쓰는 이름이라 쿼리에 쓸 수 없습니다.",
        )


def _check_table(node: exp.Table) -> None:
    # ``FROM 'file.csv'`` and ``FROM "file.csv"`` also parse as a table with an
    # identifier; they are refused later because no dataset has that name.
    if not isinstance(node.this, exp.Identifier):
        raise QueryDenied(
            "TABLE_NOT_ALLOWED",
            "FROM 뒤에는 데이터셋 이름만 쓸 수 있습니다. "
            "파일이나 함수로 데이터를 읽을 수 없습니다.",
        )


def _check_join(node: exp.Join) -> None:
    side = str(node.args.get("side") or "").upper()
    kind = str(node.args.get("kind") or "").upper()
    if side not in _JOIN_SIDES or kind not in _JOIN_KINDS:
        raise _unsupported(f"{side} {kind} JOIN".strip())
    if not (_is_set(node.args.get("on")) or _is_set(node.args.get("using"))):
        raise QueryDenied(
            "UNSUPPORTED_SYNTAX",
            "조건 없는 결합(쉼표 결합, CROSS JOIN)은 쓸 수 없습니다. "
            "JOIN ... ON 또는 USING으로 결합 조건을 지정해 주세요.",
        )
    if not isinstance(node.this, exp.Table | exp.Subquery):
        raise _unsupported("JOIN 대상")


def _check_row_count(node: exp.Limit | exp.Offset) -> None:
    value = node.expression
    if not (
        isinstance(value, exp.Literal)
        and not value.is_string
        and _INTEGER_RE.match(str(value.this))
    ):
        raise QueryDenied(
            "UNSUPPORTED_SYNTAX", "LIMIT과 OFFSET에는 0 이상의 정수만 쓸 수 있습니다."
        )


def _check_data_type(node: exp.DataType) -> None:
    kind = node.this
    if kind not in _CAST_TYPES:
        raise _unsupported("이 자료형으로의 변환")
    params = node.expressions
    if not params:
        return
    numeric = all(
        isinstance(param, exp.DataTypeParam)
        and isinstance(param.this, exp.Literal)
        and not param.this.is_string
        and _INTEGER_RE.match(str(param.this.this))
        for param in params
    )
    if kind != exp.DataType.Type.DECIMAL or len(params) > 2 or not numeric:
        raise _unsupported("자료형의 매개변수")


def _check_var(node: exp.Var) -> None:
    # A bare word is only a unit of a date function (YEAR, MONTH ...). This also
    # refuses ORDER BY ALL and the like.
    if not isinstance(node.parent, _UNIT_PARENTS) or str(node.this).upper() not in _DATE_UNITS:
        raise _unsupported(str(node.this))


def _check_anonymous(node: exp.Anonymous) -> None:
    name = str(node.this).lower()
    if name not in _NAMED_FUNCTIONS:
        raise QueryDenied("FUNCTION_NOT_ALLOWED", f"‘{name}’ 함수는 SQL Studio에서 쓸 수 없습니다.")


def _check_window_spec(node: exp.WindowSpec) -> None:
    if str(node.args.get("kind") or "").upper() not in _WINDOW_KINDS:
        raise _unsupported("윈도 프레임")


def _check_with(node: exp.With) -> None:
    names = [_normalize(cte.alias) for cte in node.expressions]
    if len(set(names)) != len(names):
        raise QueryDenied("UNSUPPORTED_SYNTAX", "WITH 절에 같은 이름을 두 번 쓸 수 없습니다.")


def _check_cte(node: exp.CTE) -> None:
    if not isinstance(node.this, _ROOT_TYPES):
        raise _unsupported("WITH 절의 내용")


_NODE_CHECKS: dict[type[exp.Expression], Callable[..., None]] = {
    exp.Identifier: _check_identifier,
    exp.Table: _check_table,
    exp.Join: _check_join,
    exp.Limit: _check_row_count,
    exp.Offset: _check_row_count,
    exp.DataType: _check_data_type,
    exp.Var: _check_var,
    exp.Anonymous: _check_anonymous,
    exp.WindowSpec: _check_window_spec,
    exp.With: _check_with,
    exp.CTE: _check_cte,
}


def _check_tree(root: exp.Expression) -> None:
    """Every node must be of an allowed type and carry only allowed arguments."""
    nodes = joins = 0
    stack: list[tuple[exp.Expression, int]] = [(root, 1)]
    while stack:
        node, depth = stack.pop()
        nodes += 1
        if nodes > MAX_NODES or depth > MAX_DEPTH:
            raise QueryDenied(
                "TOO_COMPLEX", "쿼리가 너무 복잡합니다. 더 단순하게 나누어 실행해 주세요."
            )
        # Exact type, never isinstance: a subclass is a different construct.
        allowed = _ALLOWED.get(type(node))
        if allowed is None:
            if isinstance(node, exp.Func):
                raise QueryDenied(
                    "FUNCTION_NOT_ALLOWED",
                    f"‘{node.sql_name().lower()}’ 함수는 SQL Studio에서 쓸 수 없습니다.",
                )
            raise _unsupported(type(node).__name__)
        for key, value in node.args.items():
            if key not in allowed and _is_set(value):
                raise _unsupported(f"{type(node).__name__}의 {key}")
        check = _NODE_CHECKS.get(type(node))
        if check is not None:
            check(node)
        if isinstance(node, exp.Join):
            joins += 1
            if joins > MAX_JOINS:
                raise QueryDenied(
                    "TOO_COMPLEX", f"JOIN은 한 쿼리에 {MAX_JOINS}개까지 쓸 수 있습니다."
                )
        stack.extend((child, depth + 1) for child in node.iter_expressions())


# --- binding tables ---------------------------------------------------------


class _Binder:
    """Replaces dataset names by subqueries and CTE names by generated names."""

    def __init__(self, catalog: Mapping[str, QueryTable]) -> None:
        self._exact = {unicodedata.normalize("NFC", name): table for name, table in catalog.items()}
        self._folded: dict[str, list[QueryTable]] = {}
        for name, table in catalog.items():
            self._folded.setdefault(_normalize(name), []).append(table)
        self.used: dict[str, QueryTable] = {}
        self.cte_names: set[str] = set()

    def bind(self, node: exp.Expression, scope: Mapping[str, str]) -> None:
        """``scope`` maps the CTE names visible at ``node`` to their generated names."""
        with_ = node.args.get("with_")
        if isinstance(with_, exp.With):
            inner = dict(scope)
            for cte in with_.expressions:
                # A CTE sees the ones before it, not itself and not later ones.
                self.bind(cte.this, inner)
                generated = f"{_CTE_PREFIX}{len(self.cte_names) + 1}"
                self.cte_names.add(generated)
                inner[_normalize(cte.alias)] = generated
                cte.args["alias"].set("this", exp.to_identifier(generated, quoted=True))
            scope = inner
        for key, value in list(node.args.items()):
            if key == "with_":
                continue
            for child in value if isinstance(value, list) else [value]:
                if isinstance(child, exp.Table):
                    self._bind_table(child, scope)
                elif isinstance(child, exp.Expression):
                    self.bind(child, scope)

    def _bind_table(self, node: exp.Table, scope: Mapping[str, str]) -> None:
        name = node.name
        alias = node.args.get("alias")
        if not isinstance(alias, exp.TableAlias):
            # Keep the name the user wrote usable as a qualifier (orders.qty).
            alias = exp.TableAlias(this=exp.to_identifier(name, quoted=True))
        generated = scope.get(_normalize(name))
        if generated is not None:
            node.set("this", exp.to_identifier(generated, quoted=True))
            node.set("alias", alias)
            return
        table = self._dataset(name)
        self.used.setdefault(table.physical_table, table)
        visible = exp.select(*(exp.column(column, quoted=True) for column in table.columns)).from_(
            exp.Table(this=exp.to_identifier(table.physical_table, quoted=True))
        )
        node.replace(exp.Subquery(this=visible, alias=alias))

    def _dataset(self, name: str) -> QueryTable:
        exact = self._exact.get(unicodedata.normalize("NFC", name))
        if exact is not None:
            return exact
        candidates = self._folded.get(_normalize(name), [])
        if len(candidates) == 1:
            return candidates[0]
        if candidates:
            raise QueryDenied(
                "UNKNOWN_TABLE",
                f"‘{name}’에 해당하는 데이터셋이 여러 개입니다. 대소문자까지 정확한 이름을 "
                "큰따옴표로 감싸 써 주세요.",
            )
        raise QueryDenied(
            "UNKNOWN_TABLE",
            f"‘{name}’ 데이터셋을 찾을 수 없습니다. FROM 뒤에는 데이터셋 이름을 쓰고, "
            "이름에 공백이나 특수문자가 있으면 큰따옴표로 감싸 주세요.",
        )


def _check_bound_tables(root: exp.Expression, binder: _Binder) -> None:
    """After binding, a table is one of ours or a generated CTE name - nothing else."""
    permitted = set(binder.used) | binder.cte_names
    for table in root.find_all(exp.Table):
        qualified = _is_set(table.args.get("db")) or _is_set(table.args.get("catalog"))
        if qualified or table.name not in permitted:
            raise QueryDenied("TABLE_NOT_ALLOWED", "허용되지 않은 테이블 참조가 있습니다.")


def _cap_rows(root: exp.Expression, max_rows: int) -> None:
    """Make the outermost LIMIT at most ``max_rows + 1`` (one extra row shows truncation)."""
    ceiling = max_rows + 1
    limit = root.args.get("limit")
    if isinstance(limit, exp.Limit):
        ceiling = min(ceiling, int(str(limit.expression.this)))
    root.set("limit", exp.Limit(expression=exp.Literal.number(ceiling)))


def _confirm_single_select(sql: str) -> None:
    """Second opinion from DuckDB's own parser on the generated text."""
    try:
        statements = duckdb.extract_statements(sql)
    except duckdb.Error as exc:
        raise QueryDenied(
            "PARSE_ERROR", "쿼리를 해석할 수 없습니다. 문법을 확인해 주세요."
        ) from exc
    if (
        len(statements) != 1
        or statements[0].type != duckdb.StatementType.SELECT
        or statements[0].named_parameters
    ):
        raise QueryDenied("NOT_SELECT", "SELECT 문 하나만 실행할 수 있습니다.")


def approve(sql: str, catalog: Mapping[str, QueryTable], *, max_rows: int) -> ApprovedQuery:
    """Check ``sql`` and return the query to execute, or raise ``QueryDenied``.

    ``catalog`` maps dataset names to the tables a query may read.
    """
    if max_rows < 1:
        raise ValueError("max_rows must be positive")
    if not sql.strip():
        raise QueryDenied("EMPTY", "실행할 SQL을 입력해 주세요.")
    if len(sql) > MAX_SQL_LENGTH or "\x00" in sql:
        raise QueryDenied(
            "TOO_LONG", f"SQL이 너무 깁니다. {MAX_SQL_LENGTH:,}자까지 입력할 수 있습니다."
        )

    try:
        statements = [s for s in sqlglot.parse(sql, read="duckdb") if s is not None]
    except Exception as exc:
        # Any failure of the parser is a refusal, including ones it did not plan for.
        raise QueryDenied(
            "PARSE_ERROR", "쿼리를 해석할 수 없습니다. 문법을 확인해 주세요."
        ) from exc
    if not statements:
        raise QueryDenied("EMPTY", "실행할 SQL을 입력해 주세요.")
    if len(statements) != 1:
        raise QueryDenied("MULTIPLE_STATEMENTS", "한 번에 SQL 문 하나만 실행할 수 있습니다.")
    root = statements[0]
    if not isinstance(root, _ROOT_TYPES):
        raise QueryDenied(
            "NOT_SELECT",
            "SELECT 문만 실행할 수 있습니다. 데이터를 바꾸거나 설정을 바꾸는 문은 쓸 수 없습니다.",
        )

    try:
        _check_tree(root)
        binder = _Binder(catalog)
        binder.bind(root, {})
        _check_bound_tables(root, binder)
        _cap_rows(root, max_rows)
        generated = root.sql(dialect="duckdb", comments=False, identify=True)
    except QueryDenied:
        raise
    except Exception as exc:
        raise _unsupported("해석할 수 없는 구문") from exc
    _confirm_single_select(generated)
    return ApprovedQuery(sql=generated, tables=tuple(binder.used.values()), row_limit=max_rows)


# --- the allowlist described, for the AI assistant's instructions ---------------

#: Argument lists tried on each candidate name by ``allowed_function_names``.
_PROBE_CALLS = ("(1)", "(1, 2)", "()", "('day', 1)", "('day', 1, 2)")
_PLAIN_NAME_RE = re.compile(r"^[A-Z][A-Z0-9_]*$")


def _is_allowed_call(node: exp.Expression) -> bool:
    if type(node) is exp.Anonymous:
        return str(node.this).lower() in _NAMED_FUNCTIONS
    return type(node) in _FUNCTIONS


def _accepts_call(name: str, call: str) -> bool:
    """Whether the gate accepts ``SELECT <name><call>`` and the SQL it writes keeps ``name``."""
    try:
        root = sqlglot.parse_one(f"SELECT {name}{call}", read="duckdb")
        if not isinstance(root, exp.Select) or len(root.expressions) != 1:
            return False
        node: exp.Expression = root.expressions[0]
        if not _is_allowed_call(node):
            return False
        _check_tree(root)
        written = node.sql(dialect="duckdb")
    except Exception:
        # A refusal, or a parser error for this argument list: not accepted this way.
        return False
    return written.upper().startswith(f"{name}(")


@functools.cache
def allowed_function_names() -> tuple[str, ...]:
    """Every function a query may call, upper case and sorted.

    Derived from the allowlist, not written by hand: each name the DuckDB
    dialect knows is tried, and it is listed when the gate accepts a call of
    it as one of ``_FUNCTIONS`` / ``_NAMED_FUNCTIONS`` and the SQL generated
    from the checked tree keeps that name. Each function therefore appears
    under the DuckDB spelling the gate itself writes; aliases it also accepts
    (``IFNULL``, ``SUBSTR`` ...) are not listed.
    """
    parser = DuckDB.Parser
    candidates = {
        *parser.FUNCTIONS,
        *parser.FUNCTION_PARSERS,
        *(name.upper() for name in _NAMED_FUNCTIONS),
    }
    return tuple(
        sorted(
            name
            for name in candidates
            if _PLAIN_NAME_RE.match(name)
            and any(_accepts_call(name, call) for call in _PROBE_CALLS)
        )
    )


@functools.cache
def allowed_cast_types() -> tuple[str, ...]:
    """Types a value may be converted to (``CAST``, ``TRY_CAST``, ``::``), as DuckDB writes them."""
    return tuple(sorted({exp.DataType.build(kind).sql(dialect="duckdb") for kind in _CAST_TYPES}))


def referenced_datasets(sql: str, names: Iterable[str]) -> frozenset[str]:
    """The names among ``names`` that ``sql`` uses as a table, matched as ``approve`` does.

    Only parses: nothing is checked or bound, so a query the gate refuses still
    tells which datasets it is about. Text that does not parse references none.
    A CTE that shadows a dataset name counts as a reference to that dataset.
    """
    if not sql.strip() or len(sql) > MAX_SQL_LENGTH or "\x00" in sql:
        return frozenset()
    try:
        statements = [s for s in sqlglot.parse(sql, read="duckdb") if s is not None]
    except Exception:
        return frozenset()
    # Exact (NFC) match first, then a case-insensitive match that is unique.
    exact = {unicodedata.normalize("NFC", name): name for name in names}
    folded: dict[str, list[str]] = {}
    for name in exact.values():
        folded.setdefault(_normalize(name), []).append(name)
    found: set[str] = set()
    for statement in statements:
        for table in statement.find_all(exp.Table):
            match = exact.get(unicodedata.normalize("NFC", table.name))
            if match is None:
                candidates = folded.get(_normalize(table.name), [])
                match = candidates[0] if len(candidates) == 1 else None
            if match is not None:
                found.add(match)
    return frozenset(found)
