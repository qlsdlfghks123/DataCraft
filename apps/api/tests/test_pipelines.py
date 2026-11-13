"""Pipelines end to end: save, validate, run, provenance, failure and restart (MVP gate)."""

from __future__ import annotations

import itertools
import time
from typing import Any

import polars as pl
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.analytics_store import AnalyticsStore
from app.db.models import (
    Dataset,
    DatasetVersion,
    JobStatus,
    PipelineRevision,
    PipelineRun,
)
from app.db.types import new_id, utcnow
from app.main import create_app
from app.schemas.common import ErrorResponse
from tests.conftest import BROWSER_HEADERS, WEB_ORIGIN

SALES_CSV = (
    "order_id,region,amount,channel\n"
    "1,서울,1200,web\n"
    "2,부산,800,store\n"
    "2,부산,800,store\n"
    "3,,,web\n"
    "4,서울,300,web\n"
    "5,대구,-50,store\n"
    "6,부산,450,\n"
    "7,서울,,web\n"
    "8,대구,700,store\n"
).encode()

RUN_KEYS = {
    "id",
    "pipeline_id",
    "revision_id",
    "revision_number",
    "status",
    "progress",
    "cancel_requested",
    "retry_of",
    "warnings",
    "inputs",
    "output_dataset_id",
    "output_version_id",
    "reused_existing_version",
    "row_count",
    "error_code",
    "error_message",
    "started_at",
    "ended_at",
}


