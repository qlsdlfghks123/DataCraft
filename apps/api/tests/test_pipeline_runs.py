"""Full DAG runs: joins across datasets, progress, cancellation, retry and limits."""

from __future__ import annotations

import threading
import time
from typing import Any

import polars as pl
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.config import Settings
from app.db.analytics_store import AnalyticsStore
from app.db.models import Dataset, DatasetVersion
from app.db.types import new_id, utcnow
from app.schemas.common import ErrorResponse
from tests.test_pipelines import (
    boot,
    create_pipeline,
    import_sales,
    preview,
    run,
    session_of,
    start,
    wait_for_run,
)

ORDERS_CSV = b"order_id,product_id,qty\n1,10,2\n2,20,1\n3,20,5\n4,,3\n5,40,1\n"
PRODUCTS_CSV = "product_id,name,price\n10,공책,1500\n20,펜,500\n30,자,800\n".encode()


def import_orders_and_products(
    client: TestClient, products: bytes = PRODUCTS_CSV
) -> tuple[dict[str, Any], dict[str, Any]]:
    return (
        import_sales(client, ORDERS_CSV, "orders.csv"),
        import_sales(client, products, "products.csv"),
    )


def source(node_id: str, version_id: str) -> dict[str, Any]:
    return {"id": node_id, "type": "source", "params": {"dataset_version_id": version_id}}


def join_graph(
    orders_version: str,
    products_version: str,
    *,
    how: str = "left",
    output: str = "주문 상세",
    right_key: str = "product_id",
) -> dict[str, Any]:
    """orders + products -> join -> output."""
    return {
        "schema_version": 1,
        "nodes": [
            source("orders", orders_version),
            source("products", products_version),
            {
                "id": "joined",
                "type": "join",
                "params": {"how": how, "keys": [{"left": "product_id", "right": right_key}]},
            },
            {"id": "out", "type": "output", "params": {"dataset_name": output}},
        ],
        "edges": [
            {"source": "orders", "target": "joined", "target_handle": "left"},
            {"source": "products", "target": "joined", "target_handle": "right"},
            {"source": "joined", "target": "out", "target_handle": "input"},
        ],
    }


def copy_graph(version_id: str, output: str) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "nodes": [
            source("s", version_id),
            {"id": "o", "type": "output", "params": {"dataset_name": output}},
        ],
        "edges": [{"source": "s", "target": "o"}],
    }


def error_code(response: Any) -> str:
    return ErrorResponse.model_validate(response.json()).error.code


