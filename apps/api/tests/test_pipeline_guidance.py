"""Pipeline start guidance (T30): issue kinds and the row counts of one node."""

from __future__ import annotations

import threading
import time
from typing import Any

import polars as pl
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.errors import AppError
from app.db.analytics_store import AnalyticsStore
from app.services import transformations
from app.services.transformations import RowCountGate
from app.workers.jobs import JobCancelled
from tests.test_pipelines import cleaning_graph, create_pipeline, import_sales

PRODUCTS_CSV = "region,manager\n서울,김\n부산,이\n부산,박\n".encode()


def source(node_id: str, version_id: str | None) -> dict[str, Any]:
    return {"id": node_id, "type": "source", "params": {"dataset_version_id": version_id}}


def edge(a: str, b: str, handle: str = "input") -> dict[str, Any]:
    return {"source": a, "target": b, "target_handle": handle}


def graph(nodes: list[dict[str, Any]], edges: list[dict[str, Any]]) -> dict[str, Any]:
    return {"schema_version": 1, "nodes": nodes, "edges": edges, "settings": {}}


def validate(client: TestClient, pipeline_id: str, document: dict[str, Any]) -> dict[str, Any]:
    response = client.post(f"/api/v1/pipelines/{pipeline_id}/validate", json={"graph": document})
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def kinds(validation: dict[str, Any]) -> dict[tuple[str | None, str | None], str]:
    return {(issue["node_id"], issue["field"]): issue["kind"] for issue in validation["issues"]}


# --- issue kinds -------------------------------------------------------------


# Each node type straight after a source, with the settings a new node starts
# with (as the editor creates it): nothing is wrong yet, it is not set up.
UNSET_NODES: dict[str, tuple[dict[str, Any], str]] = {
    "select": ({"columns": []}, "columns"),
    "filter-column": ({"column": "", "operator": "eq", "value": None}, "column"),
    "filter-value": ({"column": "amount", "operator": "eq", "value": None}, "value"),
    "filter-in": ({"column": "amount", "operator": "in", "value": []}, "value"),
    "fill_null-column": ({"column": "", "value": None}, "column"),
    "fill_null-value": ({"column": "amount", "value": None}, "value"),
    "drop_duplicates": ({"subset": []}, "subset"),
    "group_by-keys": ({"keys": [], "aggregations": []}, "keys"),
    "group_by-aggregations": ({"keys": ["region"], "aggregations": []}, "aggregations"),
    "rename": ({"renames": []}, "renames"),
    "rename-new-name": ({"renames": [{"column": "region", "new_name": ""}]}, "renames.0.new_name"),
    "sort": ({"keys": []}, "keys"),
    "sort-column": ({"keys": [{"column": ""}]}, "keys.0.column"),
    "drop_null": ({"subset": []}, "subset"),
    "output": ({"dataset_name": "  "}, "dataset_name"),
}


@pytest.mark.parametrize("case", list(UNSET_NODES))
def test_a_setting_not_made_yet_is_incomplete(client: TestClient, case: str) -> None:
    version_id = import_sales(client)["version"]["id"]
    params, field = UNSET_NODES[case]
    node_type = case.split("-")[0]
    nodes = [source("src", version_id), {"id": "n", "type": node_type, "params": params}]
    edges = [edge("src", "n")]
    if node_type != "output":
        nodes.append({"id": "out", "type": "output", "params": {"dataset_name": "결과"}})
        edges.append(edge("n", "out"))
    pipeline = create_pipeline(client, graph(nodes, edges))

    validation = validate(client, pipeline["id"], graph(nodes, edges))

    assert kinds(validation) == {("n", field): "incomplete"}


def test_the_starter_graph_and_loose_ends_are_incomplete(client: TestClient) -> None:
    # The graph a new pipeline starts with: a source connected to a result.
    starter = graph(
        [source("src", None), {"id": "out", "type": "output", "params": {"dataset_name": ""}}],
        [edge("src", "out")],
    )
    pipeline = create_pipeline(client, starter)
    assert kinds(validate(client, pipeline["id"], starter)) == {
        ("src", "dataset_version_id"): "incomplete"
    }

    version_id = import_sales(client)["version"]["id"]
    loose = graph(
        [
            source("src", version_id),
            {"id": "f", "type": "filter", "params": {"column": "amount", "operator": "not_null"}},
            {"id": "j", "type": "join", "params": {"keys": []}},
        ],
        [edge("src", "j", "left")],
    )
    assert kinds(validate(client, pipeline["id"], loose)) == {
        ("f", "input"): "incomplete",
        ("f", None): "incomplete",  # its result is not used yet
        ("j", "right"): "incomplete",
        ("j", None): "incomplete",
        (None, None): "incomplete",  # no result node yet
    }
    empty = validate(client, pipeline["id"], graph([], []))
    assert [issue["kind"] for issue in empty["issues"]] == ["incomplete"]


