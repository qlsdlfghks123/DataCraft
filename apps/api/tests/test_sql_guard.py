"""SQL gate: what is approved, what is refused, and what the approved text looks like."""

from __future__ import annotations

import re
from typing import Any

import duckdb
import pytest
import sqlglot
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from sqlglot import exp

from app.services import sql_guard
from app.services.sql_guard import (
    MAX_JOINS,
    MAX_SQL_LENGTH,
    ApprovedQuery,
    QueryDenied,
    QueryTable,
    approve,
)
from tests.sql_corpus import (
    CORPUS,
    FORBIDDEN_FUNCTIONS,
    FORBIDDEN_SOURCES,
    MULTIPLE,
    NOT_A_SELECT,
    PHYSICAL,
)


def table(name: str, number: int, *columns: str) -> QueryTable:
    return QueryTable(
        name=name,
        physical_table=f"ds_{number:032x}",
        columns=columns,
        dataset_id=f"dataset-{number}",
        version_id=f"version-{number}",
        version_number=1,
    )


ORDERS = table("orders", 1, "order_id", "product_id", "qty")
PRODUCTS = table("products", 2, "product_id", "name", "price")
DETAIL = table("주문 상세", 3, "주문번호", "금액")
CATALOG = {item.name: item for item in (ORDERS, PRODUCTS, DETAIL)}
PHYSICAL_NAMES = {item.physical_table for item in CATALOG.values()}

