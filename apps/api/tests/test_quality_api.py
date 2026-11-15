"""Data quality reports over HTTP: exact reference numbers, storage, limits and refusals."""

from __future__ import annotations

import itertools
from typing import Any

import duckdb
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select

from app.core.config import Settings
from app.db.analytics_store import AnalyticsStore, QueryInterrupted
from app.db.models import AuditEvent, DatasetVersion, QualityReport
from app.domain.quality import QualityRules
from app.services import quality
from tests.test_pipelines import boot, create_pipeline, import_sales, run, session_of

REPORTS = "/api/v1/quality-reports"

# Hand-computed expectations are stated next to each assertion. Row 12 repeats row 11.
REFERENCE_CSV = (
    "order_id,region,amount,qty,price,memo\n"
    "1,서울,1,1,1.5,a\n"
    "2,부산,2,2,2.5,a\n"
    "3,서울,3,3,,a\n"
    "4,대구,4,N/A,4.0,a\n"
    "5,부산,5,5,2.0,a\n"
    "6,서울,6,6,3.0,a\n"
    "7,부산,7,7,3.0,a\n"
    "8,대구,8,8,1.0,a\n"
    "9,서울,9,9,2.0,a\n"
    "10,부산,100,10,2.0,a\n"
    "11,,,11,,a\n"
    "11,,,11,,a\n"
).encode()


@pytest.fixture
def reference(client: TestClient) -> dict[str, Any]:
    body = import_sales(client, REFERENCE_CSV, "reference.csv")
    return {"dataset_id": body["dataset"]["id"], "version_id": body["version"]["id"]}


def request_report(client: TestClient, version_id: str, **rules: Any) -> Response:
    body: dict[str, Any] = {"dataset_version_id": version_id}
    if rules:
        body["rules"] = rules
    return client.post(REPORTS, json=body)


def report(client: TestClient, version_id: str, **rules: Any) -> dict[str, Any]:
    response = request_report(client, version_id, **rules)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def column(body: dict[str, Any], name: str) -> dict[str, Any]:
    matches: list[dict[str, Any]] = [item for item in body["columns"] if item["name"] == name]
    (found,) = matches
    return found


def error_of(response: Response) -> dict[str, Any]:
    error: dict[str, Any] = response.json()["error"]
    return error


# --- the reference dataset ----------------------------------------------------


