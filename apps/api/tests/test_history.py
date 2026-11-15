"""History over HTTP: provenance, version comparison, archive and unarchive."""

from __future__ import annotations

import itertools
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select

from app.db.analytics_store import AnalyticsStore, QueryInterrupted
from app.db.models import AuditEvent
from tests.test_pipelines import create_pipeline, import_sales, run, session_of

BASE_CSV = (
    "id,region,amount,note\n1,서울,10,a\n1,서울,10,a\n1,서울,10,a\n2,,20,\n3,부산,30,c\n,,,\n"
).encode()
# id stays, region stays, amount becomes a float, note is removed, memo is new.
TARGET_CSV = ("id,region,amount,memo\n1,서울,10.5,x\n2,,20.5,y\n4,대구,40.5,z\n,,,\n,,,\n").encode()


def add_version(client: TestClient, dataset_id: str, content: bytes) -> dict[str, Any]:
    response = client.post(
        "/api/v1/datasets/import",
        files={"file": ("next.csv", content, "text/csv")},
        data={"dataset_id": dataset_id, "duplicate": "allow"},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def compare(client: TestClient, dataset_id: str, base: str, target: str) -> Response:
    return client.get(
        f"/api/v1/datasets/{dataset_id}/compare", params={"base": base, "target": target}
    )


def error_of(response: Response) -> dict[str, Any]:
    error: dict[str, Any] = response.json()["error"]
    return error


def dedupe_pipeline(client: TestClient, version_id: str, output: str = "정리 결과") -> Any:
    nodes = [
        {"id": "src", "type": "source", "params": {"dataset_version_id": version_id}},
        {"id": "dedupe", "type": "drop_duplicates", "params": {}},
        {"id": "out", "type": "output", "params": {"dataset_name": output}},
    ]
    edges = [
        {"source": a, "target": b, "target_handle": "input"}
        for a, b in itertools.pairwise(["src", "dedupe", "out"])
    ]
    return create_pipeline(
        client, {"schema_version": 1, "nodes": nodes, "edges": edges, "settings": {}}, "중복 정리"
    )


# --- provenance -----------------------------------------------------------------


def test_an_upload_names_its_file(client: TestClient) -> None:
    body = import_sales(client, BASE_CSV, "base.csv")

    response = client.get(
        f"/api/v1/datasets/{body['dataset']['id']}/versions/{body['version']['id']}/provenance"
    )

    assert response.status_code == 200
    found = response.json()
    assert found["kind"] == "upload"
    assert found["file"]["display_name"] == "base.csv"
    assert found["file"]["sha256"] == body["file"]["sha256"]
    assert found["version"]["version_number"] == 1
    assert (found["pipeline"], found["run"], found["inputs"]) == (None, None, [])
    assert "stored_path" not in str(found)


def test_a_pipeline_result_names_the_run_and_its_exact_inputs(client: TestClient) -> None:
    source = import_sales(client, BASE_CSV, "base.csv")
    pipeline = dedupe_pipeline(client, source["version"]["id"])
    finished = run(client, pipeline["id"])

    response = client.get(
        f"/api/v1/datasets/{finished['output_dataset_id']}/versions/"
        f"{finished['output_version_id']}/provenance"
    )

    found = response.json()
    assert found["kind"] == "pipeline"
    assert found["file"] is None
    assert found["pipeline"] == {"id": pipeline["id"], "name": "중복 정리", "archived": False}
    assert found["revision_number"] == 1
    assert found["run"]["id"] == finished["id"]
    assert found["run"]["status"] == "succeeded"
    assert found["parent_version_id"] == source["version"]["id"]
    assert found["inputs"] == [
        {
            "node_id": "src",
            "dataset_version_id": source["version"]["id"],
            "version": {
                "dataset_id": source["dataset"]["id"],
                "dataset_name": source["dataset"]["name"],
                "version_id": source["version"]["id"],
                "version_number": 1,
                "row_count": 6,
                "active": True,
            },
        }
    ]
    assert found["version"]["row_count"] == 4


def test_provenance_survives_archiving_the_pipeline(client: TestClient) -> None:
    source = import_sales(client, BASE_CSV, "base.csv")
    pipeline = dedupe_pipeline(client, source["version"]["id"])
    finished = run(client, pipeline["id"])
    assert client.post(f"/api/v1/pipelines/{pipeline['id']}/archive").status_code == 204

    found = client.get(
        f"/api/v1/datasets/{finished['output_dataset_id']}/versions/"
        f"{finished['output_version_id']}/provenance"
    ).json()

    assert found["pipeline"]["archived"] is True
    assert found["run"]["id"] == finished["id"]


# --- comparison -----------------------------------------------------------------


def test_two_versions_are_compared_by_schema_and_rows(client: TestClient) -> None:
    base = import_sales(client, BASE_CSV, "base.csv")
    target = add_version(client, base["dataset"]["id"], TARGET_CSV)

    response = compare(
        client, base["dataset"]["id"], base["version"]["id"], target["version"]["id"]
    )

    assert response.status_code == 200, response.text
    result = response.json()
    assert result["base"]["version_number"] == 1
    assert result["target"]["version_number"] == 2
    assert (result["base"]["row_count"], result["target"]["row_count"]) == (6, 5)
    assert result["row_count_change"] == -1
    assert result["identical"] is False
    assert [
        (c["name"], c["change"], c["base_type"], c["target_type"]) for c in result["columns"]
    ] == [
        ("id", "same", "integer", "integer"),
        ("region", "same", "string", "string"),
        ("amount", "type_changed", "integer", "float"),
        ("note", "removed", "string", None),
        ("memo", "added", None, "string"),
    ]
    region = result["columns"][1]
    assert (region["base_null_count"], region["target_null_count"]) == (2, 3)
    # Compared on (id, region) as multisets, empty values equal:
    #   base   (1,서울)x3 (2,∅) (3,부산) (∅,∅)
    #   target (1,서울)   (2,∅) (4,대구) (∅,∅)x2
    # Only in base: (1,서울)x2 and (3,부산) = 3. Only in target: (4,대구) and one (∅,∅) = 2.
    assert result["rows"] == {
        "compared_columns": ["id", "region"],
        "only_in_base": 3,
        "only_in_target": 2,
        "in_both": 3,
    }


def test_a_version_compared_with_itself_is_identical(client: TestClient) -> None:
    base = import_sales(client, BASE_CSV, "base.csv")
    version_id = base["version"]["id"]

    result = compare(client, base["dataset"]["id"], version_id, version_id).json()

    assert result["identical"] is True
    assert result["rows"]["only_in_base"] == 0
    assert result["rows"]["only_in_target"] == 0
    assert result["rows"]["in_both"] == 6
    assert {column["change"] for column in result["columns"]} == {"same"}


def test_versions_without_a_shared_column_compare_schema_only(client: TestClient) -> None:
    base = import_sales(client, b"a,b\n1,2\n", "one.csv")
    target = add_version(client, base["dataset"]["id"], b"c\nx\n")

    result = compare(
        client, base["dataset"]["id"], base["version"]["id"], target["version"]["id"]
    ).json()

    assert result["rows"] is None
    assert [column["change"] for column in result["columns"]] == ["removed", "removed", "added"]


def test_comparison_refusals(client: TestClient) -> None:
    first = import_sales(client, BASE_CSV, "base.csv")
    other = import_sales(client, TARGET_CSV, "other.csv")
    dataset_id, version_id = first["dataset"]["id"], first["version"]["id"]
    unknown = "00000000-0000-4000-8000-000000000000"

    # A version of another dataset is not a version of this one.
    assert compare(client, dataset_id, version_id, other["version"]["id"]).status_code == 404
    assert compare(client, dataset_id, version_id, unknown).status_code == 404
    assert compare(client, dataset_id, "not-a-uuid", version_id).status_code == 422
    assert client.get(f"/api/v1/datasets/{dataset_id}/compare").status_code == 422
    assert client.post(f"/api/v1/datasets/{dataset_id}/archive").status_code == 204
    assert compare(client, dataset_id, version_id, version_id).status_code == 404


def test_a_slow_comparison_is_stopped(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    base = import_sales(client, BASE_CSV, "base.csv")

    def too_slow(*_args: Any, **_kwargs: Any) -> Any:
        raise QueryInterrupted(timed_out=True)

    monkeypatch.setattr(AnalyticsStore, "_run_bounded", too_slow)

    response = compare(client, base["dataset"]["id"], base["version"]["id"], base["version"]["id"])

    assert response.status_code == 408
    assert error_of(response)["code"] == "RESOURCE_LIMIT"


# --- archive ----------------------------------------------------------------------


def test_archived_items_are_listed_and_can_be_brought_back(
    client: TestClient, app: FastAPI
) -> None:
    dataset = import_sales(client, BASE_CSV, "base.csv")
    pipeline = dedupe_pipeline(client, dataset["version"]["id"])
    assert client.post(f"/api/v1/pipelines/{pipeline['id']}/archive").status_code == 204
    assert client.post(f"/api/v1/datasets/{dataset['dataset']['id']}/archive").status_code == 204

    archived = client.get("/api/v1/archive").json()
    assert [item["id"] for item in archived["datasets"]] == [dataset["dataset"]["id"]]
    assert archived["datasets"][0]["version_count"] == 1
    assert [item["id"] for item in archived["pipelines"]] == [pipeline["id"]]
    assert client.get(f"/api/v1/datasets/{dataset['dataset']['id']}").status_code == 404

    assert client.post(f"/api/v1/datasets/{dataset['dataset']['id']}/unarchive").status_code == 204
    assert client.post(f"/api/v1/pipelines/{pipeline['id']}/unarchive").status_code == 204

    assert client.get("/api/v1/archive").json() == {"datasets": [], "pipelines": []}
    assert client.get(f"/api/v1/datasets/{dataset['dataset']['id']}").status_code == 200
    # Nothing was lost while it was archived: the data is whole again.
    rows = client.get(
        f"/api/v1/datasets/{dataset['dataset']['id']}/versions/{dataset['version']['id']}/preview"
    ).json()
    assert rows["total_rows"] == 6
    assert run(client, pipeline["id"])["status"] == "succeeded"
    with session_of(app) as session:
        kinds = set(
            session.execute(
                select(AuditEvent.event_type).where(AuditEvent.event_type.like("%.unarchived"))
            ).scalars()
        )
    assert kinds == {"dataset.unarchived", "pipeline.unarchived"}


def test_a_name_in_use_blocks_bringing_back(client: TestClient) -> None:
    first = import_sales(client, BASE_CSV, "sales.csv")
    assert client.post(f"/api/v1/datasets/{first['dataset']['id']}/archive").status_code == 204
    import_sales(client, TARGET_CSV, "sales.csv")

    response = client.post(f"/api/v1/datasets/{first['dataset']['id']}/unarchive")

    assert response.status_code == 409
    assert error_of(response)["code"] == "CONFLICT"
    assert "sales" in error_of(response)["message"]


def test_only_archived_items_can_be_brought_back(client: TestClient) -> None:
    dataset = import_sales(client, BASE_CSV, "base.csv")
    unknown = "00000000-0000-4000-8000-000000000000"

    assert client.post(f"/api/v1/datasets/{dataset['dataset']['id']}/unarchive").status_code == 404
    assert client.post(f"/api/v1/datasets/{unknown}/unarchive").status_code == 404
    assert client.post(f"/api/v1/pipelines/{unknown}/unarchive").status_code == 404
    response = client.post(
        f"/api/v1/datasets/{dataset['dataset']['id']}/unarchive",
        headers={"Origin": "http://evil.example"},
    )
    assert response.status_code == 403