#: Queries the gate must accept. ``tests/test_sql_execution.py`` runs them all.
ALLOWED: list[tuple[str, str]] = [
    ("star", "SELECT * FROM orders"),
    ("columns-where", "SELECT order_id, qty FROM orders WHERE qty > 1 AND product_id IS NOT NULL"),
    ("order-limit", "SELECT order_id FROM orders ORDER BY qty DESC, order_id LIMIT 2 OFFSET 1"),
    (
        "aggregate",
        "SELECT product_id, count(*) AS n, sum(qty) AS total, avg(qty) AS mean, min(qty), "
        "max(qty) FROM orders GROUP BY product_id HAVING count(*) >= 1 ORDER BY product_id",
    ),
    (
        "more-aggregates",
        "SELECT count(DISTINCT product_id), median(qty), stddev(qty), stddev_pop(qty), "
        "variance(qty), var_pop(qty), any_value(qty) IS NOT NULL, count_if(qty > 1), "
        "bool_and(qty > 0), bool_or(qty > 4), string_agg(CAST(qty AS VARCHAR), ',') IS NOT NULL "
        "FROM orders",
    ),
    (
        "join",
        "SELECT o.order_id, p.name, o.qty * p.price AS amount FROM orders AS o "
        "JOIN products AS p ON o.product_id = p.product_id ORDER BY o.order_id",
    ),
    (
        "outer-joins",
        "SELECT o.order_id, p.name FROM orders o LEFT JOIN products p USING (product_id) "
        "ORDER BY o.order_id",
    ),
    (
        "full-and-right-join",
        "SELECT o.order_id, p.name FROM orders o FULL OUTER JOIN products p "
        "ON o.product_id = p.product_id RIGHT JOIN products q ON q.product_id = p.product_id "
        "ORDER BY 1, 2",
    ),
    ("qualified-by-dataset-name", "SELECT orders.qty FROM orders ORDER BY orders.order_id"),
    (
        "self-join",
        "SELECT a.order_id, b.order_id FROM orders a JOIN orders b ON a.qty < b.qty ORDER BY 1, 2",
    ),
    (
        "cte",
        "WITH big AS (SELECT * FROM orders WHERE qty >= 2), named(pid, label) AS "
        "(SELECT product_id, name FROM products) SELECT big.order_id, named.label FROM big "
        "JOIN named ON named.pid = big.product_id ORDER BY big.order_id",
    ),
    (
        "cte-chain",
        "WITH a AS (SELECT qty FROM orders), b AS (SELECT qty * 2 AS d FROM a), "
        "c AS (SELECT sum(d) AS s FROM b) SELECT s FROM c",
    ),
    (
        "cte-shadows-dataset",
        "WITH orders AS (SELECT 42 AS answer) SELECT answer FROM orders",
    ),
    (
        "subqueries",
        "SELECT order_id, (SELECT max(price) FROM products) AS top FROM orders "
        "WHERE product_id IN (SELECT product_id FROM products WHERE price >= 500) "
        "AND EXISTS (SELECT 1 FROM products p WHERE p.product_id = orders.product_id) "
        "ORDER BY order_id",
    ),
    (
        "derived-table",
        "SELECT s.x FROM (SELECT qty AS x FROM orders) AS s WHERE s.x > 1 ORDER BY 1",
    ),
    (
        "derived-table-columns",
        "SELECT a + b FROM (SELECT qty, order_id FROM orders) AS s (a, b) ORDER BY 1",
    ),
    (
        "set-operations",
        "SELECT product_id FROM orders UNION SELECT product_id FROM products "
        "EXCEPT SELECT 40 ORDER BY 1",
    ),
    (
        "union-all-intersect",
        "(SELECT product_id FROM orders) UNION ALL (SELECT product_id FROM products) "
        "INTERSECT SELECT product_id FROM products ORDER BY 1",
    ),
    ("distinct", "SELECT DISTINCT product_id FROM orders ORDER BY product_id NULLS FIRST"),
    (
        "window",
        "SELECT order_id, row_number() OVER (PARTITION BY product_id ORDER BY qty DESC) AS r, "
        "rank() OVER (ORDER BY qty), dense_rank() OVER (ORDER BY qty), "
        "sum(qty) OVER (ORDER BY order_id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW), "
        "lag(qty, 1) OVER (ORDER BY order_id), lead(qty) OVER (ORDER BY order_id), "
        "first_value(qty) OVER (ORDER BY order_id), last_value(qty) OVER (ORDER BY order_id), "
        "ntile(2) OVER (ORDER BY order_id) FROM orders ORDER BY order_id",
    ),
    (
        "qualify",
        "SELECT order_id FROM orders QUALIFY row_number() OVER "
        "(PARTITION BY product_id ORDER BY qty DESC) = 1 ORDER BY order_id",
    ),
    (
        "case-and-nulls",
        "SELECT CASE WHEN qty > 2 THEN 'many' WHEN qty = 2 THEN 'two' ELSE 'few' END, "
        "CASE product_id WHEN 10 THEN 'ten' END, coalesce(product_id, 0), nullif(qty, 1), "
        "ifnull(product_id, -1), if(qty > 1, 'a', 'b'), greatest(qty, 3), least(qty, 3) "
        "FROM orders ORDER BY order_id",
    ),
    (
        "numbers",
        "SELECT round(price / 3.0, 2), round(price / 3.0), abs(-price), floor(price / 7.0), "
        "ceil(price / 7.0), sqrt(price), power(price, 2), ln(price), log10(price), log2(price), "
        "exp(1), sign(-price), price % 7, mod(price, 7), price // 7, -price, price + 1 - 2 * 3 "
        "FROM products ORDER BY product_id",
    ),
    (
        "text",
        "SELECT lower(name), upper(name), length(name), substring(name, 1, 1), substr(name, 2), "
        "trim('  x '), ltrim('  x'), rtrim('x  '), replace(name, '펜', 'pen'), "
        "concat(name, '!'), name || '?', left(name, 1), right(name, 1), strpos(name, '책'), "
        "starts_with(name, '공'), ends_with(name, '책'), contains(name, '펜'), reverse(name), "
        "concat_ws('-', name, 'x') FROM products ORDER BY product_id",
    ),
    (
        "predicates",
        "SELECT name FROM products WHERE name LIKE '공%' OR name NOT ILIKE '%Z%' "
        "AND price BETWEEN 100 AND 2000 AND product_id NOT IN (99, 98) AND price <> 1 "
        "AND price != 2 AND price >= 1 AND price <= 99999 AND NOT (price < 0) "
        "AND name IS DISTINCT FROM 'x' AND name LIKE '%!%%' ESCAPE '!' IS NOT NULL "
        "ORDER BY product_id",
    ),
    (
        "any-subquery",
        "SELECT order_id FROM orders WHERE product_id = ANY (SELECT product_id FROM products) "
        "ORDER BY order_id",
    ),
    (
        "casts",
        "SELECT CAST(qty AS VARCHAR), qty::DOUBLE, TRY_CAST('x' AS INTEGER), "
        "CAST(qty AS DECIMAL(10, 2)), CAST(qty AS BIGINT), CAST('2026-03-04' AS DATE), "
        "CAST('2026-03-04 05:06:07' AS TIMESTAMP), CAST(qty AS BOOLEAN), "
        "CAST('05:06:07' AS TIME), CAST(qty AS SMALLINT), CAST(qty AS FLOAT) "
        "FROM orders ORDER BY order_id",
    ),
    (
        "dates",
        "SELECT date_trunc('month', d), strftime(d, '%Y-%m'), extract(year FROM d), year(d), "
        "quarter(d), month(d), week(d), day(d), dayofweek(d), hour(d), minute(d), second(d), "
        "date_part('doy', d), date_diff('day', d, CAST('2026-12-31' AS TIMESTAMP)) "
        "FROM (SELECT CAST('2026-03-04 05:06:07' AS TIMESTAMP) AS d FROM orders) AS t",
    ),
    (
        "literals",
        "SELECT TRUE, FALSE, NULL, 1.5, 'it''s', 1e3, 'back\\slash', '세미;콜론', '-- no' "
        "FROM orders LIMIT 1",
    ),
    ("no-from", "SELECT 1 + 1 AS two, 'x' AS s"),
    # Two DuckDB spellings that look unusual but are ordinary reads: TABLE t is
    # SELECT * FROM t, and @ is the absolute-value operator (not a variable).
    ("table-statement", "TABLE products"),
    ("abs-operator", "SELECT @(qty - 3) FROM orders ORDER BY order_id"),
    ("from-first", "FROM orders SELECT order_id ORDER BY order_id"),
    ("korean-names", 'SELECT "주문번호", "금액" AS "합계 금액" FROM "주문 상세" ORDER BY 1'),
    ("case-insensitive-dataset", "SELECT count(*) FROM ORDERS"),
    ("comments", "SELECT order_id /* inline */ FROM orders -- trailing\nORDER BY order_id"),
    ("trailing-semicolon", "SELECT order_id FROM orders ORDER BY order_id;"),
    ("boolean-join-condition", "SELECT count(*) FROM orders o JOIN products p ON TRUE"),
]
ALLOWED_SQL = dict(ALLOWED)