def test_reference_dataset_report_has_the_exact_numbers(
    client: TestClient, reference: dict[str, Any]
) -> None:
    body = report(client, reference["version_id"])

    assert (body["row_count"], body["column_count"]) == (12, 6)
    assert body["dataset_id"] == reference["dataset_id"]
    assert body["version_number"] == 1
    assert body["rules"] == QualityRules().model_dump()
    assert body["algorithm_version"] == 1

    # Row 12 equals row 11 in every column, empty values included.
    assert body["duplicates"] == {
        "duplicate_rows": 1,
        "duplicate_groups": 1,
        "ratio": 1 / 12,
        "examples": [{"first_row": 11, "count": 2}],
    }

    amount = column(body, "amount")
    assert (amount["type"], amount["null_count"], amount["non_null_count"]) == ("integer", 2, 10)
    assert (amount["minimum"], amount["maximum"]) == (1, 100)
    # 1..9, 100: Q1 3.25, median 5.5, Q3 7.75 (linear interpolation), mean 14.5.
    assert amount["numeric"]["q1"] == 3.25
    assert amount["numeric"]["median"] == 5.5
    assert amount["numeric"]["q3"] == 7.75
    assert amount["numeric"]["iqr"] == 4.5
    assert amount["numeric"]["mean"] == 14.5
    assert amount["numeric"]["std"] == pytest.approx(818.25**0.5)
    # Fences 3.25 - 1.5 * 4.5 = -3.5 and 7.75 + 1.5 * 4.5 = 14.5: only 100 is outside.
    assert amount["outliers"] == {
        "method": "iqr",
        "evaluated": True,
        "skipped_reason": None,
        "lower_bound": -3.5,
        "upper_bound": 14.5,
        "below": 0,
        "above": 1,
        "count": 1,
    }

    price = column(body, "price")
    # Finite 1.0 1.5 2.0 2.0 2.0 2.5 3.0 3.0 4.0: Q1 2.0, median 2.0, Q3 3.0; fences 0.5 / 4.5.
    assert (price["null_count"], price["null_ratio"]) == (3, 0.25)
    assert (price["numeric"]["q1"], price["numeric"]["median"], price["numeric"]["q3"]) == (
        2.0,
        2.0,
        3.0,
    )
    assert (price["minimum"], price["maximum"]) == (1.0, 4.0)
    assert price["outliers"]["count"] == 0

    qty = column(body, "qty")
    # 11 of 12 values are integers ("N/A" kept the column as text): 91.7% >= 90%.
    assert qty["type"] == "string"
    assert qty["mixed_type"] == {
        "dominant_type": "integer",
        "matching": 11,
        "non_matching": 1,
        "examples": [{"value": "N/A", "count": 1}],
    }
    assert qty["numeric"] is None
    assert qty["outliers"] is None
    assert column(body, "memo")["constant"] is True
    assert column(body, "region")["constant"] is False

    assert [(f["level"], f["code"], f["column"], f["count"]) for f in body["findings"]] == [
        ("warning", "DUPLICATE_ROWS", None, 1),
        ("warning", "MIXED_TYPES", "qty", 1),
        ("warning", "MISSING_VALUES", "price", 3),
        ("info", "MISSING_VALUES", "region", 2),
        ("info", "MISSING_VALUES", "amount", 2),
        ("info", "CONSTANT_COLUMN", "memo", 12),
        ("info", "OUTLIERS", "amount", 1),
    ]
    assert (body["warning_count"], body["info_count"]) == (3, 4)
    messages = [f["message"] for f in body["findings"]]
    assert messages[0].startswith("모든 열의 값이 앞의 행과 같은 행이 1개(8.3%) 있습니다.")
    assert messages[2] == "‘price’ 열의 값 3개(25%)가 비어 있습니다. 주의 기준(20%) 이상입니다."
    assert "오류라는 뜻은 아닙니다" in messages[-1]


def test_zscore_rules_give_another_stored_report(
    client: TestClient, reference: dict[str, Any]
) -> None:
    first = report(client, reference["version_id"])
    # 100 is 2.99 population standard deviations above the mean 14.5.
    z3 = report(client, reference["version_id"], outlier_method="zscore")
    z2 = report(client, reference["version_id"], outlier_method="zscore", zscore_threshold=2)

    assert len({first["id"], z3["id"], z2["id"]}) == 3
    assert column(z3, "amount")["outliers"]["count"] == 0
    assert column(z2, "amount")["outliers"]["above"] == 1
    assert column(z2, "amount")["outliers"]["upper_bound"] == pytest.approx(14.5 + 2 * 818.25**0.5)

    listed = client.get(REPORTS, params={"dataset_version_id": reference["version_id"]})
    assert listed.status_code == 200
    items = listed.json()["items"]
    assert [item["id"] for item in items] == [z2["id"], z3["id"], first["id"]]
    assert items[0]["rules"]["zscore_threshold"] == 2
    assert {"warning_count", "info_count", "duration_ms", "created_at"} <= set(items[0])
    assert "columns" not in items[0]


def test_thresholds_change_the_judgement(client: TestClient, reference: dict[str, Any]) -> None:
    strict = report(
        client, reference["version_id"], missing_warning_ratio=0.1, mixed_type_min_ratio=0.95
    )

    levels = {(f["code"], f["column"]): f["level"] for f in strict["findings"]}
    # 2 of 12 empty (16.7%) is now at least 10%; 91.7% integers is below 95%.
    assert levels[("MISSING_VALUES", "region")] == "warning"
    assert ("MIXED_TYPES", "qty") not in levels
    assert column(strict, "qty")["mixed_type"] is None


# --- storage --------------------------------------------------------------------