def test_real_problems_are_errors(client: TestClient) -> None:
    version_id = import_sales(client)["version"]["id"]
    pipeline = create_pipeline(client, cleaning_graph(version_id))

    def problem_kinds(change: Any) -> set[str]:
        document = cleaning_graph(version_id)
        change(document)
        return {issue["kind"] for issue in validate(client, pipeline["id"], document)["issues"]}

    # A column that is not there, a value of the wrong type, a loop.
    assert problem_kinds(lambda g: g["nodes"][1]["params"].update({"column": "nope"})) == {"error"}
    assert problem_kinds(lambda g: g["nodes"][3]["params"].update({"value": "0"})) == {"error"}
    assert problem_kinds(lambda g: g["edges"].append(edge("dedupe", "fill"))) == {"error"}
    # An unknown dataset version, a second result node, a name used twice.
    assert problem_kinds(
        lambda g: g["nodes"][0]["params"].update(
            {"dataset_version_id": "00000000-0000-0000-0000-000000000000"}
        )
    ) == {"error"}
    assert "error" in problem_kinds(
        lambda g: g["nodes"].append(
            {"id": "out2", "type": "output", "params": {"dataset_name": "또"}}
        )
    )
    assert problem_kinds(
        lambda g: g["nodes"][4]["params"].update({"subset": ["order_id", "order_id"]})
    ) == {"error"}


def test_an_incomplete_graph_still_cannot_run(client: TestClient) -> None:
    starter = graph(
        [source("src", None), {"id": "out", "type": "output", "params": {"dataset_name": ""}}],
        [edge("src", "out")],
    )
    pipeline = create_pipeline(client, starter)

    response = client.post(f"/api/v1/pipelines/{pipeline['id']}/run")

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "PIPELINE_INVALID"


# --- row counts --------------------------------------------------------------