def tables_in(sql: str) -> set[str]:
    return {node.name for node in sqlglot.parse_one(sql, read="duckdb").find_all(exp.Table)}


def reason_of(sql: str, catalog: dict[str, QueryTable] | None = None) -> str:
    with pytest.raises(QueryDenied) as denied:
        approve(sql, CATALOG if catalog is None else catalog, max_rows=100)
    assert denied.value.message
    return denied.value.reason


# --- approved ---------------------------------------------------------------


@pytest.mark.parametrize("label", list(ALLOWED_SQL))
def test_supported_queries_are_approved_and_only_read_approved_tables(label: str) -> None:
    approved = approve(ALLOWED_SQL[label], CATALOG, max_rows=100)

    assert isinstance(approved, ApprovedQuery)
    # DuckDB's own parser agrees: one statement, a SELECT, no parameters.
    (statement,) = duckdb.extract_statements(approved.sql)
    assert statement.type == duckdb.StatementType.SELECT
    assert not statement.named_parameters
    # Every table in the text that will run is one of ours or a generated CTE.
    used = {item.physical_table for item in approved.tables}
    generated = {name for name in tables_in(approved.sql) if re.fullmatch(r"dc_cte_\d+", name)}
    assert tables_in(approved.sql) == used | generated
    assert used <= PHYSICAL_NAMES
    assert "__row_index" not in approved.sql
    assert approved.row_limit == 100


