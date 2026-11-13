"""SQL Studio over HTTP: the table browser, validation, execution and its limits.

The gate and the executor have their own tests (``test_sql_guard.py``,
``test_sql_execution.py``). These tests check what a browser sees: contracts,
status codes, and that the limits and cancellation work through the endpoints.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response

from app.core.config import Settings
from app.db.models import Dataset
from app.db.types import new_id, utcnow
from app.services.sql_guard import MAX_SQL_LENGTH
from tests.sql_corpus import CORPUS
from tests.test_pipelines import boot, import_sales, session_of
from tests.test_sql_execution import HEAVY_ROWS, HEAVY_SQL, ORDERS_CSV, PRODUCTS_CSV, heavy_csv

PHYSICAL_NAME = re.compile(r"ds_[0-9a-f]{32}")
TABLES = "/api/v1/sql/tables"
VALIDATE = "/api/v1/sql/validate"
QUERY = "/api/v1/sql/query"


def cancel_url(query_id: str) -> str:
    return f"/api/v1/sql/queries/{query_id}/cancel"


def query(client: TestClient, sql: str, **body: Any) -> Response:
    return client.post(QUERY, json={"sql": sql, "query_id": new_id(), **body})


def error_of(response: Response) -> dict[str, Any]:
    error: dict[str, Any] = response.json()["error"]
    return error


@pytest.fixture
def shop(client: TestClient) -> TestClient:
    import_sales(client, ORDERS_CSV, "orders.csv")
    import_sales(client, PRODUCTS_CSV, "products.csv")
    return client


# --- the table browser ------------------------------------------------------


def test_tables_lists_datasets_with_their_columns(shop: TestClient) -> None:
    response = shop.get(TABLES)

    assert response.status_code == 200
    tables = response.json()["tables"]
    assert [table["name"] for table in tables] == ["orders", "products"]
    orders, products = tables
    assert (orders["version_number"], orders["row_count"]) == (1, 5)
    assert orders["columns"] == [
        {"name": "order_id", "type": "integer"},
        {"name": "product_id", "type": "integer"},
        {"name": "qty", "type": "integer"},
    ]
    assert [column["type"] for column in products["columns"]] == ["integer", "string", "integer"]
    assert set(orders) == {
        "name",
        "dataset_id",
        "version_id",
        "version_number",
        "row_count",
        "columns",
    }
    assert not PHYSICAL_NAME.search(response.text)
    assert "__row_index" not in response.text


def test_tables_is_empty_before_anything_is_imported(client: TestClient) -> None:
    assert client.get(TABLES).json() == {"tables": []}


def test_tables_shows_the_latest_version_and_hides_archived_datasets(
    shop: TestClient, app: FastAPI
) -> None:
    orders = next(t for t in shop.get(TABLES).json()["tables"] if t["name"] == "orders")
    response = shop.post(
        "/api/v1/datasets/import",
        files={"file": ("orders.csv", b"order_id,note\n9,a\n", "text/csv")},
        data={"dataset_id": orders["dataset_id"]},
    )
    assert response.status_code == 201, response.text
    with session_of(app) as session:
        products = session.query(Dataset).filter_by(name="products").one()
        products.archived_at = utcnow()
        session.commit()

    (table,) = shop.get(TABLES).json()["tables"]

    assert (table["name"], table["version_number"], table["row_count"]) == ("orders", 2, 1)
    assert [column["name"] for column in table["columns"]] == ["order_id", "note"]
    # The browser and the gate agree on what the name means.
    assert query(shop, "SELECT * FROM orders").json()["rows"] == [[9, "a"]]


# --- validation -------------------------------------------------------------


def test_validate_accepts_a_select_and_names_what_it_reads(shop: TestClient) -> None:
    response = shop.post(
        VALIDATE,
        json={"sql": "SELECT p.name FROM orders o JOIN products p USING (product_id)"},
    )

    assert response.status_code == 200
    body = response.json()
    assert (body["valid"], body["reason"], body["message"], body["row_limit"]) == (
        True,
        None,
        None,
        200,
    )
    assert [(t["name"], t["version_number"]) for t in body["tables"]] == [
        ("orders", 1),
        ("products", 1),
    ]
    assert not PHYSICAL_NAME.search(response.text)


@pytest.mark.parametrize(
    ("sql", "reason"),
    [
        ("UPDATE orders SET qty = 0", "NOT_SELECT"),
        ("DROP TABLE orders", "NOT_SELECT"),
        ("SELECT * FROM read_csv_auto('/etc/passwd')", "TABLE_NOT_ALLOWED"),
        ("SELECT 1; SELECT 2", "MULTIPLE_STATEMENTS"),
        ("SELECT * FROM nowhere", "UNKNOWN_TABLE"),
        ("SELECT", "PARSE_ERROR"),
        ("   ", "EMPTY"),
    ],
)
def test_validate_explains_a_refusal_as_a_normal_answer(
    shop: TestClient, sql: str, reason: str
) -> None:
    response = shop.post(VALIDATE, json={"sql": sql})

    assert response.status_code == 200
    body = response.json()
    assert (body["valid"], body["reason"], body["tables"]) == (False, reason, [])
    assert body["message"]


def test_validate_reports_the_row_limit_a_run_would_get(shop: TestClient) -> None:
    def limit(**body: Any) -> int:
        answer: int = shop.post(VALIDATE, json={"sql": "SELECT 1", **body}).json()["row_limit"]
        return answer

    assert (limit(), limit(max_rows=7), limit(max_rows=999_999)) == (200, 7, 1000)


def test_validate_runs_nothing(shop: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    def never(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("validation must not touch the analytics store")

    monkeypatch.setattr("app.db.analytics_store.AnalyticsStore.run_approved_select", never)

    assert shop.post(VALIDATE, json={"sql": "SELECT * FROM orders"}).json()["valid"] is True


# --- running a query --------------------------------------------------------


def test_query_returns_typed_columns_and_rows(shop: TestClient) -> None:
    query_id = new_id()

    response = shop.post(
        QUERY,
        json={
            "sql": "SELECT p.name, sum(o.qty) AS total FROM orders o "
            "JOIN products p USING (product_id) GROUP BY p.name ORDER BY total DESC",
            "query_id": query_id,
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["query_id"] == query_id
    assert body["columns"] == [
        {"name": "name", "type": "string"},
        {"name": "total", "type": "integer"},
    ]
    assert body["rows"] == [["펜", 6], ["공책", 2]]
    assert (body["row_count"], body["truncated"], body["row_limit"]) == (2, False, 200)
    assert body["duration_ms"] >= 0
    assert [t["name"] for t in body["tables"]] == ["orders", "products"]
    assert set(body) == {
        "query_id",
        "columns",
        "rows",
        "row_count",
        "truncated",
        "row_limit",
        "duration_ms",
        "tables",
    }
    assert not PHYSICAL_NAME.search(response.text)


def test_query_results_are_cut_at_the_limit_and_say_so(shop: TestClient) -> None:
    cut = query(shop, "SELECT order_id FROM orders ORDER BY order_id", max_rows=2).json()
    assert (cut["rows"], cut["row_count"], cut["truncated"], cut["row_limit"]) == (
        [[1], [2]],
        2,
        True,
        2,
    )

    whole = query(shop, "SELECT order_id FROM orders ORDER BY order_id", max_rows=5).json()
    assert (whole["row_count"], whole["truncated"]) == (5, False)


def test_the_server_decides_the_largest_result(tmp_path: Path) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", sql_default_rows=2, sql_max_rows=3)
    with boot(settings) as client:
        import_sales(client, ORDERS_CSV, "orders.csv")

        default = query(client, "SELECT * FROM orders").json()
        asked_for_more = query(client, "SELECT * FROM orders", max_rows=999_999).json()

    assert (default["row_count"], default["row_limit"], default["truncated"]) == (2, 2, True)
    assert (asked_for_more["row_count"], asked_for_more["row_limit"]) == (3, 3)


@pytest.mark.parametrize(
    ("sql", "reason"),
    [
        ("UPDATE orders SET qty = 0", "NOT_SELECT"),
        ("DELETE FROM orders", "NOT_SELECT"),
        ("SELECT * FROM read_csv_auto('/etc/passwd')", "TABLE_NOT_ALLOWED"),
        ("SELECT * FROM orders; DROP TABLE orders", "MULTIPLE_STATEMENTS"),
        ("SELECT * FROM information_schema.tables", "UNSUPPORTED_SYNTAX"),
    ],
)
def test_a_refused_query_is_422_with_its_reason(shop: TestClient, sql: str, reason: str) -> None:
    response = query(shop, sql)

    assert response.status_code == 422
    error = error_of(response)
    assert error["code"] == "QUERY_DENIED"
    assert error["details"] == [{"field": "reason", "message": reason}]
    assert error["message"]
    # Nothing changed.
    assert query(shop, "SELECT count(*) FROM orders").json()["rows"] == [[5]]


def test_the_whole_refusal_corpus_is_refused_over_http_too(shop: TestClient) -> None:
    for label, sql in CORPUS:
        response = query(shop, sql)

        assert response.status_code == 422, label
        assert error_of(response)["code"] in {"QUERY_DENIED", "VALIDATION_ERROR"}, label
    assert query(shop, "SELECT count(*) FROM orders").json()["rows"] == [[5]]


def test_a_mistake_in_a_query_is_explained_without_internal_names(shop: TestClient) -> None:
    response = query(shop, "SELECT nope FROM orders")

    assert response.status_code == 400
    error = error_of(response)
    assert error["code"] == "QUERY_FAILED"
    (detail,) = error["details"]
    assert "nope" in detail["message"]
    assert not PHYSICAL_NAME.search(response.text)
    assert "__row_index" not in response.text


# --- request validation and the request guard -------------------------------


def test_sql_longer_than_the_gate_allows_is_refused_without_echoing_it(
    client: TestClient,
) -> None:
    padding = "SECRET-PADDING " * (MAX_SQL_LENGTH // 15 + 1)
    too_long = f"SELECT '{padding}'"
    assert len(too_long) > MAX_SQL_LENGTH

    for url, body in (
        (VALIDATE, {"sql": too_long}),
        (QUERY, {"sql": too_long, "query_id": new_id()}),
    ):
        response = client.post(url, json=body)

        assert response.status_code == 422, url
        assert error_of(response)["code"] == "VALIDATION_ERROR"
        assert "SECRET-PADDING" not in response.text

    exactly = "SELECT 1" + " " * (MAX_SQL_LENGTH - len("SELECT 1"))
    assert client.post(VALIDATE, json={"sql": exactly}).json()["valid"] is True


@pytest.mark.parametrize(
    "body",
    [
        {"sql": "SELECT 1"},
        {"sql": "SELECT 1", "query_id": "not-a-uuid"},
        {"sql": "SELECT 1", "query_id": "A" * 36},
        {"query_id": "00000000-0000-4000-8000-000000000000"},
        {"sql": 5, "query_id": "00000000-0000-4000-8000-000000000000"},
        {"sql": "SELECT 1", "query_id": "00000000-0000-4000-8000-000000000000", "max_rows": 0},
        {"sql": "SELECT 1", "query_id": "00000000-0000-4000-8000-000000000000", "table": "x"},
    ],
)
def test_malformed_query_requests_are_rejected(client: TestClient, body: dict[str, Any]) -> None:
    response = client.post(QUERY, json=body)

    assert response.status_code == 422
    assert error_of(response)["code"] == "VALIDATION_ERROR"


def test_queries_need_the_apps_own_origin(shop: TestClient) -> None:
    body = {"sql": "SELECT * FROM orders", "query_id": new_id()}

    foreign = shop.post(QUERY, json=body, headers={"Origin": "http://evil.example"})
    assert foreign.status_code == 403
    assert error_of(foreign)["code"] == "FORBIDDEN_ORIGIN"

    for url in (VALIDATE, cancel_url(new_id())):
        refused = shop.post(url, json=body, headers={"Origin": "http://evil.example"})
        assert refused.status_code == 403, url


def test_query_text_is_not_logged_by_any_layer(
    shop: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.DEBUG):
        assert query(shop, "SELECT 'TOP-SECRET-LITERAL' AS s FROM products").status_code == 200
        assert query(shop, "SELECT top_secret_column FROM orders").status_code == 400
        assert query(shop, "PRAGMA top_secret_pragma").status_code == 422
        shop.post(VALIDATE, json={"sql": "SELECT 'TOP-SECRET-LITERAL' FROM top_secret_table"})

    assert "TOP-SECRET" not in caplog.text
    assert "top_secret" not in caplog.text


def test_limits_report_how_many_queries_may_run_at_once(client: TestClient) -> None:
    limits = client.get("/api/v1/settings/limits").json()

    assert limits["sql_max_concurrent"] == 2
    assert (limits["sql_default_rows"], limits["sql_max_rows"]) == (200, 1000)


# --- time limit, cancellation, concurrency ----------------------------------


class Background:
    """A query request sent from another thread, as a second browser request would be."""

    def __init__(self, client: TestClient, sql: str, query_id: str) -> None:
        self.query_id = query_id
        self.responses: list[Response] = []
        self._thread = threading.Thread(
            target=lambda: self.responses.append(
                client.post(QUERY, json={"sql": sql, "query_id": query_id})
            )
        )
        self._thread.start()

    def wait_until_running(self, app: FastAPI) -> None:
        deadline = time.monotonic() + 15
        while not app.state.query_registry.is_running(self.query_id):
            assert time.monotonic() < deadline, "the query never started"
            assert self._thread.is_alive(), "the query ended before it could be observed"
            time.sleep(0.01)

    def result(self) -> Response:
        self._thread.join(30)
        assert not self._thread.is_alive()
        (response,) = self.responses
        return response


def test_a_slow_query_hits_the_time_limit(tmp_path: Path) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", sql_timeout_seconds=0.3)
    with boot(settings) as client:
        import_sales(client, heavy_csv(), "heavy.csv")

        response = query(client, HEAVY_SQL)

        assert response.status_code == 408
        error = error_of(response)
        assert error["code"] == "RESOURCE_LIMIT"
        assert "0.3초" in error["message"]
        # The app still answers and the data is intact.
        assert query(client, "SELECT count(*) FROM heavy").json()["rows"] == [[HEAVY_ROWS]]
        assert client.get("/api/v1/health").json()["status"] == "ok"


def test_a_running_query_is_cancelled_through_the_endpoint(
    client: TestClient, app: FastAPI
) -> None:
    import_sales(client, heavy_csv(), "heavy.csv")
    slow = Background(client, HEAVY_SQL, new_id())
    slow.wait_until_running(app)

    cancelled = client.post(cancel_url(slow.query_id))

    assert cancelled.status_code == 200
    assert cancelled.json() == {"query_id": slow.query_id, "cancelled": True}
    response = slow.result()
    assert response.status_code == 409
    assert error_of(response)["code"] == "CANCELLED"
    # Once it has ended there is nothing left to cancel, and the app works on.
    assert client.post(cancel_url(slow.query_id)).json()["cancelled"] is False
    assert query(client, "SELECT count(*) FROM heavy").json()["rows"] == [[HEAVY_ROWS]]


def test_cancelling_an_unknown_query_is_harmless(client: TestClient) -> None:
    query_id = new_id()

    assert client.post(cancel_url(query_id)).json() == {"query_id": query_id, "cancelled": False}
    assert client.post(cancel_url("not-a-uuid")).status_code == 422


def test_more_queries_than_the_limit_are_refused_and_an_id_runs_once(tmp_path: Path) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", sql_max_concurrent=1)
    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        import_sales(client, heavy_csv(), "heavy.csv")
        slow = Background(client, HEAVY_SQL, new_id())
        slow.wait_until_running(app)

        busy = query(client, "SELECT count(*) FROM heavy")
        twice = client.post(QUERY, json={"sql": "SELECT 1", "query_id": slow.query_id})
        client.post(cancel_url(slow.query_id))
        slow.result()
        afterwards = query(client, "SELECT count(*) FROM heavy")

    assert busy.status_code == 429
    assert error_of(busy)["code"] == "RESOURCE_LIMIT"
    assert "1개" in error_of(busy)["message"]
    assert twice.status_code == 409
    assert error_of(twice)["code"] == "CONFLICT"
    assert afterwards.json()["rows"] == [[HEAVY_ROWS]]


def test_the_query_registry_is_recreated_with_the_app(settings: Settings) -> None:
    with boot(settings) as first:
        first_registry = first.app.state.query_registry  # type: ignore[attr-defined]
    with boot(settings) as second:
        assert second.app.state.query_registry is not first_registry  # type: ignore[attr-defined]
        assert query(second, "SELECT 1 AS one").json()["rows"] == [[1]]