def count(
    client: TestClient, pipeline_id: str, document: dict[str, Any], node_id: str
) -> dict[str, Any]:
    response = client.post(
        f"/api/v1/pipelines/{pipeline_id}/row-counts",
        json={"graph": document, "node_id": node_id},
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def test_rows_in_and_out_of_each_node(client: TestClient) -> None:
    version_id = import_sales(client)["version"]["id"]
    document = cleaning_graph(version_id)
    pipeline = create_pipeline(client, document)

    # 9 rows; one has no region, then one amount is negative, then one order repeats.
    assert count(client, pipeline["id"], document, "has_region") == {
        "node_id": "has_region",
        "inputs": [{"handle": "input", "node_id": "src", "rows": 9}],
        "output_rows": 8,
    }
    assert count(client, pipeline["id"], document, "positive")["output_rows"] == 7
    assert count(client, pipeline["id"], document, "dedupe")["output_rows"] == 6
    by_region = count(client, pipeline["id"], document, "by_region")
    assert (by_region["inputs"][0]["rows"], by_region["output_rows"]) == (6, 3)
    # A result node: what it would store.
    assert count(client, pipeline["id"], document, "out") == {
        "node_id": "out",
        "inputs": [{"handle": "input", "node_id": "by_region", "rows": 3}],
        "output_rows": 3,
    }


def test_a_source_is_counted_without_reading_it(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    version_id = import_sales(client)["version"]["id"]
    document = cleaning_graph(version_id)
    pipeline = create_pipeline(client, document)

    def no_reading(self: AnalyticsStore, *args: object, **kwargs: object) -> pl.DataFrame:
        raise AssertionError("the table was read")

    monkeypatch.setattr(AnalyticsStore, "read_frame", no_reading)

    assert count(client, pipeline["id"], document, "src") == {
        "node_id": "src",
        "inputs": [],
        "output_rows": 9,
    }


def test_counts_of_an_unfinished_graph(client: TestClient, app: FastAPI) -> None:
    version_id = import_sales(client)["version"]["id"]
    document = graph(
        [
            source("src", version_id),
            {"id": "f", "type": "filter", "params": {"column": "amount", "operator": "gt"}},
            source("empty", None),
            {"id": "keep", "type": "select", "params": {"columns": ["region"]}},
            {"id": "lonely", "type": "sort", "params": {"keys": []}},
        ],
        [edge("src", "f"), edge("empty", "keep")],
    )
    pipeline = create_pipeline(client, document)

    # The filter has no value yet: its input is known, its output is not.
    assert count(client, pipeline["id"], document, "f") == {
        "node_id": "f",
        "inputs": [{"handle": "input", "node_id": "src", "rows": 9}],
        "output_rows": None,
    }
    # Nothing to count yet: answered without taking a turn.
    gate = app.state.row_count_gate
    assert gate._turn.acquire(blocking=False)
    try:
        assert count(client, pipeline["id"], document, "keep") == {
            "node_id": "keep",
            "inputs": [{"handle": "input", "node_id": "empty", "rows": None}],
            "output_rows": None,
        }
        assert count(client, pipeline["id"], document, "lonely") == {
            "node_id": "lonely",
            "inputs": [],
            "output_rows": None,
        }
    finally:
        gate._turn.release()


def test_join_counts_and_the_join_limit(client: TestClient, app: FastAPI) -> None:
    sales = import_sales(client)["version"]["id"]
    products = import_sales(client, PRODUCTS_CSV, "managers.csv")["version"]["id"]
    document = graph(
        [
            source("s", sales),
            source("p", products),
            {
                "id": "j",
                "type": "join",
                "params": {"how": "inner", "keys": [{"left": "region", "right": "region"}]},
            },
            {"id": "o", "type": "output", "params": {"dataset_name": "결합"}},
        ],
        [edge("s", "j", "left"), edge("p", "j", "right"), edge("j", "o")],
    )
    pipeline = create_pipeline(client, document)

    # 서울 3 x 1 + 부산 3 x 2 = 9 rows.
    assert count(client, pipeline["id"], document, "j") == {
        "node_id": "j",
        "inputs": [
            {"handle": "left", "node_id": "s", "rows": 9},
            {"handle": "right", "node_id": "p", "rows": 3},
        ],
        "output_rows": 9,
    }
    assert count(client, pipeline["id"], document, "o")["output_rows"] == 9

    app.state.settings.pipeline_max_join_rows = 5
    response = client.post(
        f"/api/v1/pipelines/{pipeline['id']}/row-counts",
        json={"graph": document, "node_id": "o"},
    )
    assert response.status_code == 413
    assert response.json()["error"]["code"] == "RESOURCE_LIMIT"


def test_counting_stops_at_the_time_limit(client: TestClient, app: FastAPI) -> None:
    version_id = import_sales(client)["version"]["id"]
    document = cleaning_graph(version_id)
    pipeline = create_pipeline(client, document)
    app.state.settings.sql_timeout_seconds = 1e-9

    response = client.post(
        f"/api/v1/pipelines/{pipeline['id']}/row-counts",
        json={"graph": document, "node_id": "by_region"},
    )

    assert response.status_code == 408
    assert response.json()["error"]["code"] == "RESOURCE_LIMIT"


def test_a_superseded_count_answers_409(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    version_id = import_sales(client)["version"]["id"]
    document = cleaning_graph(version_id)
    pipeline = create_pipeline(client, document)

    def superseded(*args: object, **kwargs: object) -> dict[str, int]:
        raise JobCancelled("user")

    monkeypatch.setattr(transformations, "_count_rows", superseded)
    response = client.post(
        f"/api/v1/pipelines/{pipeline['id']}/row-counts",
        json={"graph": document, "node_id": "positive"},
    )

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "CANCELLED"


def test_row_count_requests_are_checked(client: TestClient) -> None:
    version_id = import_sales(client)["version"]["id"]
    document = cleaning_graph(version_id)
    pipeline = create_pipeline(client, document)

    unknown_node = client.post(
        f"/api/v1/pipelines/{pipeline['id']}/row-counts",
        json={"graph": document, "node_id": "ghost"},
    )
    assert unknown_node.status_code == 422
    assert unknown_node.json()["error"]["details"][0]["field"] == "node_id"

    unknown_pipeline = client.post(
        "/api/v1/pipelines/00000000-0000-0000-0000-000000000000/row-counts",
        json={"graph": document, "node_id": "src"},
    )
    assert unknown_pipeline.status_code == 404

    bad_id = client.post(
        f"/api/v1/pipelines/{pipeline['id']}/row-counts",
        json={"graph": document, "node_id": "../x"},
    )
    assert bad_id.status_code == 422


def test_counting_stores_nothing(client: TestClient, app: FastAPI) -> None:
    version_id = import_sales(client)["version"]["id"]
    document = cleaning_graph(version_id)
    pipeline = create_pipeline(client, document)
    tables = app.state.analytics_store.list_tables()
    datasets = client.get("/api/v1/datasets").json()["total"]

    count(client, pipeline["id"], document, "out")

    assert app.state.analytics_store.list_tables() == tables
    assert client.get("/api/v1/datasets").json()["total"] == datasets
    assert client.get(f"/api/v1/pipelines/{pipeline['id']}/runs").json()["items"] == []


# --- the gate ----------------------------------------------------------------


def test_a_newer_count_stops_the_older_one() -> None:
    gate = RowCountGate()
    second: dict[str, Any] = {}

    with gate.slot(1.0) as first:

        def ask_again() -> None:
            with gate.slot(5.0) as token:
                second["cancelled"] = token.cancelled

        thread = threading.Thread(target=ask_again)
        thread.start()
        deadline = time.monotonic() + 5
        while not first.cancelled and time.monotonic() < deadline:
            time.sleep(0.01)
        assert first.cancelled
        with pytest.raises(JobCancelled):
            first.raise_if_cancelled()
    thread.join(5)

    assert second == {"cancelled": False}


def test_a_count_that_cannot_get_its_turn_is_refused() -> None:
    gate = RowCountGate()
    gate._turn.acquire()
    try:
        with pytest.raises(AppError) as refused, gate.slot(0.05):
            pass
    finally:
        gate._turn.release()

    assert refused.value.status_code == 429