def test_a_dataset_becomes_a_subquery_over_its_visible_columns() -> None:
    approved = approve("SELECT * FROM orders", CATALOG, max_rows=10)

    assert approved.sql == (
        'SELECT * FROM (SELECT "order_id", "product_id", "qty" FROM '
        f'"{ORDERS.physical_table}") AS "orders" LIMIT 11'
    )
    assert approved.tables == (ORDERS,)


def test_tables_are_reported_once_in_order_of_first_use() -> None:
    approved = approve(
        "SELECT * FROM products p JOIN orders o USING (product_id) JOIN products q "
        "ON q.product_id = o.product_id",
        CATALOG,
        max_rows=10,
    )

    assert approved.tables == (PRODUCTS, ORDERS)


def test_cte_names_are_replaced_and_the_user_name_stays_usable() -> None:
    approved = approve(
        "WITH t AS (SELECT qty FROM orders) SELECT t.qty FROM t", CATALOG, max_rows=10
    )

    assert approved.sql == (
        'WITH "dc_cte_1" AS (SELECT "qty" FROM (SELECT "order_id", "product_id", "qty" FROM '
        f'"{ORDERS.physical_table}") AS "orders") '
        'SELECT "t"."qty" FROM "dc_cte_1" AS "t" LIMIT 11'
    )


def test_a_cte_shadows_a_dataset_of_the_same_name() -> None:
    approved = approve(ALLOWED_SQL["cte-shadows-dataset"], CATALOG, max_rows=10)

    assert approved.tables == ()
    assert ORDERS.physical_table not in approved.sql


def test_a_cte_is_not_visible_outside_the_query_that_defines_it() -> None:
    # Inside the subquery "products" is the CTE; outside it is the dataset.
    approved = approve(
        "SELECT * FROM (WITH products AS (SELECT 1 AS x) SELECT x FROM products) AS s "
        "JOIN products ON products.product_id = s.x",
        CATALOG,
        max_rows=10,
    )

    assert approved.tables == (PRODUCTS,)
    assert approved.sql.count('"dc_cte_1"') == 2
    assert approved.sql.count(PRODUCTS.physical_table) == 1


def test_a_cte_sees_earlier_ctes_but_not_itself_or_later_ones() -> None:
    approved = approve(
        "WITH a AS (SELECT qty FROM orders), b AS (SELECT qty FROM a) SELECT * FROM b",
        CATALOG,
        max_rows=10,
    )
    assert approved.tables == (ORDERS,)

    # "orders" inside its own definition is the dataset, as in standard SQL.
    own = approve(
        "WITH orders AS (SELECT qty FROM orders) SELECT * FROM orders", CATALOG, max_rows=10
    )
    assert own.tables == (ORDERS,)
    assert own.sql.count(ORDERS.physical_table) == 1

    assert reason_of("WITH a AS (SELECT * FROM b), b AS (SELECT 1 AS x) SELECT * FROM a") == (
        "UNKNOWN_TABLE"
    )


def test_comments_never_reach_the_database() -> None:
    approved = approve(ALLOWED_SQL["comments"], CATALOG, max_rows=10)

    assert "inline" not in approved.sql
    assert "trailing" not in approved.sql
    assert "--" not in approved.sql
    assert "/*" not in approved.sql


def test_text_values_stay_data() -> None:
    approved = approve(
        "SELECT 'x''; DROP TABLE orders; --' AS s, '/* */' AS c FROM orders", CATALOG, max_rows=10
    )

    (statement,) = duckdb.extract_statements(approved.sql)
    assert statement.type == duckdb.StatementType.SELECT
    assert "'x''; DROP TABLE orders; --'" in approved.sql


# --- dataset names ----------------------------------------------------------