def import_sales(
    client: TestClient, content: bytes = SALES_CSV, name: str = "sales.csv"
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/datasets/import",
        files={"file": (name, content, "text/csv")},
        data={"duplicate": "allow"},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def cleaning_graph(
    version_id: str, *, output: str = "지역별 매출", min_amount: int = 0
) -> dict[str, Any]:
    """source -> not_null -> fill_null -> filter -> drop_duplicates -> group_by -> output."""
    nodes = [
        {"id": "src", "type": "source", "params": {"dataset_version_id": version_id}},
        {
            "id": "has_region",
            "type": "filter",
            "params": {"column": "region", "operator": "not_null"},
        },
        {"id": "fill", "type": "fill_null", "params": {"column": "amount", "value": 0}},
        {
            "id": "positive",
            "type": "filter",
            "params": {"column": "amount", "operator": "gte", "value": min_amount},
        },
        {"id": "dedupe", "type": "drop_duplicates", "params": {"subset": ["order_id"]}},
        {
            "id": "by_region",
            "type": "group_by",
            "params": {
                "keys": ["region"],
                "aggregations": [
                    {"function": "sum", "column": "amount", "alias": "total"},
                    {"function": "count", "alias": "orders"},
                ],
            },
        },
        {"id": "out", "type": "output", "params": {"dataset_name": output}},
    ]
    ids = [node["id"] for node in nodes]
    edges = [
        {"source": a, "target": b, "target_handle": "input"} for a, b in itertools.pairwise(ids)
    ]
    return {"schema_version": 1, "nodes": nodes, "edges": edges, "settings": {}}


def create_pipeline(
    client: TestClient, graph: dict[str, Any], name: str = "매출 정리"
) -> dict[str, Any]:
    response = client.post("/api/v1/pipelines", json={"name": name, "graph": graph})
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


FINAL_STATUSES = {"succeeded", "failed", "interrupted", "cancelled"}


def start(client: TestClient, pipeline_id: str, **body: Any) -> Response:
    """Ask for a run. Answers at once: 202 with the queued run, or a refusal."""
    return client.post(f"/api/v1/pipelines/{pipeline_id}/run", json=body or None)


def wait_for_run(client: TestClient, run_id: str, timeout: float = 60.0) -> dict[str, Any]:
    """Poll a run, as the editor does, until it has finished."""
    deadline = time.monotonic() + timeout
    while True:
        body: dict[str, Any] = client.get(f"/api/v1/pipeline-runs/{run_id}").json()
        if body["status"] in FINAL_STATUSES:
            return body
        if time.monotonic() > deadline:
            raise AssertionError(f"run did not finish: {body['status']}")
        time.sleep(0.01)


def run(client: TestClient, pipeline_id: str, **body: Any) -> dict[str, Any]:
    """Start a run and wait for its outcome."""
    response = start(client, pipeline_id, **body)
    assert response.status_code == 202, response.text
    return wait_for_run(client, response.json()["id"])


def preview(client: TestClient, dataset_id: str, version_id: str) -> list[list[Any]]:
    response = client.get(f"/api/v1/datasets/{dataset_id}/versions/{version_id}/preview")
    assert response.status_code == 200, response.text
    rows: list[list[Any]] = response.json()["rows"]
    return rows


def session_of(app: FastAPI) -> Session:
    session: Session = app.state.session_factory()
    return session


def boot(settings: Settings) -> TestClient:
    return TestClient(create_app(settings), base_url=WEB_ORIGIN, headers=BROWSER_HEADERS)


# --- save and revise --------------------------------------------------------


def test_create_get_and_list_pipeline(client: TestClient) -> None:
    source = import_sales(client)
    graph = cleaning_graph(source["version"]["id"])

    created = create_pipeline(client, graph)

    assert set(created) == {
        "id",
        "name",
        "description",
        "created_at",
        "updated_at",
        "current_revision",
    }
    assert created["current_revision"]["revision_number"] == 1
    assert [n["id"] for n in created["current_revision"]["graph"]["nodes"]] == [
        n["id"] for n in graph["nodes"]
    ]
    assert client.get(f"/api/v1/pipelines/{created['id']}").json() == created

    listing = client.get("/api/v1/pipelines").json()
    assert (listing["total"], len(listing["items"])) == (1, 1)
    assert listing["items"][0]["revision_number"] == 1
    assert listing["items"][0]["last_run"] is None


def test_graph_roundtrips_exactly(client: TestClient) -> None:
    graph = cleaning_graph(new_id())
    graph["settings"] = {"on_null_comparison": "include"}

    created = create_pipeline(client, graph)

    assert created["current_revision"]["graph"]["settings"] == {"on_null_comparison": "include"}
    assert created["current_revision"]["graph"]["edges"] == graph["edges"]


def test_saving_a_changed_graph_creates_a_new_immutable_revision(
    client: TestClient, app: FastAPI
) -> None:
    source = import_sales(client)
    pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]))
    first_revision = pipeline["current_revision"]

    unchanged = client.put(
        f"/api/v1/pipelines/{pipeline['id']}",
        json={"graph": cleaning_graph(source["version"]["id"])},
    ).json()
    assert unchanged["current_revision"]["id"] == first_revision["id"]

    changed = client.put(
        f"/api/v1/pipelines/{pipeline['id']}",
        json={
            "name": "매출 정리 v2",
            "graph": cleaning_graph(source["version"]["id"], min_amount=500),
        },
    ).json()
    assert changed["name"] == "매출 정리 v2"
    assert changed["current_revision"]["revision_number"] == 2
    assert changed["current_revision"]["id"] != first_revision["id"]

    with session_of(app) as session:
        revisions = (
            session.execute(select(PipelineRevision).order_by(PipelineRevision.revision_number))
            .scalars()
            .all()
        )
        assert [r.revision_number for r in revisions] == [1, 2]
        # The first revision still holds exactly what was saved.
        assert revisions[0].graph_json["nodes"][3]["params"]["value"] == 0
        with pytest.raises(IntegrityError, match="immutable"):
            session.execute(text("UPDATE pipeline_revision SET graph_json = '{}'"))


def test_pipeline_names_are_unique_and_validated(client: TestClient) -> None:
    graph = cleaning_graph(new_id())
    create_pipeline(client, graph, name="정리")

    duplicate = client.post("/api/v1/pipelines", json={"name": "정리", "graph": graph})
    assert duplicate.status_code == 409
    assert ErrorResponse.model_validate(duplicate.json()).error.code == "CONFLICT"

    for bad in ("   ", "x" * 201, "bad\x00name"):
        response = client.post("/api/v1/pipelines", json={"name": bad, "graph": graph})
        assert response.status_code == 422, bad


