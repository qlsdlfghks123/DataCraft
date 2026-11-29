"""Expectations (T42): rules saved per dataset and the pipeline's check node."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

import polars as pl
import pytest
from fastapi.testclient import TestClient
from pydantic import TypeAdapter

from app.domain.expectations import check_rules, describe_rule, evaluate, failure_text
from app.domain.nodes import NodeValidationError, TableSchema
from app.domain.pipeline import ExpectationList
from tests.test_datasets_api import import_csv
from tests.test_pipeline_guidance import edge, graph, source
from tests.test_pipelines import create_pipeline, start, wait_for_run

RULES = TypeAdapter(ExpectationList)
SCHEMA = TableSchema.of(
    ("id", "integer"),
    ("region", "string"),
    ("amount", "decimal"),
    ("day", "date"),
    ("ok", "boolean"),
    ("score", "float"),
)
FRAME = pl.DataFrame(
    {
        "id": [1, 2, 2, 4, None],
        "region": ["A", "B", "Z", None, "A"],
        "amount": [Decimal("10"), Decimal("-1"), Decimal("5"), None, Decimal("2000")],
        "day": [date(2026, 1, 1), date(2026, 1, 2), None, date(2025, 12, 31), date(2026, 1, 3)],
        "ok": [True, False, True, None, True],
        "score": [0.5, 1.5, None, 2.0, 3.0],
    },
    schema_overrides={"amount": pl.Decimal(38, 2)},
)


def rules(*items: dict[str, Any]) -> Any:
    return RULES.validate_python(list(items))


def broken(*items: dict[str, Any]) -> list[int | None]:
    return [result.broken_rows for result in evaluate(FRAME.lazy(), SCHEMA, rules(*items))]


# --- rules ------------------------------------------------------------------


def test_each_rule_counts_the_rows_that_break_it() -> None:
    assert broken(
        {"kind": "not_null", "column": "id"},
        {"kind": "unique", "columns": ["id"]},
        {"kind": "unique", "columns": ["id", "region"]},
        {"kind": "range", "column": "amount", "min": 0, "max": 1000},
        {"kind": "range", "column": "day", "min": "2026-01-01"},
        {"kind": "allowed_values", "column": "region", "values": ["A", "B"]},
        {"kind": "allowed_values", "column": "ok", "values": [True]},
    ) == [1, 1, 0, 2, 1, 1, 1]


def test_empty_values_only_break_not_null() -> None:
    # region has one empty value; only not_null counts it.
    assert broken(
        {"kind": "not_null", "column": "region"},
        {"kind": "allowed_values", "column": "region", "values": ["A", "B", "Z"]},
        {"kind": "range", "column": "amount", "max": 5000},
    ) == [1, 0, 0]


def test_a_rule_that_no_longer_fits_is_reported_not_raised() -> None:
    results = evaluate(
        FRAME.lazy(),
        SCHEMA,
        rules(
            {"kind": "not_null", "column": "gone"},
            {"kind": "range", "column": "region", "min": 1},
            {"kind": "not_null", "column": "id"},
        ),
    )

    assert [r.broken_rows for r in results] == [None, None, 1]
    assert results[0].problem == "‘gone’ 열이 데이터에 없습니다."
    assert results[1].problem is not None
    assert not results[0].passed
    assert failure_text(results).startswith("‘gone’ 빈 값 없음: ‘gone’ 열이 데이터에 없습니다.")


@pytest.mark.parametrize(
    ("rule", "field", "incomplete"),
    [
        ({"kind": "not_null"}, "rules.0.column", True),
        ({"kind": "unique", "columns": []}, "rules.0.columns", True),
        ({"kind": "unique", "columns": ["id", "id"]}, "rules.0.columns", False),
        ({"kind": "range", "column": "amount"}, "rules.0.min", True),
        ({"kind": "range", "column": "amount", "min": 5, "max": 1}, "rules.0.max", False),
        ({"kind": "range", "column": "amount", "min": "many"}, "rules.0.min", False),
        ({"kind": "range", "column": "ok", "min": 1}, "rules.0.column", False),
        ({"kind": "allowed_values", "column": "score", "values": [1]}, "rules.0.column", False),
        ({"kind": "allowed_values", "column": "id", "values": []}, "rules.0.values", True),
        ({"kind": "allowed_values", "column": "id", "values": ["x"]}, "rules.0.values", False),
    ],
)
def test_rules_that_do_not_fit_are_refused(
    rule: dict[str, Any], field: str, incomplete: bool
) -> None:
    with pytest.raises(NodeValidationError) as raised:
        check_rules(rules(rule), SCHEMA, "chk")
    assert raised.value.field == field
    assert raised.value.incomplete is incomplete


def test_rules_are_described_in_one_phrase() -> None:
    described = [
        describe_rule(rule)
        for rule in rules(
            {"kind": "not_null", "column": "id"},
            {"kind": "unique", "columns": ["id", "region"]},
            {"kind": "range", "column": "amount", "min": 0, "max": 10},
            {"kind": "allowed_values", "column": "id", "values": [1, 2, 3, 4, 5, 6, 7]},
        )
    ]
    assert described == [
        "‘id’ 빈 값 없음",
        "‘id’, ‘region’ 중복 없음",
        "‘amount’ 0 이상 10 이하",
        "‘id’ 값은 1, 2, 3, 4, 5 외 2개 중 하나",
    ]


# --- saved rules ------------------------------------------------------------

CSV = b"order_id,region,amount\n1,A,10\n2,B,-5\n2,C,30\n"


def url(dataset_id: str) -> str:
    return f"/api/v1/datasets/{dataset_id}/expectations"


def check_url(imported: dict[str, Any]) -> str:
    return (
        f"/api/v1/datasets/{imported['dataset']['id']}/versions/"
        f"{imported['version']['id']}/expectations/check"
    )


SAVED: list[dict[str, Any]] = [
    {"kind": "unique", "columns": ["order_id"]},
    {"kind": "range", "column": "amount", "min": 0},
    {"kind": "allowed_values", "column": "region", "values": ["A", "B", "C"]},
]


def test_rules_are_saved_and_a_version_is_checked(client: TestClient) -> None:
    imported = import_csv(client, CSV, "orders.csv")
    dataset_id = imported["dataset"]["id"]

    empty = client.get(url(dataset_id)).json()
    assert empty == {"dataset_id": dataset_id, "rules": [], "updated_at": None}

    saved = client.put(url(dataset_id), json={"rules": SAVED})
    assert saved.status_code == 200, saved.text
    assert [rule["kind"] for rule in saved.json()["rules"]] == ["unique", "range", "allowed_values"]
    assert client.get(url(dataset_id)).json()["updated_at"] is not None

    body = client.get(check_url(imported)).json()
    assert body["passed"] is False
    assert body["version_number"] == 1
    assert body["row_count"] == 3
    assert [(r["passed"], r["broken_rows"]) for r in body["results"]] == [
        (False, 1),
        (False, 1),
        (True, 0),
    ]
    assert body["results"][1]["description"] == "‘amount’ 0 이상"


def test_rules_that_do_not_fit_the_latest_version_are_not_saved(client: TestClient) -> None:
    imported = import_csv(client, CSV, "orders.csv")
    dataset_id = imported["dataset"]["id"]

    response = client.put(
        url(dataset_id), json={"rules": [{"kind": "range", "column": "region", "min": 1}]}
    )

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "VALIDATION_ERROR"
    assert error["details"][0]["field"] == "rules.0.column"
    assert client.get(url(dataset_id)).json()["rules"] == []


def test_an_older_version_reports_rules_that_no_longer_fit(client: TestClient) -> None:
    first = import_csv(client, CSV, "orders.csv")
    dataset_id = first["dataset"]["id"]
    import_csv(
        client, b"order_id,region,amount,channel\n1,A,1,web\n", "orders.csv", dataset_id=dataset_id
    )
    saved = client.put(url(dataset_id), json={"rules": [{"kind": "not_null", "column": "channel"}]})
    assert saved.status_code == 200, saved.text

    [result] = client.get(check_url(first)).json()["results"]

    assert result["broken_rows"] is None
    assert result["problem"] == "‘channel’ 열이 데이터에 없습니다."


def test_saved_rules_need_an_existing_dataset(client: TestClient) -> None:
    unknown = "00000000-0000-4000-8000-000000000000"
    assert client.get(url(unknown)).status_code == 404
    assert client.put(url(unknown), json={"rules": []}).status_code == 404


# --- check node -------------------------------------------------------------


def check_node(on_fail: str, rule_list: list[dict[str, Any]]) -> dict[str, Any]:
    return {"id": "chk", "type": "check", "params": {"rules": rule_list, "on_fail": on_fail}}


def output() -> dict[str, Any]:
    return {"id": "out", "type": "output", "params": {"dataset_name": "검사 결과"}}


def run_with(client: TestClient, node: dict[str, Any]) -> dict[str, Any]:
    imported = import_csv(client, CSV, "orders.csv")
    document = graph(
        [source("src", imported["version"]["id"]), node, output()],
        [edge("src", "chk"), edge("chk", "out")],
    )
    pipeline = create_pipeline(client, document)
    response = start(client, pipeline["id"])
    assert response.status_code == 202, response.text
    return wait_for_run(client, response.json()["id"])


def test_a_failing_check_stops_the_run_and_publishes_nothing(client: TestClient) -> None:
    run = run_with(client, check_node("stop", SAVED))

    assert run["status"] == "failed"
    assert run["output_version_id"] is None
    message = run["error_message"]
    assert "검사 노드 ‘chk’" in message
    assert "‘order_id’ 중복 없음: 1행" in message
    assert "‘amount’ 0 이상: 1행" in message
    assert "region" not in message


def test_a_warning_check_publishes_and_records_the_warning(client: TestClient) -> None:
    run = run_with(client, check_node("warn", SAVED))

    assert run["status"] == "succeeded"
    assert run["output_version_id"] is not None
    assert any("‘order_id’ 중복 없음: 1행" in warning for warning in run["warnings"])


def test_a_passing_check_passes_rows_through(client: TestClient) -> None:
    run = run_with(client, check_node("stop", [{"kind": "not_null", "column": "region"}]))

    assert run["status"] == "succeeded"
    assert run["warnings"] == []


def test_a_check_without_rules_is_still_being_set_up(client: TestClient) -> None:
    imported = import_csv(client, CSV, "orders.csv")
    document = graph(
        [source("src", imported["version"]["id"]), check_node("stop", []), output()],
        [edge("src", "chk"), edge("chk", "out")],
    )
    pipeline = create_pipeline(client, document)

    response = client.post(f"/api/v1/pipelines/{pipeline['id']}/validate", json={"graph": document})

    body = response.json()
    assert body["valid"] is False
    assert [(i["node_id"], i["field"], i["kind"]) for i in body["issues"]] == [
        ("chk", "rules", "incomplete")
    ]