def test_dataset_names_match_exactly_first_and_then_without_case() -> None:
    upper = table("Sales", 7, "a")
    lower = table("sales", 8, "a")
    catalog = {"Sales": upper, "sales": lower, "orders": ORDERS}

    assert approve('SELECT * FROM "Sales"', catalog, max_rows=5).tables == (upper,)
    assert approve("SELECT * FROM sales", catalog, max_rows=5).tables == (lower,)
    # No exact match and two candidates: the gate will not guess.
    assert reason_of("SELECT * FROM SALES", catalog) == "UNKNOWN_TABLE"
    assert approve("SELECT * FROM Orders", catalog, max_rows=5).tables == (ORDERS,)


def test_a_dataset_may_be_named_like_anything_because_it_is_replaced() -> None:
    odd = {
        name: table(name, index + 20, "a")
        for index, name in enumerate(
            ["data.csv", "duckdb_tables", "select", "information_schema.tables", "it's", 'say "hi"']
        )
    }

    for name, item in odd.items():
        quoted = '"' + name.replace('"', '""') + '"'
        approved = approve(f"SELECT a FROM {quoted}", odd, max_rows=5)
        assert approved.tables == (item,)
        assert tables_in(approved.sql) == {item.physical_table}


def test_with_no_datasets_nothing_can_be_read() -> None:
    assert reason_of("SELECT * FROM orders", {}) == "UNKNOWN_TABLE"
    assert approve("SELECT 1", {}, max_rows=5).tables == ()


# --- refused ----------------------------------------------------------------


@pytest.mark.parametrize("label", [label for label, _sql in CORPUS])
def test_hostile_and_unsupported_sql_is_refused(label: str) -> None:
    sql = dict(CORPUS)[label]

    with pytest.raises(QueryDenied) as denied:
        approve(sql, CATALOG, max_rows=100)

    assert denied.value.message
    assert denied.value.reason


def test_the_corpus_has_no_duplicate_labels() -> None:
    labels = [label for label, _sql in CORPUS]

    assert len(labels) == len(set(labels))
    assert len(labels) > 200


@pytest.mark.parametrize("label", [label for label, _sql in MULTIPLE])
def test_several_statements_are_named_as_such(label: str) -> None:
    assert reason_of(dict(MULTIPLE)[label]) == "MULTIPLE_STATEMENTS"


@pytest.mark.parametrize("label", [label for label, _sql in NOT_A_SELECT])
def test_other_statements_are_refused_for_what_they_are(label: str) -> None:
    assert reason_of(dict(NOT_A_SELECT)[label]) in {"NOT_SELECT", "PARSE_ERROR"}


@pytest.mark.parametrize("label", [label for label, _sql in FORBIDDEN_FUNCTIONS])
def test_functions_outside_the_list_are_refused(label: str) -> None:
    assert reason_of(dict(FORBIDDEN_FUNCTIONS)[label]) in {
        "FUNCTION_NOT_ALLOWED",
        "UNSUPPORTED_SYNTAX",
    }


@pytest.mark.parametrize("label", [label for label, _sql in FORBIDDEN_SOURCES])
def test_only_datasets_can_be_read(label: str) -> None:
    assert reason_of(dict(FORBIDDEN_SOURCES)[label]) in {
        "TABLE_NOT_ALLOWED",
        "UNKNOWN_TABLE",
        "FUNCTION_NOT_ALLOWED",
        "UNSUPPORTED_SYNTAX",
        "IDENTIFIER_NOT_ALLOWED",
    }


def test_a_physical_table_name_is_refused_even_when_it_is_a_registered_table() -> None:
    # The real name of the orders table, written directly.
    for sql in (
        f"SELECT * FROM {ORDERS.physical_table}",
        f'SELECT * FROM "{ORDERS.physical_table.upper()}"',
        f"SELECT {ORDERS.physical_table}.qty FROM orders",
    ):
        assert reason_of(sql) == "IDENTIFIER_NOT_ALLOWED"
    assert PHYSICAL not in PHYSICAL_NAMES