@pytest.mark.parametrize(
    "mutate",
    [
        lambda g: g["nodes"].append({"id": "x", "type": "python", "params": {"code": "1"}}),
        lambda g: g["nodes"][1]["params"].update({"expression": "amount > 0"}),
        lambda g: g.update({"schema_version": 99}),
        lambda g: g.update({"exec": "rm -rf"}),
        lambda g: g["edges"].append({"source": "src", "target": "out", "target_handle": "IN PUT"}),
    ],
    ids=["unknown-node-type", "expression-param", "schema-version", "extra-key", "bad-handle"],
)
def test_malformed_graph_documents_are_never_saved(client: TestClient, mutate: Any) -> None:
    graph = cleaning_graph(new_id())
    mutate(graph)

    response = client.post("/api/v1/pipelines", json={"name": "bad", "graph": graph})

    assert response.status_code == 422
    assert client.get("/api/v1/pipelines").json()["total"] == 0


# --- run and publish --------------------------------------------------------


def test_run_publishes_an_immutable_result_and_leaves_the_source_untouched(
    client: TestClient, app: FastAPI
) -> None:
    source = import_sales(client)
    source_dataset, source_version = source["dataset"]["id"], source["version"]["id"]
    source_rows_before = preview(client, source_dataset, source_version)
    pipeline = create_pipeline(client, cleaning_graph(source_version))

    queued = start(client, pipeline["id"])
    assert queued.status_code == 202, queued.text
    assert set(queued.json()) == RUN_KEYS
    assert queued.json()["status"] in {"queued", "running", "succeeded"}

    result = wait_for_run(client, queued.json()["id"])
    assert set(result) == RUN_KEYS
    assert (result["status"], result["row_count"], result["reused_existing_version"]) == (
        "succeeded",
        3,
        False,
    )
    assert result["error_code"] is None
    assert result["ended_at"] is not None
    assert result["progress"] == {
        "stage": "storing",
        "completed_steps": 3,
        "total_steps": 3,
        "percent": 100,
    }
    assert (result["warnings"], result["retry_of"], result["cancel_requested"]) == ([], None, False)

    # The result is a normal published dataset version.
    rows = preview(client, result["output_dataset_id"], result["output_version_id"])
    assert rows == [["서울", 1500, 3], ["부산", 1250, 2], ["대구", 700, 1]]
    detail = client.get(f"/api/v1/datasets/{result['output_dataset_id']}").json()
    assert detail["name"] == "지역별 매출"
    version = detail["versions"][0]
    assert [(c["name"], c["type"]) for c in version["columns"]] == [
        ("region", "string"),
        ("total", "integer"),
        ("orders", "integer"),
    ]

    # The source dataset is exactly as it was.
    assert preview(client, source_dataset, source_version) == source_rows_before
    source_detail = client.get(f"/api/v1/datasets/{source_dataset}").json()
    assert len(source_detail["versions"]) == 1
    assert source_detail["versions"][0]["content_sha256"] == source["version"]["content_sha256"]
    with session_of(app) as session:
        assert session.get(DatasetVersion, source_version).status == "ready"  # type: ignore[union-attr]


def test_run_records_provenance(client: TestClient, app: FastAPI) -> None:
    source = import_sales(client)
    pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]))

    result = run(client, pipeline["id"])

    assert result["pipeline_id"] == pipeline["id"]
    assert result["revision_id"] == pipeline["current_revision"]["id"]
    assert result["revision_number"] == 1
    assert result["inputs"] == [{"node_id": "src", "dataset_version_id": source["version"]["id"]}]
    assert client.get(f"/api/v1/pipeline-runs/{result['id']}").json() == result
    assert client.get(f"/api/v1/pipelines/{pipeline['id']}/runs").json()["items"] == [result]
    assert client.get("/api/v1/pipelines").json()["items"][0]["last_run"] == result

    output = client.get(
        f"/api/v1/datasets/{result['output_dataset_id']}/versions/{result['output_version_id']}/schema"
    ).json()
    assert output["source"] == {
        "format": "pipeline",
        "pipeline_id": pipeline["id"],
        "revision_id": result["revision_id"],
        "revision_number": 1,
        "run_id": result["id"],
    }
    assert output["parent_version_id"] == source["version"]["id"]
    assert output["source_file"] is None

    with session_of(app) as session, pytest.raises(IntegrityError, match="final"):
        session.execute(text("UPDATE pipeline_run SET status = 'running'"))