def test_the_same_rules_return_the_stored_report_without_measuring_again(
    client: TestClient, reference: dict[str, Any], monkeypatch: pytest.MonkeyPatch, app: FastAPI
) -> None:
    calls = 0
    original = quality.measure_version

    def counting(*args: Any, **kwargs: Any) -> Any:
        nonlocal calls
        calls += 1
        return original(*args, **kwargs)

    monkeypatch.setattr(quality, "measure_version", counting)

    first = report(client, reference["version_id"])
    again = report(client, reference["version_id"], iqr_multiplier=1.5)
    fetched = client.get(f"{REPORTS}/{first['id']}")

    assert calls == 1
    assert again == first
    assert fetched.status_code == 200
    assert fetched.json() == first
    with session_of(app) as session:
        rows = session.execute(select(QualityReport)).scalars().all()
        events = (
            session.execute(
                select(AuditEvent).where(AuditEvent.event_type == "quality_report.created")
            )
            .scalars()
            .all()
        )
    assert len(rows) == 1
    assert [event.target_id for event in events] == [first["id"]]
    # The trail names the version and the time, never a value of the data.
    assert set(events[0].metadata_json) == {"dataset_version_id", "duration_ms"}


def test_reports_survive_a_restart(settings: Settings) -> None:
    with boot(settings) as client:
        version_id = import_sales(client, REFERENCE_CSV, "reference.csv")["version"]["id"]
        first = report(client, version_id)

    with boot(settings) as client:
        fetched = client.get(f"{REPORTS}/{first['id']}")
        listed = client.get(REPORTS, params={"dataset_version_id": version_id}).json()

    assert fetched.status_code == 200
    assert fetched.json() == first
    assert [item["id"] for item in listed["items"]] == [first["id"]]