def test_reasons_come_with_a_message_that_names_the_problem() -> None:
    with pytest.raises(QueryDenied) as function:
        approve("SELECT getenv('PATH')", CATALOG, max_rows=5)
    assert "getenv" in function.value.message

    with pytest.raises(QueryDenied) as unknown:
        approve("SELECT * FROM nope", CATALOG, max_rows=5)
    assert "nope" in unknown.value.message

    with pytest.raises(QueryDenied) as cross:
        approve("SELECT * FROM orders, products", CATALOG, max_rows=5)
    assert "ON" in cross.value.message


# --- size limits ------------------------------------------------------------


def test_empty_input() -> None:
    for sql in ("", "   \n\t", ";", "-- only a comment", "/* nothing */"):
        assert reason_of(sql) in {"EMPTY", "PARSE_ERROR"}


def test_text_length_is_bounded() -> None:
    padding = " " * (MAX_SQL_LENGTH - len("SELECT 1"))
    assert approve("SELECT 1" + padding, CATALOG, max_rows=5)

    assert reason_of("SELECT 1" + padding + " ") == "TOO_LONG"
    assert reason_of("SELECT '\x00'") == "TOO_LONG"


def test_deep_nesting_is_refused() -> None:
    nested = "SELECT " + "(" * 400 + "1" + ")" * 400
    assert reason_of(nested) in {"TOO_COMPLEX", "PARSE_ERROR"}

    subqueries = "SELECT 1"
    for _ in range(200):
        subqueries = f"SELECT * FROM ({subqueries}) AS s"
    assert reason_of(subqueries) in {"TOO_COMPLEX", "PARSE_ERROR"}


def test_node_count_is_bounded() -> None:
    wide = "SELECT " + ", ".join(["qty + 1"] * 2000) + " FROM orders"

    assert len(wide) <= MAX_SQL_LENGTH
    assert reason_of(wide) == "TOO_COMPLEX"


def test_join_count_is_bounded() -> None:
    def chain(joins: int) -> str:
        return "SELECT count(*) FROM orders o0 " + " ".join(
            f"JOIN orders o{index} ON o{index}.qty = o0.qty" for index in range(1, joins + 1)
        )

    assert approve(chain(MAX_JOINS), CATALOG, max_rows=5)
    assert reason_of(chain(MAX_JOINS + 1)) == "TOO_COMPLEX"


# --- row cap ----------------------------------------------------------------


@pytest.mark.parametrize(
    ("sql", "expected"),
    [
        ("SELECT * FROM orders", "LIMIT 51"),
        ("SELECT * FROM orders LIMIT 5", "LIMIT 5"),
        ("SELECT * FROM orders LIMIT 50", "LIMIT 50"),
        ("SELECT * FROM orders LIMIT 51", "LIMIT 51"),
        ("SELECT * FROM orders LIMIT 999999", "LIMIT 51"),
        ("SELECT * FROM orders LIMIT 0", "LIMIT 0"),
        ("SELECT * FROM orders ORDER BY qty LIMIT 7 OFFSET 3", "LIMIT 7 OFFSET 3"),
        ("SELECT qty FROM orders UNION ALL SELECT price FROM products", "LIMIT 51"),
        ("SELECT qty FROM orders UNION ALL SELECT price FROM products LIMIT 3", "LIMIT 3"),
    ],
)
def test_the_outermost_limit_is_capped(sql: str, expected: str) -> None:
    approved = approve(sql, CATALOG, max_rows=50)

    assert approved.sql.endswith(expected)
    assert approved.row_limit == 50


def test_an_inner_limit_is_left_alone() -> None:
    approved = approve(
        "SELECT * FROM (SELECT * FROM orders LIMIT 100000) AS s", CATALOG, max_rows=50
    )

    assert "LIMIT 100000" in approved.sql
    assert approved.sql.endswith("LIMIT 51")


def test_max_rows_must_be_positive() -> None:
    with pytest.raises(ValueError, match="positive"):
        approve("SELECT 1", CATALOG, max_rows=0)


# --- fail closed ------------------------------------------------------------


def test_a_parser_crash_is_a_refusal(monkeypatch: pytest.MonkeyPatch) -> None:
    def explode(*_args: Any, **_kwargs: Any) -> Any:
        raise RuntimeError("unexpected parser failure")

    monkeypatch.setattr(sqlglot, "parse", explode)

    assert reason_of("SELECT 1") == "PARSE_ERROR"