def test_same_inputs_and_settings_give_an_equal_result(client: TestClient, app: FastAPI) -> None:
    source = import_sales(client)
    pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]))

    first = run(client, pipeline["id"])
    second = run(client, pipeline["id"])
    third = run(client, pipeline["id"])

    # Equal result: the existing version is reused instead of storing a copy.
    assert second["status"] == third["status"] == "succeeded"
    assert second["output_version_id"] == third["output_version_id"] == first["output_version_id"]
    assert (second["reused_existing_version"], second["row_count"]) == (True, 3)
    assert len({first["id"], second["id"], third["id"]}) == 3
    detail = client.get(f"/api/v1/datasets/{first['output_dataset_id']}").json()
    assert len(detail["versions"]) == 1
    assert len(app.state.analytics_store.list_tables()) == 2


def test_changed_pipeline_publishes_the_next_version(client: TestClient) -> None:
    source = import_sales(client)
    version_id = source["version"]["id"]
    pipeline = create_pipeline(client, cleaning_graph(version_id))
    first = run(client, pipeline["id"])

    client.put(
        f"/api/v1/pipelines/{pipeline['id']}",
        json={"graph": cleaning_graph(version_id, min_amount=500)},
    )
    second = run(client, pipeline["id"])

    assert second["revision_number"] == 2
    assert second["output_dataset_id"] == first["output_dataset_id"]
    assert second["output_version_id"] != first["output_version_id"]
    assert preview(client, second["output_dataset_id"], second["output_version_id"]) == [
        ["서울", 1200, 1],
        ["부산", 800, 1],
        ["대구", 700, 1],
    ]
    # Version 1 still holds the first result.
    assert preview(client, first["output_dataset_id"], first["output_version_id"]) == [
        ["서울", 1500, 3],
        ["부산", 1250, 2],
        ["대구", 700, 1],
    ]
    detail = client.get(f"/api/v1/datasets/{first['output_dataset_id']}").json()
    assert [v["version_number"] for v in detail["versions"]] == [2, 1]


def test_an_older_revision_can_be_run_again(client: TestClient) -> None:
    source = import_sales(client)
    version_id = source["version"]["id"]
    pipeline = create_pipeline(client, cleaning_graph(version_id, output="a"))
    first_revision = pipeline["current_revision"]["id"]
    client.put(
        f"/api/v1/pipelines/{pipeline['id']}",
        json={"graph": cleaning_graph(version_id, output="a", min_amount=500)},
    )

    old = run(client, pipeline["id"], revision_id=first_revision)

    assert (old["status"], old["revision_number"], old["row_count"]) == ("succeeded", 1, 3)
    assert start(client, pipeline["id"], revision_id=new_id()).status_code == 404


def test_null_policy_setting_changes_the_result(client: TestClient) -> None:
    source = import_sales(client)

    def run_with(policy: str) -> list[list[Any]]:
        graph = {
            "schema_version": 1,
            "nodes": [
                {
                    "id": "s",
                    "type": "source",
                    "params": {"dataset_version_id": source["version"]["id"]},
                },
                {
                    "id": "f",
                    "type": "filter",
                    "params": {"column": "amount", "operator": "gt", "value": 700},
                },
                {"id": "c", "type": "select", "params": {"columns": ["order_id"]}},
                {"id": "o", "type": "output", "params": {"dataset_name": f"big-{policy}"}},
            ],
            "edges": [
                {"source": "s", "target": "f"},
                {"source": "f", "target": "c"},
                {"source": "c", "target": "o"},
            ],
            "settings": {"on_null_comparison": policy},
        }
        pipeline = create_pipeline(client, graph, name=f"p-{policy}")
        result = run(client, pipeline["id"])
        return preview(client, result["output_dataset_id"], result["output_version_id"])

    assert run_with("exclude") == [[1], [2], [2]]
    assert run_with("include") == [[1], [2], [2], [3], [7]]


def test_result_with_no_rows_is_a_valid_dataset(client: TestClient) -> None:
    source = import_sales(client)
    pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"], min_amount=10**9))

    result = run(client, pipeline["id"])

    assert (result["status"], result["row_count"]) == ("succeeded", 0)
    assert preview(client, result["output_dataset_id"], result["output_version_id"]) == []