def test_batching_columns_does_not_change_the_result(
    client: TestClient, reference: dict[str, Any], app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    store: AnalyticsStore = app.state.analytics_store
    rules = QualityRules()

    def measured() -> dict[str, Any]:
        with session_of(app) as session:
            version = session.get(DatasetVersion, reference["version_id"])
            assert version is not None
            profiles, duplicates = quality.measure_version(
                store, version, rules, quality.Deadline(60)
            )
            return quality.results_document(version, profiles, duplicates, rules)

    together = measured()
    monkeypatch.setattr(quality, "COUNT_BATCH", 1)
    monkeypatch.setattr(quality, "TEXT_BATCH", 1)
    monkeypatch.setattr(quality, "NUMERIC_BATCH", 1)

    assert measured() == together


def test_wide_tables_are_measured_in_batches(client: TestClient) -> None:
    width = 250
    header = ",".join(f"c{index}" for index in range(width))
    lines = [header]
    for row in range(30):
        # Column i is empty in rows where row % (i % 7 + 2) == 0.
        lines.append(
            ",".join(
                "" if row % (index % 7 + 2) == 0 else str(row * index) for index in range(width)
            )
        )
    body = import_sales(client, ("\n".join(lines) + "\n").encode(), "wide.csv")

    result = report(client, body["version"]["id"])

    assert result["column_count"] == width
    for index in range(width):
        expected = sum(1 for row in range(30) if row % (index % 7 + 2) == 0)
        assert column(result, f"c{index}")["null_count"] == expected


def test_duplicate_rows_are_what_the_pipeline_removes(
    client: TestClient, reference: dict[str, Any]
) -> None:
    found = report(client, reference["version_id"])
    nodes = [
        {"id": "src", "type": "source", "params": {"dataset_version_id": reference["version_id"]}},
        {"id": "dedupe", "type": "drop_duplicates", "params": {}},
        {"id": "out", "type": "output", "params": {"dataset_name": "중복 제거"}},
    ]
    edges = [
        {"source": a, "target": b, "target_handle": "input"}
        for a, b in itertools.pairwise(["src", "dedupe", "out"])
    ]
    pipeline = create_pipeline(
        client, {"schema_version": 1, "nodes": nodes, "edges": edges, "settings": {}}
    )

    finished = run(client, pipeline["id"])

    assert finished["status"] == "succeeded"
    assert finished["row_count"] == found["row_count"] - found["duplicates"]["duplicate_rows"]
    # The result is a published version like any other, so it has a report of its own.
    cleaned = report(client, finished["output_version_id"])
    assert cleaned["duplicates"]["duplicate_rows"] == 0
    assert cleaned["row_count"] == 11


# --- limits -----------------------------------------------------------------------


def test_a_report_out_of_time_is_stopped_and_not_stored(
    client: TestClient, reference: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    def too_slow(*_args: Any, **_kwargs: Any) -> Any:
        raise QueryInterrupted(timed_out=True)

    with monkeypatch.context() as patch:
        patch.setattr(AnalyticsStore, "_run_bounded", too_slow)
        response = request_report(client, reference["version_id"])

    assert response.status_code == 408
    assert error_of(response)["code"] == "RESOURCE_LIMIT"
    assert "60초" in error_of(response)["message"]
    listed = client.get(REPORTS, params={"dataset_version_id": reference["version_id"]})
    assert listed.json()["items"] == []


def test_the_time_budget_is_shared_by_every_statement() -> None:
    with pytest.raises(QueryInterrupted) as stopped:
        quality.Deadline(0).remaining()
    assert stopped.value.timed_out is True
    assert 0 < quality.Deadline(5).remaining() <= 5


def test_running_out_of_memory_is_a_resource_limit(
    client: TestClient, reference: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    def out_of_memory(*_args: Any, **_kwargs: Any) -> Any:
        raise duckdb.OutOfMemoryException("out of memory")

    monkeypatch.setattr(AnalyticsStore, "numeric_summaries", out_of_memory)

    response = request_report(client, reference["version_id"])

    assert response.status_code == 413
    assert error_of(response)["code"] == "RESOURCE_LIMIT"


def test_one_report_is_computed_at_a_time(
    client: TestClient, reference: dict[str, Any], app: FastAPI
) -> None:
    gate: quality.QualityGate = app.state.quality_gate
    stored = report(client, reference["version_id"])

    with gate.slot():
        busy = request_report(client, reference["version_id"], iqr_multiplier=3)
        # A report that is already stored needs no computation and is still served.
        again = request_report(client, reference["version_id"])

    assert busy.status_code == 429
    assert error_of(busy)["code"] == "RESOURCE_LIMIT"
    assert again.json()["id"] == stored["id"]
    assert request_report(client, reference["version_id"], iqr_multiplier=3).status_code == 200


@pytest.mark.parametrize(
    ("rows", "size"), [(0, 20), (100_000, 20), (1_000_000, 8), (5_000_000, 1), (10**9, 1)]
)
def test_numeric_batches_shrink_for_long_tables(rows: int, size: int) -> None:
    assert quality.numeric_batch_size(rows) == size


# --- refusals ---------------------------------------------------------------------


@pytest.mark.parametrize(
    "rules",
    [
        {"outlier_method": "ai"},
        {"iqr_multiplier": 0},
        {"zscore_threshold": 100},
        {"missing_warning_ratio": 2},
        {"sample_rows": 10},
    ],
)
def test_rules_outside_the_allowed_ranges_are_refused(
    client: TestClient, reference: dict[str, Any], rules: dict[str, Any]
) -> None:
    response = request_report(client, reference["version_id"], **rules)

    assert response.status_code == 422
    assert error_of(response)["code"] == "VALIDATION_ERROR"


def test_unknown_archived_and_malformed_versions(
    client: TestClient, reference: dict[str, Any]
) -> None:
    unknown = "00000000-0000-4000-8000-000000000000"

    assert request_report(client, unknown).status_code == 404
    assert client.get(REPORTS, params={"dataset_version_id": unknown}).status_code == 404
    assert client.get(f"{REPORTS}/{unknown}").status_code == 404
    assert request_report(client, "../etc/passwd").status_code == 422
    assert client.get(REPORTS).status_code == 422
    assert client.get(f"{REPORTS}/not-a-uuid").status_code == 422

    stored = report(client, reference["version_id"])
    archived = client.post(f"/api/v1/datasets/{reference['dataset_id']}/archive")
    assert archived.status_code == 204

    assert request_report(client, reference["version_id"]).status_code == 404
    assert client.get(f"{REPORTS}/{stored['id']}").status_code == 404
    listed = client.get(REPORTS, params={"dataset_version_id": reference["version_id"]})
    assert listed.status_code == 404


def test_requests_from_other_origins_are_refused(
    client: TestClient, reference: dict[str, Any]
) -> None:
    response = client.post(
        REPORTS,
        json={"dataset_version_id": reference["version_id"]},
        headers={"Origin": "http://evil.example"},
    )

    assert response.status_code == 403
    assert error_of(response)["code"] == "FORBIDDEN_ORIGIN"
