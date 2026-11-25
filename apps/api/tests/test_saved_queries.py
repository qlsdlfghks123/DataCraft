"""Saved queries (T33, ADR-024): kept text, names, limits and what is never logged."""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import select

from app.core.config import Settings
from app.db.models import AuditEvent
from app.services import saved_queries
from tests.test_pipelines import boot

URL = "/api/v1/sql/saved-queries"


def save(client: TestClient, name: str = "월별 매출", sql: str = "SELECT 1") -> Response:
    return client.post(URL, json={"name": name, "sql": sql})


def listed(client: TestClient) -> list[dict[str, Any]]:
    response = client.get(URL)
    assert response.status_code == 200, response.text
    items: list[dict[str, Any]] = response.json()["items"]
    return items


def test_a_query_is_saved_listed_changed_and_deleted(client: TestClient) -> None:
    created = save(client, "  월별 매출  ", "SELECT month, SUM(amount)\nFROM sales\nGROUP BY 1")

    assert created.status_code == 201, created.text
    body = created.json()
    assert body["name"] == "월별 매출"
    assert body["sql"] == "SELECT month, SUM(amount)\nFROM sales\nGROUP BY 1"
    assert body["created_at"] == body["updated_at"]
    assert [item["id"] for item in listed(client)] == [body["id"]]

    changed = client.put(f"{URL}/{body['id']}", json={"name": "매출 합계", "sql": "SELECT 2"})
    assert changed.status_code == 200, changed.text
    assert (changed.json()["name"], changed.json()["sql"]) == ("매출 합계", "SELECT 2")
    assert changed.json()["updated_at"] >= body["updated_at"]

    deleted = client.delete(f"{URL}/{body['id']}")
    assert deleted.status_code == 204, deleted.text
    assert listed(client) == []
    assert client.delete(f"{URL}/{body['id']}").status_code == 404


def test_the_most_recently_changed_comes_first(client: TestClient) -> None:
    first = save(client, "가").json()
    second = save(client, "나").json()

    client.put(f"{URL}/{first['id']}", json={"name": "가", "sql": "SELECT 3"})

    assert [item["name"] for item in listed(client)] == ["가", "나"]
    assert second["id"] in [item["id"] for item in listed(client)]


def test_saving_never_checks_or_runs_the_query(client: TestClient) -> None:
    # A draft that the gate would refuse can still be kept.
    response = save(client, "초안", "UPDATE sales SET amount = 0")

    assert response.status_code == 201, response.text


def test_a_name_is_used_once(client: TestClient) -> None:
    first = save(client, "매출").json()
    other = save(client, "비용").json()

    again = save(client, "매출")
    renamed = client.put(f"{URL}/{other['id']}", json={"name": " 매출 ", "sql": "SELECT 1"})
    same = client.put(f"{URL}/{first['id']}", json={"name": "매출", "sql": "SELECT 9"})

    for response in (again, renamed):
        assert response.status_code == 409, response.text
        assert response.json()["error"]["code"] == "CONFLICT"
    assert same.status_code == 200, same.text


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"name": "   ", "sql": "SELECT 1"}, "name"),
        ({"name": "탭\t이름", "sql": "SELECT 1"}, "name"),
        ({"name": "보이지​않음", "sql": "SELECT 1"}, "name"),
        ({"name": "이름", "sql": "   \n "}, "sql"),
        ({"name": "이름", "sql": "SELECT '\x00'"}, "sql"),
    ],
)
def test_invalid_names_and_text_are_rejected(
    client: TestClient, body: dict[str, str], field: str
) -> None:
    response = client.post(URL, json=body)

    assert response.status_code == 422, response.text
    assert response.json()["error"]["details"][0]["field"] == field
    assert listed(client) == []


@pytest.mark.parametrize(
    "body",
    [
        {"name": "가" * 101, "sql": "SELECT 1"},
        {"name": "이름", "sql": "x" * 20_001},
        {"name": "", "sql": "SELECT 1"},
        {"name": "이름"},
        {"name": "이름", "sql": "SELECT 1", "id": str(uuid.uuid4())},
    ],
)
def test_malformed_bodies_are_rejected(client: TestClient, body: dict[str, str]) -> None:
    assert client.post(URL, json=body).status_code == 422


def test_the_longest_name_and_text_are_accepted(client: TestClient) -> None:
    response = save(client, "가" * 100, "S" * 20_000)

    assert response.status_code == 201, response.text


def test_unknown_and_malformed_ids(client: TestClient) -> None:
    body = {"name": "이름", "sql": "SELECT 1"}
    assert client.put(f"{URL}/{uuid.uuid4()}", json=body).status_code == 404
    assert client.delete(f"{URL}/{uuid.uuid4()}").status_code == 404
    assert client.put(f"{URL}/not-a-uuid", json=body).status_code == 422


def test_the_number_of_saved_queries_is_limited(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(saved_queries, "MAX_SAVED_QUERIES", 2)
    save(client, "하나")
    save(client, "둘")

    refused = save(client, "셋")

    assert refused.status_code == 413, refused.text
    assert refused.json()["error"]["code"] == "RESOURCE_LIMIT"


def test_names_and_text_are_never_logged_or_audited(
    client: TestClient, app: FastAPI, capsys: pytest.CaptureFixture[str]
) -> None:
    capsys.readouterr()
    created = save(client, "비밀_이름_7c", "SELECT 'secret_text_7c'").json()
    client.put(f"{URL}/{created['id']}", json={"name": "비밀_이름_8d", "sql": "SELECT 2"})
    client.delete(f"{URL}/{created['id']}")

    output = capsys.readouterr().out
    for marker in ("비밀_이름", "secret_text"):
        assert marker not in output
    with app.state.session_factory() as session:
        events = session.scalars(
            select(AuditEvent).where(AuditEvent.event_type.like("saved_query.%"))
        ).all()
    assert [event.event_type for event in events] == [
        "saved_query.created",
        "saved_query.updated",
        "saved_query.deleted",
    ]
    assert {event.target_id for event in events} == {created["id"]}
    assert all(not event.metadata_json for event in events)


def test_saved_queries_need_same_origin(bare_client: TestClient) -> None:
    response = bare_client.post(URL, json={"name": "이름", "sql": "SELECT 1"})

    assert response.status_code == 403, response.text


def test_saved_queries_survive_a_restart(settings: Settings) -> None:
    with boot(settings) as client:
        save(client, "남는 쿼리", "SELECT 42")

    with boot(settings) as client:
        assert [(item["name"], item["sql"]) for item in listed(client)] == [
            ("남는 쿼리", "SELECT 42")
        ]