# --- validation -------------------------------------------------------------


def test_validate_reports_output_schema(client: TestClient) -> None:
    source = import_sales(client)
    pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]))

    body = client.post(f"/api/v1/pipelines/{pipeline['id']}/validate").json()

    result_columns = [
        {"name": "region", "type": "string"},
        {"name": "total", "type": "integer"},
        {"name": "orders", "type": "integer"},
    ]
    source_columns = [
        {"name": "order_id", "type": "integer"},
        {"name": "region", "type": "string"},
        {"name": "amount", "type": "integer"},
        {"name": "channel", "type": "string"},
    ]
    assert set(body) == {"valid", "issues", "output_columns", "node_schemas", "execution_order"}
    assert (body["valid"], body["issues"], body["output_columns"]) == (True, [], result_columns)
    assert body["execution_order"] == [
        "src",
        "has_region",
        "fill",
        "positive",
        "dedupe",
        "by_region",
        "out",
    ]
    # Every node reports the columns it produces, so the editor can offer choices.
    assert body["node_schemas"] == {
        "src": source_columns,
        "has_region": source_columns,
        "fill": source_columns,
        "positive": source_columns,
        "dedupe": source_columns,
        "by_region": result_columns,
        "out": result_columns,
    }


def test_validation_types_as_much_of_a_broken_graph_as_possible(client: TestClient) -> None:
    source = import_sales(client)
    graph = cleaning_graph(source["version"]["id"])
    graph["nodes"][3]["params"]["column"] = "nope"  # the 'positive' filter
    pipeline = create_pipeline(client, graph)

    body = client.post(f"/api/v1/pipelines/{pipeline['id']}/validate").json()

    assert body["valid"] is False
    assert body["output_columns"] == []
    # Reported once, at the node that has the problem - not again downstream.
    assert [(i["node_id"], i["field"]) for i in body["issues"]] == [("positive", "column")]
    assert set(body["node_schemas"]) == {"src", "has_region", "fill"}


def test_cycle_is_named_and_the_rest_of_the_graph_is_still_typed(client: TestClient) -> None:
    source = import_sales(client)
    graph = cleaning_graph(source["version"]["id"])
    # ``fill`` already has an input, so this edge also breaks a port rule.
    graph["edges"].append({"source": "dedupe", "target": "fill", "target_handle": "input"})
    pipeline = create_pipeline(client, graph)

    body = client.post(f"/api/v1/pipelines/{pipeline['id']}/validate").json()

    assert (body["valid"], body["execution_order"], body["output_columns"]) == (False, [], [])
    cycles = [issue for issue in body["issues"] if issue["code"] == "PIPELINE_CYCLE"]
    assert [(issue["node_id"], issue["field"]) for issue in cycles] == [("fill", None)]
    assert "fill → positive → dedupe → fill" in cycles[0]["message"]
    # Nodes before the loop keep their columns; nodes on or after it have none.
    assert set(body["node_schemas"]) == {"src", "has_region"}

    response = start(client, pipeline["id"])
    assert response.status_code == 422
    assert ErrorResponse.model_validate(response.json()).error.code == "PIPELINE_CYCLE"


def test_unfinished_draft_can_be_saved_and_reopened_but_not_run(client: TestClient) -> None:
    draft = {
        "schema_version": 1,
        "nodes": [
            {"id": "s", "type": "source", "params": {}, "position": {"x": 0, "y": 0}},
            {"id": "f", "type": "filter", "params": {}, "position": {"x": 240, "y": 10.5}},
            {"id": "g", "type": "group_by", "params": {}},
            {"id": "o", "type": "output", "params": {}},
        ],
        "edges": [{"source": "s", "target": "f"}],
    }

    pipeline = create_pipeline(client, draft, name="초안")

    saved = client.get(f"/api/v1/pipelines/{pipeline['id']}").json()["current_revision"]["graph"]
    assert [(n["id"], n["position"]) for n in saved["nodes"]] == [
        ("s", {"x": 0.0, "y": 0.0}),
        ("f", {"x": 240.0, "y": 10.5}),
        ("g", None),
        ("o", None),
    ]
    assert saved["edges"] == [{"source": "s", "target": "f", "target_handle": "input"}]

    validation = client.post(f"/api/v1/pipelines/{pipeline['id']}/validate").json()
    assert validation["valid"] is False
    assert ("s", "dataset_version_id") in {(i["node_id"], i["field"]) for i in validation["issues"]}
    assert start(client, pipeline["id"]).status_code == 422
    assert client.get("/api/v1/datasets").json()["total"] == 0