def test_a_generator_crash_is_a_refusal(monkeypatch: pytest.MonkeyPatch) -> None:
    def explode(*_args: Any, **_kwargs: Any) -> Any:
        raise RuntimeError("unexpected generator failure")

    monkeypatch.setattr(exp.Select, "sql", explode)

    assert reason_of("SELECT 1") == "UNSUPPORTED_SYNTAX"


def test_a_node_type_missing_from_the_list_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # What happens when sqlglot introduces a node this module has never seen.
    monkeypatch.delitem(sql_guard._ALLOWED, exp.Between)

    assert reason_of("SELECT * FROM orders WHERE qty BETWEEN 1 AND 2") == "UNSUPPORTED_SYNTAX"


def test_an_argument_missing_from_the_list_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sql_guard._ALLOWED, exp.Ordered, frozenset({"this"}))

    assert approve("SELECT qty FROM orders ORDER BY qty", CATALOG, max_rows=5)
    assert reason_of("SELECT qty FROM orders ORDER BY qty DESC") == "UNSUPPORTED_SYNTAX"


def test_the_generated_text_is_checked_by_duckdb_as_well(monkeypatch: pytest.MonkeyPatch) -> None:
    # If generation ever produced something else, the second parser stops it.
    monkeypatch.setattr(exp.Select, "sql", lambda *_a, **_k: "SELECT 1; DROP TABLE x", raising=True)
    assert reason_of("SELECT 1") == "NOT_SELECT"

    monkeypatch.setattr(exp.Select, "sql", lambda *_a, **_k: "COPY (SELECT 1) TO 'x'")
    assert reason_of("SELECT 1") == "NOT_SELECT"

    monkeypatch.setattr(exp.Select, "sql", lambda *_a, **_k: "SELECT $1")
    assert reason_of("SELECT 1") == "NOT_SELECT"


FRAGMENTS = [
    "SELECT", "FROM", "WHERE", "JOIN", "ON", "WITH", "AS", "UNION", "ALL", "LIMIT", "ORDER BY",
    "GROUP BY", "orders", "products", "qty", "*", ",", "(", ")", ";", "'", '"', "--", "/*", "*/",
    "1", "=", "DROP TABLE", "COPY", "TO", "ATTACH", "PRAGMA", "read_csv", "'x.csv'", "getenv",
    "duckdb_tables", "main.", PHYSICAL, "__row_index", "dc_cte_1", "$1", "?", "RECURSIVE",
    "INSERT INTO", "VALUES", "SET", "x", "t", "count", "sum", "\n", " ",
]  # fmt: skip


@settings(
    max_examples=600,
    deadline=None,
    derandomize=True,
    database=None,
    suppress_health_check=[HealthCheck.too_slow],
)
@given(
    st.one_of(
        st.lists(st.sampled_from(FRAGMENTS), max_size=14).map(" ".join),
        st.tuples(
            st.sampled_from([sql for _label, sql in ALLOWED + CORPUS]),
            st.sampled_from(FRAGMENTS),
            st.integers(0, 400),
        ).map(lambda case: case[0][: case[2]] + " " + case[1] + " " + case[0][case[2] :]),
        st.text(max_size=60),
    )
)
def test_property_whatever_the_text_the_result_is_a_refusal_or_a_safe_select(sql: str) -> None:
    try:
        approved = approve(sql, CATALOG, max_rows=20)
    except QueryDenied:
        # Refused, which is always acceptable. Any other exception fails the test.
        return

    (statement,) = duckdb.extract_statements(approved.sql)
    assert statement.type == duckdb.StatementType.SELECT
    assert not statement.named_parameters
    for name in tables_in(approved.sql):
        assert name in PHYSICAL_NAMES or re.fullmatch(r"dc_cte_\d+", name), name
    assert "__row_index" not in approved.sql
    assert PHYSICAL not in approved.sql