class Gate:
    """Holds a run inside its first data read until the test lets it go on."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.entered = threading.Event()
        self.release = threading.Event()
        original = AnalyticsStore.read_frame

        def gated(store: AnalyticsStore, *args: Any, **kwargs: Any) -> pl.DataFrame:
            self.entered.set()
            assert self.release.wait(30), "the test never released the gate"
            return original(store, *args, **kwargs)

        monkeypatch.setattr(AnalyticsStore, "read_frame", gated)


# --- joins across datasets --------------------------------------------------


def test_join_rename_drop_null_and_sort_across_two_datasets(
    client: TestClient, app: FastAPI
) -> None:
    orders, products = import_orders_and_products(client)
    graph = join_graph(orders["version"]["id"], products["version"]["id"])
    graph["nodes"][3:3] = [
        {
            "id": "named",
            "type": "rename",
            "params": {"renames": [{"column": "name", "new_name": "product_name"}]},
        },
        {"id": "known", "type": "drop_null", "params": {"subset": ["product_name"]}},
        {
            "id": "biggest_first",
            "type": "sort",
            "params": {"keys": [{"column": "qty", "descending": True}]},
        },
    ]
    graph["edges"][2:] = [
        {"source": "joined", "target": "named"},
        {"source": "named", "target": "known"},
        {"source": "known", "target": "biggest_first"},
        {"source": "biggest_first", "target": "out"},
    ]
    pipeline = create_pipeline(client, graph)

    validation = client.post(f"/api/v1/pipelines/{pipeline['id']}/validate").json()
    assert validation["valid"] is True, validation["issues"]
    assert validation["execution_order"] == [
        "orders",
        "products",
        "joined",
        "named",
        "known",
        "biggest_first",
        "out",
    ]
    assert [(c["name"], c["type"]) for c in validation["node_schemas"]["joined"]] == [
        ("order_id", "integer"),
        ("product_id", "integer"),
        ("qty", "integer"),
        ("name", "string"),
        ("price", "integer"),
    ]

    result = run(client, pipeline["id"])

    assert (result["status"], result["row_count"], result["warnings"]) == ("succeeded", 3, [])
    assert preview(client, result["output_dataset_id"], result["output_version_id"]) == [
        [3, 20, 5, "펜", 500],
        [1, 10, 2, "공책", 1500],
        [2, 20, 1, "펜", 500],
    ]
    detail = client.get(f"/api/v1/datasets/{result['output_dataset_id']}").json()
    assert [c["name"] for c in detail["versions"][0]["columns"]] == [
        "order_id",
        "product_id",
        "qty",
        "product_name",
        "price",
    ]
    # Both inputs are on record; with two inputs there is no single parent version.
    assert result["inputs"] == [
        {"node_id": "orders", "dataset_version_id": orders["version"]["id"]},
        {"node_id": "products", "dataset_version_id": products["version"]["id"]},
    ]
    schema = client.get(
        f"/api/v1/datasets/{result['output_dataset_id']}/versions/{result['output_version_id']}/schema"
    ).json()
    assert schema["parent_version_id"] is None
    # Two reads, one join, compute, store.
    assert result["progress"] == {
        "stage": "storing",
        "completed_steps": 5,
        "total_steps": 5,
        "percent": 100,
    }
    # The inputs are untouched.
    assert preview(client, orders["dataset"]["id"], orders["version"]["id"])[3] == [4, None, 3]
    assert len(app.state.analytics_store.list_tables()) == 3


@pytest.mark.parametrize(
    ("how", "expected"),
    [
        ("inner", [[1, 10, 2, "공책", 1500], [2, 20, 1, "펜", 500], [3, 20, 5, "펜", 500]]),
        (
            "right",
            [
                [1, 10, 2, "공책", 1500],
                [2, 20, 1, "펜", 500],
                [3, 20, 5, "펜", 500],
                [None, 30, None, "자", 800],
            ],
        ),
        (
            "full",
            [
                [1, 10, 2, "공책", 1500],
                [2, 20, 1, "펜", 500],
                [3, 20, 5, "펜", 500],
                [4, None, 3, None, None],
                [5, 40, 1, None, None],
                [None, 30, None, "자", 800],
            ],
        ),
    ],
)
def test_every_join_type_runs_end_to_end(
    client: TestClient, how: str, expected: list[list[Any]]
) -> None:
    orders, products = import_orders_and_products(client)
    pipeline = create_pipeline(
        client, join_graph(orders["version"]["id"], products["version"]["id"], how=how)
    )

    result = run(client, pipeline["id"])

    assert result["status"] == "succeeded", result
    assert preview(client, result["output_dataset_id"], result["output_version_id"]) == expected


def test_one_dataset_can_feed_both_sides_of_a_join(client: TestClient) -> None:
    orders = import_sales(client, ORDERS_CSV, "orders.csv")
    graph = join_graph("unused", "unused", how="inner")
    graph["nodes"][:2] = [source("orders", orders["version"]["id"])]
    graph["edges"][:2] = [
        {"source": "orders", "target": "joined", "target_handle": "left"},
        {"source": "orders", "target": "joined", "target_handle": "right"},
    ]
    pipeline = create_pipeline(client, graph)

    result = run(client, pipeline["id"])

    # Product 20 appears twice, so its two orders pair up four ways; the order
    # without a product matches nothing.
    assert (result["status"], result["row_count"]) == ("succeeded", 6)
    assert len(result["warnings"]) == 1
    assert "joined" in result["warnings"][0]
    assert result["inputs"] == [
        {"node_id": "orders", "dataset_version_id": orders["version"]["id"]}
    ]
    schema = client.get(
        f"/api/v1/datasets/{result['output_dataset_id']}/versions/{result['output_version_id']}/schema"
    ).json()
    assert schema["parent_version_id"] == orders["version"]["id"]
    assert [c["name"] for c in schema["columns"]] == [
        "order_id",
        "product_id",
        "qty",
        "order_id_right",
        "qty_right",
    ]


def test_join_problems_are_reported_before_running(client: TestClient, app: FastAPI) -> None:
    orders, products = import_orders_and_products(client)
    orders_id, products_id = orders["version"]["id"], products["version"]["id"]

    def issues(graph: dict[str, Any], name: str) -> set[tuple[str | None, str | None]]:
        pipeline = create_pipeline(client, graph, name=name)
        body = client.post(f"/api/v1/pipelines/{pipeline['id']}/validate").json()
        assert body["valid"] is False
        assert start(client, pipeline["id"]).status_code == 422
        return {(issue["node_id"], issue["field"]) for issue in body["issues"]}

    # An integer key against a text key.
    assert issues(join_graph(orders_id, products_id, right_key="name"), "type") == {
        ("joined", "keys.0.right")
    }
    # The key does not exist on the right side.
    assert issues(join_graph(orders_id, products_id, right_key="qty"), "column") == {
        ("joined", "keys.0.right")
    }
    # One side is not connected.
    one_sided = join_graph(orders_id, products_id)
    one_sided["edges"].pop(1)
    assert issues(one_sided, "missing") == {("joined", "right"), ("products", None)}
    # Both inputs on the same port.
    same_port = join_graph(orders_id, products_id)
    same_port["edges"][1]["target_handle"] = "left"
    assert issues(same_port, "same-port") == {
        ("joined", "left"),
        ("joined", "right"),
        ("products", None),
    }
    # A join has no port called "input".
    wrong_port = join_graph(orders_id, products_id)
    wrong_port["edges"][1]["target_handle"] = "input"
    assert ("joined", "input") in issues(wrong_port, "wrong-port")

    assert len(app.state.analytics_store.list_tables()) == 2


def test_a_join_that_multiplies_rows_succeeds_with_a_warning(client: TestClient) -> None:
    repeated = "product_id,name,price\n20,펜,500\n20,펜(구형),450\n20,펜(신형),600\n".encode()
    orders, products = import_orders_and_products(client, repeated)
    pipeline = create_pipeline(
        client, join_graph(orders["version"]["id"], products["version"]["id"], how="inner")
    )

    result = run(client, pipeline["id"])

    assert (result["status"], result["row_count"]) == ("succeeded", 6)
    (warning,) = result["warnings"]
    assert "‘joined’" in warning
    assert "6행" in warning
    assert client.get(f"/api/v1/pipeline-runs/{result['id']}").json()["warnings"] == [warning]


def test_a_join_over_the_row_limit_is_refused_before_it_is_built(tmp_path: Any) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", pipeline_max_join_rows=5)
    repeated = "product_id,name,price\n20,펜,500\n20,펜(구형),450\n20,펜(신형),600\n".encode()
    with boot(settings) as client:
        orders, products = import_orders_and_products(client, repeated)
        pipeline = create_pipeline(
            client, join_graph(orders["version"]["id"], products["version"]["id"], how="inner")
        )

        result = run(client, pipeline["id"])

        assert (result["status"], result["error_code"]) == ("failed", "RESOURCE_LIMIT")
        assert "‘joined’" in result["error_message"]
        assert "6행" in result["error_message"]
        assert result["output_version_id"] is None
        assert client.get("/api/v1/datasets").json()["total"] == 2
        limits = client.get("/api/v1/settings/limits").json()
        assert limits["pipeline_max_join_rows"] == 5
        assert limits["pipeline_timeout_seconds"] == 600


# --- progress, queueing and cancellation ------------------------------------


def test_a_run_is_queued_and_reports_progress_while_it_runs(
    client: TestClient, app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    sales = import_sales(client)
    pipeline = create_pipeline(client, copy_graph(sales["version"]["id"], "복사"))
    gate = Gate(monkeypatch)

    queued = start(client, pipeline["id"])

    assert queued.status_code == 202
    assert gate.entered.wait(30)
    running = client.get(f"/api/v1/pipeline-runs/{queued.json()['id']}").json()
    assert (running["status"], running["ended_at"], running["cancel_requested"]) == (
        "running",
        None,
        False,
    )
    assert running["progress"] == {
        "stage": "reading",
        "completed_steps": 0,
        "total_steps": 3,
        "percent": 0,
    }
    assert running["inputs"] == [{"node_id": "s", "dataset_version_id": sales["version"]["id"]}]
    # The list shows the run in progress.
    listing = client.get("/api/v1/pipelines").json()["items"][0]
    assert listing["last_run"]["status"] == "running"
    # Nothing is visible before the run has finished.
    assert client.get("/api/v1/datasets").json()["total"] == 1

    gate.release.set()
    finished = wait_for_run(client, running["id"])
    assert (finished["status"], finished["progress"]["percent"]) == ("succeeded", 100)
    assert app.state.job_runner.wait_idle(10)


def test_a_pipeline_cannot_be_started_while_its_run_is_unfinished(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    sales = import_sales(client)
    pipeline = create_pipeline(client, copy_graph(sales["version"]["id"], "복사"))
    gate = Gate(monkeypatch)
    first = start(client, pipeline["id"]).json()
    assert gate.entered.wait(30)

    again = start(client, pipeline["id"])

    assert again.status_code == 409
    assert error_code(again) == "CONFLICT"
    gate.release.set()
    assert wait_for_run(client, first["id"])["status"] == "succeeded"
    # Once it has finished the pipeline can run again.
    assert run(client, pipeline["id"])["status"] == "succeeded"
    assert len(client.get(f"/api/v1/pipelines/{pipeline['id']}/runs").json()["items"]) == 2


def test_cancelling_queued_and_running_runs_publishes_nothing(
    client: TestClient, app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    sales = import_sales(client)
    version_id = sales["version"]["id"]
    first = create_pipeline(client, copy_graph(version_id, "첫째"), name="첫째")
    second = create_pipeline(client, copy_graph(version_id, "둘째"), name="둘째")
    gate = Gate(monkeypatch)
    running = start(client, first["id"]).json()
    assert gate.entered.wait(30)
    waiting = start(client, second["id"]).json()
    assert waiting["status"] == "queued"
    assert waiting["progress"]["stage"] == "queued"

    # A queued run is cancelled at once.
    cancelled = client.post(f"/api/v1/pipeline-runs/{waiting['id']}/cancel")
    assert cancelled.status_code == 200
    assert (cancelled.json()["status"], cancelled.json()["error_code"]) == (
        "cancelled",
        "CANCELLED",
    )
    assert cancelled.json()["ended_at"] is not None

    # A running run is asked to stop and says so until it has.
    asked = client.post(f"/api/v1/pipeline-runs/{running['id']}/cancel").json()
    assert (asked["status"], asked["cancel_requested"]) == ("running", True)
    assert client.get(f"/api/v1/pipeline-runs/{running['id']}").json()["cancel_requested"] is True

    gate.release.set()
    stopped = wait_for_run(client, running["id"])
    assert (stopped["status"], stopped["error_code"]) == ("cancelled", "CANCELLED")
    assert (stopped["cancel_requested"], stopped["output_version_id"]) == (False, None)
    assert stopped["error_message"] == "실행을 취소했습니다."
    assert app.state.job_runner.wait_idle(10)

    # Neither run stored anything, and the queued one never started.
    assert client.get("/api/v1/datasets").json()["total"] == 1
    assert len(app.state.analytics_store.list_tables()) == 1
    with session_of(app) as session:
        assert session.execute(select(DatasetVersion.status)).scalars().all() == ["ready"]
    again = client.get(f"/api/v1/pipeline-runs/{waiting['id']}").json()
    assert (again["status"], again["inputs"]) == ("cancelled", waiting["inputs"])

    # Cancelling a finished run changes nothing.
    repeat = client.post(f"/api/v1/pipeline-runs/{running['id']}/cancel")
    assert (repeat.status_code, repeat.json()) == (200, stopped)


def test_cancelled_runs_can_be_retried_and_successful_ones_cannot(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    sales = import_sales(client)
    pipeline = create_pipeline(client, copy_graph(sales["version"]["id"], "복사"))
    gate = Gate(monkeypatch)
    first = start(client, pipeline["id"]).json()
    assert gate.entered.wait(30)

    # An unfinished run cannot be retried.
    early = client.post(f"/api/v1/pipeline-runs/{first['id']}/retry")
    assert (early.status_code, error_code(early)) == (409, "CONFLICT")

    client.post(f"/api/v1/pipeline-runs/{first['id']}/cancel")
    gate.release.set()
    assert wait_for_run(client, first["id"])["status"] == "cancelled"

    retry = client.post(f"/api/v1/pipeline-runs/{first['id']}/retry")
    assert retry.status_code == 202, retry.text
    second = wait_for_run(client, retry.json()["id"])
    assert (second["status"], second["retry_of"], second["row_count"]) == (
        "succeeded",
        first["id"],
        9,
    )
    assert second["revision_id"] == first["revision_id"]
    assert second["inputs"] == first["inputs"]

    done = client.post(f"/api/v1/pipeline-runs/{second['id']}/retry")
    assert (done.status_code, error_code(done)) == (409, "CONFLICT")
    runs = client.get(f"/api/v1/pipelines/{pipeline['id']}/runs").json()["items"]
    assert sorted(item["status"] for item in runs) == ["cancelled", "succeeded"]


def test_a_retry_runs_the_revision_of_the_failed_run_not_the_newest(client: TestClient) -> None:
    big = f"k,n\na,{2**62}\na,{2**62}\n".encode()
    numbers = import_sales(client, big, "big.csv")
    version_id = numbers["version"]["id"]

    def summing(alias: str) -> dict[str, Any]:
        graph = copy_graph(version_id, "합계")
        graph["nodes"].insert(
            1,
            {
                "id": "g",
                "type": "group_by",
                "params": {
                    "keys": ["k"],
                    "aggregations": [{"function": "sum", "column": "n", "alias": alias}],
                },
            },
        )
        graph["edges"] = [{"source": "s", "target": "g"}, {"source": "g", "target": "o"}]
        return graph

    pipeline = create_pipeline(client, summing("total"))
    failed = run(client, pipeline["id"])
    assert (failed["status"], failed["error_code"]) == ("failed", "PIPELINE_FAILED")
    client.put(f"/api/v1/pipelines/{pipeline['id']}", json={"graph": summing("other")})

    retry = client.post(f"/api/v1/pipeline-runs/{failed['id']}/retry").json()
    again = wait_for_run(client, retry["id"])

    # Deterministic: the same revision on the same inputs fails the same way.
    assert (again["revision_number"], again["status"], again["error_code"]) == (
        1,
        "failed",
        "PIPELINE_FAILED",
    )
    assert again["retry_of"] == failed["id"]


def test_a_run_that_exceeds_the_time_limit_is_stopped(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", pipeline_timeout_seconds=0.05)
    with boot(settings) as client:
        sales = import_sales(client)
        pipeline = create_pipeline(client, copy_graph(sales["version"]["id"], "복사"))
        original = AnalyticsStore.read_frame

        def slow(store: AnalyticsStore, *args: Any, **kwargs: Any) -> pl.DataFrame:
            time.sleep(0.3)
            return original(store, *args, **kwargs)

        monkeypatch.setattr(AnalyticsStore, "read_frame", slow)

        result = run(client, pipeline["id"])

        assert (result["status"], result["error_code"]) == ("failed", "RESOURCE_LIMIT")
        assert "0.05초" in result["error_message"]
        assert client.get("/api/v1/datasets").json()["total"] == 1
        assert len(client.app.state.analytics_store.list_tables()) == 1  # type: ignore[attr-defined]


def test_a_source_archived_after_queueing_fails_the_run_instead_of_being_read(
    client: TestClient, app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    sales = import_sales(client)
    other = import_sales(client, ORDERS_CSV, "orders.csv")
    first = create_pipeline(client, copy_graph(sales["version"]["id"], "첫째"), name="첫째")
    second = create_pipeline(client, copy_graph(other["version"]["id"], "둘째"), name="둘째")
    gate = Gate(monkeypatch)
    running = start(client, first["id"]).json()
    assert gate.entered.wait(30)
    waiting = start(client, second["id"]).json()
    assert waiting["status"] == "queued"

    with session_of(app) as session:
        session.get(Dataset, other["dataset"]["id"]).archived_at = utcnow()  # type: ignore[union-attr]
        session.commit()
    gate.release.set()

    assert wait_for_run(client, running["id"])["status"] == "succeeded"
    late = wait_for_run(client, waiting["id"])
    assert (late["status"], late["error_code"]) == ("failed", "PIPELINE_INVALID")
    assert late["output_version_id"] is None


# --- recent runs across pipelines (home screen) ---------------------------------


def test_recent_runs_of_every_active_pipeline_newest_first(client: TestClient) -> None:
    version_id = import_sales(client)["version"]["id"]
    first = create_pipeline(client, copy_graph(version_id, "첫 결과"), name="첫째")
    second = create_pipeline(client, copy_graph(version_id, "둘째 결과"), name="둘째")
    assert client.get("/api/v1/pipeline-runs").json() == {"items": []}

    one = run(client, first["id"])
    two = run(client, second["id"])
    three = run(client, first["id"])

    listed = client.get("/api/v1/pipeline-runs", params={"limit": 2}).json()["items"]
    assert [(item["pipeline_name"], item["run"]["id"]) for item in listed] == [
        ("첫째", three["id"]),
        ("둘째", two["id"]),
    ]
    # Each item carries the same run document as the run's own endpoint.
    assert listed[1]["run"] == client.get(f"/api/v1/pipeline-runs/{two['id']}").json()
    assert client.get("/api/v1/pipeline-runs", params={"limit": 0}).status_code == 422

    # Runs of an archived pipeline are history: they leave the list and come
    # back with the pipeline.
    archived = f"/api/v1/pipelines/{second['id']}"
    assert client.post(f"{archived}/archive").status_code == 204
    remaining = client.get("/api/v1/pipeline-runs").json()["items"]
    assert [item["run"]["id"] for item in remaining] == [three["id"], one["id"]]
    assert client.post(f"{archived}/unarchive").status_code == 204
    assert len(client.get("/api/v1/pipeline-runs").json()["items"]) == 3


def test_unknown_runs_and_requests_from_another_origin(client: TestClient) -> None:
    for action in ("cancel", "retry"):
        assert client.post(f"/api/v1/pipeline-runs/{new_id()}/{action}").status_code == 404
        assert client.post(f"/api/v1/pipeline-runs/not-a-uuid/{action}").status_code == 422
        # A page of another origin cannot cancel or start runs.
        foreign = client.post(
            f"/api/v1/pipeline-runs/{new_id()}/{action}",
            headers={"Origin": "http://evil.example"},
        )
        assert foreign.status_code == 403


# --- shutdown and restart ---------------------------------------------------


def test_shutdown_interrupts_unfinished_runs_and_they_can_be_retried(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    gate = Gate(monkeypatch)
    with boot(settings) as client:
        sales = import_sales(client)
        version_id = sales["version"]["id"]
        first = create_pipeline(client, copy_graph(version_id, "첫째"), name="첫째")
        second = create_pipeline(client, copy_graph(version_id, "둘째"), name="둘째")
        running = start(client, first["id"]).json()
        assert gate.entered.wait(30)
        waiting = start(client, second["id"]).json()
        # Let the blocked read return shortly after shutdown has begun.
        threading.Timer(0.5, gate.release.set).start()

    with boot(settings) as client:
        for run_id in (running["id"], waiting["id"]):
            body = client.get(f"/api/v1/pipeline-runs/{run_id}").json()
            assert (body["status"], body["error_code"]) == ("interrupted", "INTERRUPTED")
            assert body["ended_at"] is not None
            assert body["output_version_id"] is None
        assert client.get("/api/v1/datasets").json()["total"] == 1
        health = client.get("/api/v1/health").json()
        assert (health["status"], health["checks"]["consistency"]) == ("ok", "ok")

        retry = client.post(f"/api/v1/pipeline-runs/{running['id']}/retry")
        assert retry.status_code == 202, retry.text
        finished = wait_for_run(client, retry.json()["id"])
        assert (finished["status"], finished["row_count"]) == ("succeeded", 9)