def invalid_graphs(version_id: str) -> dict[str, tuple[dict[str, Any], str, str | None]]:
    """name -> (graph, expected issue code, node the issue points at)."""
    base = cleaning_graph(version_id)

    def variant(change: Any) -> dict[str, Any]:
        graph = cleaning_graph(version_id)
        change(graph)
        return graph

    return {
        "cycle": (
            variant(lambda g: g["edges"].append({"source": "dedupe", "target": "fill"})),
            "PIPELINE_CYCLE",
            "fill",
        ),
        "two-node-cycle": (
            {
                "schema_version": 1,
                "nodes": [
                    {"id": "a", "type": "drop_duplicates", "params": {}},
                    {"id": "b", "type": "drop_duplicates", "params": {}},
                    {"id": "s", "type": "source", "params": {"dataset_version_id": version_id}},
                    {"id": "o", "type": "output", "params": {"dataset_name": "x"}},
                ],
                "edges": [
                    {"source": "a", "target": "b"},
                    {"source": "b", "target": "a"},
                    {"source": "s", "target": "o"},
                ],
            },
            "PIPELINE_CYCLE",
            None,
        ),
        "self-loop": (
            variant(lambda g: g["edges"].append({"source": "fill", "target": "fill"})),
            "PIPELINE_CYCLE",
            "fill",
        ),
        "missing-input": (variant(lambda g: g["edges"].pop(0)), "PIPELINE_INVALID", "has_region"),
        "unknown-column": (
            variant(lambda g: g["nodes"][1]["params"].update({"column": "nope"})),
            "PIPELINE_INVALID",
            "has_region",
        ),
        "type-mismatch": (
            variant(lambda g: g["nodes"][3]["params"].update({"value": "0"})),
            "PIPELINE_INVALID",
            "positive",
        ),
        "column-removed-upstream": (
            variant(
                lambda g: g["nodes"][5]["params"].update(
                    {"aggregations": [{"function": "sum", "column": "channel"}]}
                )
            ),
            "PIPELINE_INVALID",
            "by_region",
        ),
        "no-output": (
            {"schema_version": 1, "nodes": base["nodes"][:1], "edges": []},
            "PIPELINE_INVALID",
            None,
        ),
        "unknown-source": (
            variant(lambda g: g["nodes"][0]["params"].update({"dataset_version_id": new_id()})),
            "PIPELINE_INVALID",
            "src",
        ),
        "dangling-edge": (
            variant(lambda g: g["edges"].append({"source": "ghost", "target": "out"})),
            "PIPELINE_INVALID",
            None,
        ),
        "empty": ({"schema_version": 1, "nodes": [], "edges": []}, "PIPELINE_INVALID", None),
    }


INVALID_NAMES = list(invalid_graphs("00000000-0000-0000-0000-000000000000"))


@pytest.mark.parametrize("case", INVALID_NAMES)
def test_invalid_graphs_are_rejected_before_any_data_is_processed(
    client: TestClient, app: FastAPI, case: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = import_sales(client)
    graph, expected_code, expected_node = invalid_graphs(source["version"]["id"])[case]
    pipeline = create_pipeline(client, graph)
    tables_before = app.state.analytics_store.list_tables()

    def no_data_access(self: AnalyticsStore, *args: object, **kwargs: object) -> pl.DataFrame:
        raise AssertionError("data was read for an invalid graph")

    monkeypatch.setattr(AnalyticsStore, "read_frame", no_data_access)

    validation = client.post(f"/api/v1/pipelines/{pipeline['id']}/validate").json()
    assert validation["valid"] is False
    assert validation["output_columns"] == []
    assert expected_code in {issue["code"] for issue in validation["issues"]}
    if expected_node is not None:
        assert expected_node in {issue["node_id"] for issue in validation["issues"]}

    response = start(client, pipeline["id"])
    assert response.status_code == 422
    error = ErrorResponse.model_validate(response.json()).error
    assert error.code in {"PIPELINE_INVALID", "PIPELINE_CYCLE"}
    assert error.details

    # Nothing was published and the failed run is on record.
    assert app.state.analytics_store.list_tables() == tables_before
    (failed,) = client.get(f"/api/v1/pipelines/{pipeline['id']}/runs").json()["items"]
    assert (failed["status"], failed["output_version_id"]) == ("failed", None)
    assert failed["error_code"] in {"PIPELINE_INVALID", "PIPELINE_CYCLE"}
    # It was never queued, so it has no progress.
    assert failed["progress"] is None


def test_unsaved_graph_can_be_validated(client: TestClient) -> None:
    source = import_sales(client)
    pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]))
    draft = cleaning_graph(source["version"]["id"])
    draft["nodes"][1]["params"]["column"] = "nope"

    body = client.post(f"/api/v1/pipelines/{pipeline['id']}/validate", json={"graph": draft}).json()

    assert body["valid"] is False
    assert [(i["node_id"], i["field"]) for i in body["issues"]] == [("has_region", "column")]
    # The saved revision is unaffected.
    assert client.post(f"/api/v1/pipelines/{pipeline['id']}/validate").json()["valid"] is True


def test_archived_source_is_not_usable(client: TestClient, app: FastAPI) -> None:
    source = import_sales(client)
    pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]))
    with session_of(app) as session:
        session.get(Dataset, source["dataset"]["id"]).archived_at = utcnow()  # type: ignore[union-attr]
        session.commit()

    assert start(client, pipeline["id"]).status_code == 422


# --- failure and cleanup ----------------------------------------------------


def test_runtime_failure_publishes_nothing(client: TestClient, app: FastAPI) -> None:
    big = f"k,n\na,{2**62}\na,{2**62}\n".encode()
    source = import_sales(client, big, "big.csv")
    graph = {
        "schema_version": 1,
        "nodes": [
            {
                "id": "s",
                "type": "source",
                "params": {"dataset_version_id": source["version"]["id"]},
            },
            {
                "id": "g",
                "type": "group_by",
                "params": {"keys": ["k"], "aggregations": [{"function": "sum", "column": "n"}]},
            },
            {"id": "o", "type": "output", "params": {"dataset_name": "overflow"}},
        ],
        "edges": [{"source": "s", "target": "g"}, {"source": "g", "target": "o"}],
    }
    pipeline = create_pipeline(client, graph)

    failed = run(client, pipeline["id"])

    assert (failed["status"], failed["error_code"]) == ("failed", "PIPELINE_FAILED")
    assert failed["error_message"]
    assert (failed["output_version_id"], failed["row_count"]) == (None, None)
    assert failed["progress"]["percent"] < 100
    assert len(app.state.analytics_store.list_tables()) == 1
    assert client.get("/api/v1/datasets").json()["total"] == 1
    assert client.get(f"/api/v1/pipelines/{pipeline['id']}/runs").json()["items"] == [failed]


def test_storage_failure_during_publish_is_compensated(
    app: FastAPI, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    with TestClient(
        app, base_url=WEB_ORIGIN, headers=BROWSER_HEADERS, raise_server_exceptions=False
    ) as client:
        source = import_sales(client)
        pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]))

        def fail(self: AnalyticsStore, *args: object, **kwargs: object) -> int:
            raise RuntimeError(f"disk failure at {settings.storage_dir}")

        monkeypatch.setattr(AnalyticsStore, "create_table", fail)
        crashed = run(client, pipeline["id"])
        monkeypatch.undo()

        assert (crashed["status"], crashed["error_code"]) == ("failed", "INTERNAL_ERROR")
        assert str(settings.storage_dir) not in str(crashed)
        with session_of(app) as session:
            assert session.execute(select(Dataset.name)).scalars().all() == ["sales"]
            statuses = session.execute(select(DatasetVersion.status)).scalars().all()
            assert statuses == ["ready"]
            (failed,) = session.execute(select(PipelineRun)).scalars().all()
            assert (failed.status, failed.error_code) == ("failed", "INTERNAL_ERROR")
            assert str(settings.storage_dir) not in (failed.error_message or "")
        assert len(app.state.analytics_store.list_tables()) == 1

        # Retrying the same run succeeds once the failure is gone.
        retry = client.post(f"/api/v1/pipeline-runs/{crashed['id']}/retry")
        assert retry.status_code == 202, retry.text
        retried = wait_for_run(client, retry.json()["id"])
        assert (retried["status"], retried["retry_of"]) == ("succeeded", crashed["id"])


def test_result_row_limit(tmp_path: Any) -> None:
    settings = Settings(storage_dir=tmp_path / "storage", max_import_rows=9)
    with boot(settings) as client:
        source = import_sales(client)
        graph: dict[str, Any] = {
            "schema_version": 1,
            "nodes": [
                {
                    "id": "s",
                    "type": "source",
                    "params": {"dataset_version_id": source["version"]["id"]},
                },
                {"id": "o", "type": "output", "params": {"dataset_name": "copy"}},
            ],
            "edges": [{"source": "s", "target": "o"}],
        }
        pipeline = create_pipeline(client, graph)
        assert run(client, pipeline["id"])["row_count"] == 9

        client.app.state.settings.max_import_rows = 8  # type: ignore[attr-defined]
        graph["nodes"][1]["params"]["dataset_name"] = "copy2"
        client.put(f"/api/v1/pipelines/{pipeline['id']}", json={"graph": graph})
        too_big = run(client, pipeline["id"])
        assert (too_big["status"], too_big["error_code"]) == ("failed", "RESOURCE_LIMIT")
        assert "8" in too_big["error_message"]
        assert client.get("/api/v1/datasets").json()["total"] == 2


def test_unknown_and_malformed_ids(client: TestClient) -> None:
    assert client.get(f"/api/v1/pipelines/{new_id()}").status_code == 404
    assert client.post(f"/api/v1/pipelines/{new_id()}/run").status_code == 404
    assert client.get(f"/api/v1/pipeline-runs/{new_id()}").status_code == 404
    assert client.get("/api/v1/pipelines/not-a-uuid").status_code == 422
    assert client.post("/api/v1/pipelines/x/run").status_code == 422


# --- restart ----------------------------------------------------------------


def test_pipelines_runs_and_results_survive_restart(settings: Settings) -> None:
    with boot(settings) as client:
        source = import_sales(client)
        pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]))
        result = run(client, pipeline["id"])

    with boot(settings) as client:
        assert client.get(f"/api/v1/pipelines/{pipeline['id']}").json() == pipeline
        assert client.get(f"/api/v1/pipeline-runs/{result['id']}").json() == result
        assert preview(client, result["output_dataset_id"], result["output_version_id"]) == [
            ["서울", 1500, 3],
            ["부산", 1250, 2],
            ["대구", 700, 1],
        ]
        assert client.get("/api/v1/health").json()["status"] == "ok"
        # Running again after the restart still gives the equal result.
        again = run(client, pipeline["id"])
        assert again["output_version_id"] == result["output_version_id"]
        assert again["reused_existing_version"] is True


def test_startup_interrupts_unfinished_runs(settings: Settings) -> None:
    with boot(settings) as client:
        app: FastAPI = client.app  # type: ignore[assignment]
        source = import_sales(client)
        pipeline = create_pipeline(client, cleaning_graph(source["version"]["id"]))
        with session_of(app) as session:
            stuck = PipelineRun(
                id=new_id(),
                revision_id=pipeline["current_revision"]["id"],
                status=JobStatus.RUNNING.value,
            )
            session.add(stuck)
            session.commit()
            stuck_id = stuck.id

    with boot(settings) as client:
        body = client.get(f"/api/v1/pipeline-runs/{stuck_id}").json()
        assert (body["status"], body["error_code"]) == ("interrupted", "INTERRUPTED")
        assert body["ended_at"] is not None
        assert body["output_version_id"] is None
        assert run(client, pipeline["id"])["status"] == "succeeded"
