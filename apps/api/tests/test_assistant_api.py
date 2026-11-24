"""The AI assistant endpoints, against a fake relay (never the real OpenAI).

The relay's HTTP contract (``app/ai_relay``) is played by an
``httpx2.MockTransport``. Whatever the AI answers is untrusted input: a
proposed query goes through the SQL gate and is never run, a proposed graph
through the pipeline checks, and nothing of the question, the context or
the answer reaches a log.
"""

from __future__ import annotations

import copy
import itertools
import json
import logging
import re
from typing import Any

import httpx2
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response

from app.ai_relay.schemas import GenerateRequest
from app.core.config import Settings
from app.core.errors import AppError
from app.domain.assistant_rules import PIPELINE_ANSWER_SCHEMA, SQL_ANSWER_SCHEMA
from app.domain.pipeline import PipelineGraph
from app.services.assistant import (
    AssistantGate,
    RelayClient,
    clean_sql,
    edges_fit_the_canvas,
    graph_changes,
    settle_ids,
)
from app.services.query_executor import inspect_query
from tests.conftest import BROWSER_HEADERS
from tests.sql_corpus import CORPUS
from tests.test_pipelines import import_sales
from tests.test_sql_execution import ORDERS_CSV, PRODUCTS_CSV

RELAY_URL = "http://ai-relay:8100"
STATUS = "/api/v1/assistant/status"
ASK_SQL = "/api/v1/assistant/sql"
PREVIEW_SQL = "/api/v1/assistant/sql/context-preview"
ASK_PIPELINE = "/api/v1/assistant/pipeline"
PREVIEW_PIPELINE = "/api/v1/assistant/pipeline/context-preview"
POSTS = (ASK_SQL, PREVIEW_SQL, ASK_PIPELINE, PREVIEW_PIPELINE)

PROPOSAL_ERROR = "형식이 맞지 않는 제안이라 적용할 수 없습니다."
#: Spec 6.6: the text the screen shows for each error.
MESSAGES = {
    "AI_UNAVAILABLE": "AI 도우미가 꺼져 있습니다. 켜는 방법은 README의 'AI 도우미' 절을 보세요.",
    "AI_NOT_CONFIGURED": "OpenAI API 키가 설정되지 않았습니다.",
    "AI_AUTH_FAILED": "OpenAI가 API 키를 받아들이지 않았습니다. API 키를 확인하세요.",
    "AI_RATE_LIMITED": "잠시 뒤 다시 시도하세요. 계속되면 OpenAI 사용 한도를 확인하세요.",
    "AI_TIMEOUT": "응답이 늦습니다. 다시 시도하세요.",
    "AI_BAD_RESPONSE": "답을 만들지 못했습니다. 질문을 바꿔 보세요.",
}
#: Text a relay error body might carry. It must never be passed on.
RAW = "relay-raw-text-never-forwarded"
NEW_ID = re.compile(r"ai_[0-9a-f]{8}")

#: What a fake relay answers: (status code, JSON body or raw bytes), or an exception to raise.
Outcome = tuple[int, Any] | Exception


class FakeRelay:
    """Plays the relay's HTTP surface and records what the API sent it."""

    def __init__(self) -> None:
        self.status: Outcome = (200, {"configured": True, "model": "gpt-5.4-mini"})
        self.generate: Outcome = (200, {})
        self.answer({"reply": "설명", "sql": None})
        self.requests: list[httpx2.Request] = []
        self.sent: list[dict[str, Any]] = []

    def answer(self, payload: dict[str, Any] | str) -> None:
        """Make the AI answer with ``payload`` (a dict is sent as its JSON text)."""
        text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
        self.generate = (200, {"output_text": text, "input_tokens": 1200, "output_tokens": 80})

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        if request.url.path == "/v1/generate":
            self.sent.append(json.loads(request.content))
            outcome = self.generate
        else:
            outcome = self.status
        if isinstance(outcome, Exception):
            raise outcome
        status_code, body = outcome
        if isinstance(body, bytes):
            return httpx2.Response(status_code, content=body)
        return httpx2.Response(status_code, json=body)


@pytest.fixture
def relay(app: FastAPI) -> FakeRelay:
    fake = FakeRelay()
    app.state.assistant_relay = RelayClient(RELAY_URL, 30.0, transport=httpx2.MockTransport(fake))
    return fake


@pytest.fixture
def no_query_runs(app: FastAPI, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Records every query handed to the analytics store (there must be none)."""
    ran: list[str] = []
    store = app.state.analytics_store

    def refuse(sql: str, *args: Any, **kwargs: Any) -> None:
        ran.append(sql)
        raise AssertionError("a proposed query was executed")

    monkeypatch.setattr(store, "run_approved_select", refuse)
    return ran


@pytest.fixture
def shop(client: TestClient) -> TestClient:
    import_sales(client, ORDERS_CSV, "orders.csv")
    import_sales(client, PRODUCTS_CSV, "products.csv")
    return client


def error_of(response: Response) -> dict[str, Any]:
    error: dict[str, Any] = response.json()["error"]
    return error


def ask_sql(client: TestClient, question: str = "월별 합계를 보여줘", **fields: Any) -> Response:
    return client.post(ASK_SQL, json={"question": question, **fields})


def node(node_id: str, node_type: str, **params: Any) -> dict[str, Any]:
    return {"id": node_id, "type": node_type, "params": params}


def chain(*nodes: dict[str, Any], on_null_comparison: str = "exclude") -> dict[str, Any]:
    """A graph whose nodes feed each other in the given order."""
    ids = [item["id"] for item in nodes]
    edges = [
        {"source": a, "target": b, "target_handle": "input"} for a, b in itertools.pairwise(ids)
    ]
    return {
        "schema_version": 1,
        "nodes": copy.deepcopy(list(nodes)),
        "edges": edges,
        "settings": {"on_null_comparison": on_null_comparison},
    }


def checked(graph: dict[str, Any]) -> dict[str, Any]:
    """``graph`` as the API returns it (defaults filled in, no positions)."""
    parsed = PipelineGraph.model_validate(graph)
    for item in parsed.nodes:
        item.position = None
    dumped: dict[str, Any] = parsed.model_dump(mode="json")
    return dumped


def ask_pipeline(
    client: TestClient, graph: dict[str, Any], question: str = "중복을 지워줘", **fields: Any
) -> Response:
    return client.post(ASK_PIPELINE, json={"question": question, "graph": graph, **fields})


def propose(relay: FakeRelay, graph: dict[str, Any] | str | None, reply: str = "제안") -> None:
    graph_json = graph if graph is None or isinstance(graph, str) else json.dumps(graph)
    relay.answer({"reply": reply, "graph_json": graph_json})


# --- status -----------------------------------------------------------------------


def test_status_off_not_configured_ready(client: TestClient, relay: FakeRelay) -> None:
    relay.status = httpx2.ConnectError("name does not resolve")
    assert client.get(STATUS).json() == {"state": "off", "model": None}

    broken_answers: list[Outcome] = [
        (500, b"Internal Server Error"),
        (403, {"code": "FORBIDDEN_HOST"}),
        (200, []),
        (200, {"configured": True}),
    ]
    for broken in broken_answers:
        relay.status = broken
        assert client.get(STATUS).json() == {"state": "off", "model": None}, broken
    relay.status = httpx2.ReadTimeout("slow")
    assert client.get(STATUS).json() == {"state": "off", "model": None}

    relay.status = (200, {"configured": False, "model": "gpt-5.4-mini"})
    assert client.get(STATUS).json() == {"state": "not_configured", "model": None}

    relay.status = (200, {"configured": True, "model": "gpt-5.4-mini"})
    response = client.get(STATUS)
    assert response.status_code == 200
    assert response.json() == {"state": "ready", "model": "gpt-5.4-mini"}

    request = relay.requests[-1]
    assert (request.method, str(request.url)) == ("GET", f"{RELAY_URL}/v1/status")
    # The relay accepts this Host only.
    assert request.headers["host"] == "ai-relay:8100"
    # The settings page asks for the status: it never waits as long as a question.
    assert request.extensions["timeout"]["read"] == 5.0
    assert relay.sent == []


def test_the_app_builds_its_relay_client_and_gate_from_settings(app: FastAPI) -> None:
    settings = app.state.settings
    relay_client = app.state.assistant_relay
    assert isinstance(relay_client, RelayClient)
    assert relay_client.base_url == settings.ai_relay_url == RELAY_URL
    assert relay_client.timeout_seconds == settings.ai_timeout_seconds == 90.0
    gate = app.state.assistant_gate
    assert isinstance(gate, AssistantGate)
    assert gate.limit == settings.ai_max_concurrent == 2


def test_generate_waits_as_long_as_the_setting(client: TestClient, relay: FakeRelay) -> None:
    assert ask_sql(client).status_code == 200

    (request,) = [r for r in relay.requests if r.url.path == "/v1/generate"]
    assert request.extensions["timeout"]["read"] == 30.0
    assert request.headers["host"] == "ai-relay:8100"


# --- SQL Studio -------------------------------------------------------------------


def test_sql_answer_with_checked_proposal(
    client: TestClient, relay: FakeRelay, no_query_runs: list[str]
) -> None:
    sales = import_sales(client, ORDERS_CSV, "매출.csv")
    relay.answer({"reply": "매출 전체를 읽습니다.", "sql": 'SELECT * FROM "매출"'})

    response = ask_sql(client, current_sql="SELECT 1")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body == {
        "reply": "매출 전체를 읽습니다.",
        "proposal": {
            "sql": 'SELECT * FROM "매출"',
            "valid": True,
            "reason": None,
            "message": None,
            "tables": [
                {
                    "name": "매출",
                    "dataset_id": sales["dataset"]["id"],
                    "version_id": sales["version"]["id"],
                    "version_number": 1,
                }
            ],
        },
        "usage": {"input_tokens": 1200, "output_tokens": 80},
    }
    # Checked only: nothing was run.
    assert no_query_runs == []
    (sent,) = relay.sent
    assert sent["schema_name"] == "sql_answer"
    assert sent["json_schema"] == SQL_ANSWER_SCHEMA


def test_denied_sql_from_ai_is_reported_not_run(
    app: FastAPI, shop: TestClient, relay: FakeRelay, no_query_runs: list[str]
) -> None:
    settings = app.state.settings
    tables_before = app.state.analytics_store.list_tables()
    for label, sql in CORPUS:
        relay.answer({"reply": "이렇게 해 보세요.", "sql": sql})

        response = ask_sql(shop)

        assert response.status_code == 200, (label, response.text)
        proposal = response.json()["proposal"]
        cleaned = clean_sql(sql)
        if not cleaned:
            assert proposal is None, label
            continue
        with app.state.session_factory() as session:
            denied = inspect_query(session, settings, cleaned).denied
        assert denied is not None, label
        assert proposal["valid"] is False, label
        assert (proposal["reason"], proposal["message"]) == (denied.reason, denied.message), label
        assert proposal["tables"] == [], label
        assert proposal["sql"] == cleaned, label
    assert no_query_runs == []
    assert app.state.analytics_store.list_tables() == tables_before


@pytest.mark.parametrize(
    ("answer", "expected"),
    [
        ("```sql\nSELECT 1;\n```", "SELECT 1"),
        ("```\nSELECT 1\n```", "SELECT 1"),
        ("```SQL\n  SELECT 1 ;  \n```", "SELECT 1"),
        # Any language name: the model may label the query with its dialect.
        ("```duckdb\nSELECT 1;\n```", "SELECT 1"),
        ("```postgresql \nSELECT 1\n```", "SELECT 1"),
        ("```c++\r\nSELECT 1\r\n```", "SELECT 1"),
        ("```my_sql-2\nSELECT 1\n```", "SELECT 1"),
        # Not a fence: text after the language name is kept as it is.
        ("```sql SELECT 1```", "```sql SELECT 1```"),
        ("  SELECT 1;\n", "SELECT 1"),
        ("SELECT 1;;", "SELECT 1;"),
        ("SELECT ';' AS semicolon", "SELECT ';' AS semicolon"),
    ],
)
def test_clean_sql(answer: str, expected: str) -> None:
    assert clean_sql(answer) == expected


@pytest.mark.parametrize("blank", ["", "   ", "```sql\n```", ";", "```\n ; \n```"])
def test_clean_sql_can_leave_nothing(blank: str) -> None:
    assert clean_sql(blank) == ""


def test_sql_proposal_strips_fences_and_semicolon(client: TestClient, relay: FakeRelay) -> None:
    relay.answer({"reply": "상수 하나입니다.", "sql": "```sql\nSELECT 1;\n```"})

    proposal = ask_sql(client).json()["proposal"]

    assert proposal["sql"] == "SELECT 1"
    assert proposal["valid"] is True


@pytest.mark.parametrize("sql", [None, "", "  \n", "```sql\n\n```"])
def test_reply_without_sql_has_no_proposal(
    client: TestClient, relay: FakeRelay, sql: str | None
) -> None:
    relay.answer({"reply": "어떤 열을 합칠까요?", "sql": sql})

    response = ask_sql(client)

    assert response.status_code == 200
    assert response.json() == {
        "reply": "어떤 열을 합칠까요?",
        "proposal": None,
        "usage": {"input_tokens": 1200, "output_tokens": 80},
    }


# --- pipeline editor --------------------------------------------------------------


@pytest.fixture
def version_id(client: TestClient) -> str:
    version: str = import_sales(client)["version"]["id"]
    return version


def test_pipeline_proposal_changes_and_validation(
    client: TestClient, relay: FakeRelay, version_id: str
) -> None:
    source = node("src", "source", dataset_version_id=version_id)
    output = node("out", "output", dataset_name="정리된 매출")
    current = chain(source, output)
    proposed = chain(source, node("dedupe", "drop_duplicates", subset=None), output)
    propose(relay, proposed, reply="중복 제거 노드를 넣었습니다.")

    response = ask_pipeline(client, current)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["reply"] == "중복 제거 노드를 넣었습니다."
    assert body["proposal_error"] is None
    assert body["usage"] == {"input_tokens": 1200, "output_tokens": 80}
    proposal = body["proposal"]
    assert proposal["graph"] == checked(proposed)
    assert proposal["changes"] == {
        "added": [{"id": "dedupe", "type": "drop_duplicates"}],
        "removed": [],
        "changed": [],
        "edges_added": 2,
        "edges_removed": 1,
        "settings_changed": [],
    }
    validation = proposal["validation"]
    assert set(validation) == {
        "valid",
        "issues",
        "output_columns",
        "node_schemas",
        "execution_order",
    }
    assert (validation["valid"], validation["issues"]) == (True, [])
    assert validation["execution_order"] == ["src", "dedupe", "out"]
    assert [c["name"] for c in validation["output_columns"]] == [
        "order_id",
        "region",
        "amount",
        "channel",
    ]
    (sent,) = relay.sent
    assert sent["schema_name"] == "pipeline_answer"
    assert sent["json_schema"] == PIPELINE_ANSWER_SCHEMA


def test_pipeline_proposal_reports_removed_nodes(
    client: TestClient, relay: FakeRelay, version_id: str
) -> None:
    source = node("src", "source", dataset_version_id=version_id)
    region = node("has_region", "filter", column="region", operator="not_null")
    current = chain(source, region, node("out", "output", dataset_name="정리된 매출"))
    # Positions only place nodes; a node that moved has not changed.
    for index, item in enumerate(current["nodes"]):
        item["position"] = {"x": index * 200, "y": 40}
    proposed = chain(source, node("out", "output", dataset_name="새 이름"))
    propose(relay, proposed)

    changes = ask_pipeline(client, current).json()["proposal"]["changes"]

    assert changes == {
        "added": [],
        "removed": [{"id": "has_region", "type": "filter"}],
        "changed": [{"id": "out", "type": "output"}],
        "edges_added": 1,
        "edges_removed": 2,
        "settings_changed": [],
    }


def test_reused_id_with_other_type_gets_new_id(
    client: TestClient, relay: FakeRelay, version_id: str
) -> None:
    source = node("src", "source", dataset_version_id=version_id)
    output = node("out", "output", dataset_name="정리된 매출")
    current = chain(source, node("step", "filter", column="region", operator="not_null"), output)
    # The AI reuses the id "step" for a node of another type.
    proposed = chain(source, node("step", "sort", keys=[{"column": "amount"}]), output)
    propose(relay, proposed)

    proposal = ask_pipeline(client, current).json()["proposal"]

    graph = proposal["graph"]
    new_id = graph["nodes"][1]["id"]
    assert NEW_ID.fullmatch(new_id), new_id
    assert graph["nodes"][1]["type"] == "sort"
    assert [(e["source"], e["target"]) for e in graph["edges"]] == [
        ("src", new_id),
        (new_id, "out"),
    ]
    assert proposal["changes"] == {
        "added": [{"id": new_id, "type": "sort"}],
        "removed": [{"id": "step", "type": "filter"}],
        "changed": [],
        "edges_added": 2,
        "edges_removed": 2,
        "settings_changed": [],
    }
    assert proposal["validation"]["valid"] is True
    assert proposal["validation"]["execution_order"] == ["src", new_id, "out"]


def test_graph_settings_left_out_by_the_ai_are_kept(
    client: TestClient, relay: FakeRelay, version_id: str
) -> None:
    source = node("src", "source", dataset_version_id=version_id)
    output = node("out", "output", dataset_name="정리된 매출")
    current = chain(source, output, on_null_comparison="include")
    proposed = chain(source, node("dedupe", "drop_duplicates"), output)
    del proposed["settings"]
    propose(relay, proposed)

    proposal = ask_pipeline(client, current).json()["proposal"]

    # Not silently reset to the default ("exclude").
    assert proposal["graph"]["settings"] == {"on_null_comparison": "include"}
    assert proposal["changes"]["settings_changed"] == []


@pytest.mark.parametrize(
    ("proposed_policy", "settings_changed"),
    [("exclude", ["on_null_comparison"]), ("include", [])],
)
def test_graph_settings_the_ai_sets_are_reported(
    client: TestClient,
    relay: FakeRelay,
    version_id: str,
    proposed_policy: str,
    settings_changed: list[str],
) -> None:
    source = node("src", "source", dataset_version_id=version_id)
    output = node("out", "output", dataset_name="정리된 매출")
    current = chain(source, output, on_null_comparison="include")
    propose(relay, chain(source, output, on_null_comparison=proposed_policy))

    proposal = ask_pipeline(client, current).json()["proposal"]

    assert proposal["graph"]["settings"] == {"on_null_comparison": proposed_policy}
    assert proposal["changes"] == {
        "added": [],
        "removed": [],
        "changed": [],
        "edges_added": 0,
        "edges_removed": 0,
        "settings_changed": settings_changed,
    }


def test_duplicate_node_ids_make_the_proposal_unusable(
    client: TestClient, relay: FakeRelay, version_id: str
) -> None:
    source = node("src", "source", dataset_version_id=version_id)
    current = chain(source, node("out", "output", dataset_name="결과"))
    # The canvas keys nodes by id: two nodes "b" cannot be applied.
    proposed = chain(
        source,
        node("b", "filter", column="region", operator="not_null"),
        node("b", "sort", keys=[{"column": "amount"}]),
        node("out", "output", dataset_name="결과"),
    )
    propose(relay, proposed, reply="두 단계를 넣었습니다.")

    response = ask_pipeline(client, current)

    assert response.status_code == 200, response.text
    assert response.json() == {
        "reply": "두 단계를 넣었습니다.",
        "proposal": None,
        "proposal_error": PROPOSAL_ERROR,
        "usage": {"input_tokens": 1200, "output_tokens": 80},
    }


def canvas_case(version_id: str, case: str) -> dict[str, Any]:
    """A proposal whose one bad edge the canvas could not draw."""
    graph = chain(
        node("src", "source", dataset_version_id=version_id),
        node("f", "filter", column="region", operator="not_null"),
        node("out", "output", dataset_name="결과"),
    )
    edge = graph["edges"][0]
    if case == "missing source":
        edge["source"] = "ghost"
    elif case == "missing target":
        edge["target"] = "ghost"
    elif case == "bad handle":
        edge["target_handle"] = "left"
    elif case == "handle defaulted on a join":
        graph["nodes"].insert(2, node("j", "join", keys=[{"left": "region", "right": "region"}]))
        graph["edges"] = [
            {"source": "src", "target": "f"},
            {"source": "f", "target": "j"},
            {"source": "src", "target": "j", "target_handle": "right"},
            {"source": "j", "target": "out"},
        ]
    else:
        assert case == "edge out of an output node"
        graph["edges"].append({"source": "out", "target": "f", "target_handle": "input"})
    return graph


@pytest.mark.parametrize(
    "case",
    [
        "missing source",
        "missing target",
        "bad handle",
        "handle defaulted on a join",
        "edge out of an output node",
    ],
)
def test_edges_the_canvas_cannot_draw_make_the_proposal_unusable(
    client: TestClient, relay: FakeRelay, version_id: str, case: str
) -> None:
    current = chain(node("src", "source", dataset_version_id=version_id), node("out", "output"))
    proposed = canvas_case(version_id, case)
    # The graph itself can be read: only the edge is the problem.
    assert not edges_fit_the_canvas(PipelineGraph.model_validate(proposed))
    # Applied, such an edge would be invisible on the canvas and could not be deleted.
    propose(relay, proposed, reply="연결을 바꿨습니다.")

    response = ask_pipeline(client, current)

    assert response.status_code == 200, response.text
    assert response.json() == {
        "reply": "연결을 바꿨습니다.",
        "proposal": None,
        "proposal_error": PROPOSAL_ERROR,
        "usage": {"input_tokens": 1200, "output_tokens": 80},
    }


def test_a_proposal_whose_edges_the_canvas_can_draw_gets_a_card(
    client: TestClient, relay: FakeRelay, version_id: str
) -> None:
    source = node("src", "source", dataset_version_id=version_id)
    current = chain(source, node("out", "output", dataset_name="결과"))
    # Both join inputs and a defaulted "input" handle are inputs the canvas has.
    proposed = {
        "schema_version": 1,
        "nodes": [
            source,
            node("f", "filter", column="region", operator="not_null"),
            node("j", "join", keys=[{"left": "region", "right": "region"}]),
            node("out", "output", dataset_name="결과"),
        ],
        "edges": [
            {"source": "src", "target": "f"},
            {"source": "f", "target": "j", "target_handle": "left"},
            {"source": "src", "target": "j", "target_handle": "right"},
            {"source": "j", "target": "out"},
        ],
    }
    propose(relay, proposed)

    body = ask_pipeline(client, current).json()

    assert body["proposal_error"] is None
    assert body["proposal"]["validation"]["valid"] is True
    assert [e["target_handle"] for e in body["proposal"]["graph"]["edges"]] == [
        "input",
        "left",
        "right",
        "input",
    ]


@pytest.mark.parametrize(
    "graph_json",
    [
        "{not json",
        "[]",
        json.dumps({"schema_version": 1, "nodes": [node("x", "python", code="1")], "edges": []}),
        json.dumps({"schema_version": 2, "nodes": [], "edges": []}),
        json.dumps({"schema_version": 1, "nodes": [node("../x", "output")], "edges": []}),
    ],
)
def test_unparseable_graph_gives_reply_and_proposal_error(
    client: TestClient, relay: FakeRelay, version_id: str, graph_json: str
) -> None:
    current = chain(node("src", "source", dataset_version_id=version_id), node("out", "output"))
    propose(relay, graph_json, reply="이렇게 바꿔 보세요.")

    response = ask_pipeline(client, current)

    assert response.status_code == 200, response.text
    assert response.json() == {
        "reply": "이렇게 바꿔 보세요.",
        "proposal": None,
        "proposal_error": PROPOSAL_ERROR,
        "usage": {"input_tokens": 1200, "output_tokens": 80},
    }


@pytest.mark.parametrize("graph_json", [None, "", "  "])
def test_reply_without_graph_has_no_proposal(
    client: TestClient, relay: FakeRelay, version_id: str, graph_json: str | None
) -> None:
    current = chain(node("src", "source", dataset_version_id=version_id), node("out", "output"))
    propose(relay, graph_json, reply="어떤 열을 기준으로 할까요?")

    body = ask_pipeline(client, current).json()

    assert (body["reply"], body["proposal"], body["proposal_error"]) == (
        "어떤 열을 기준으로 할까요?",
        None,
        None,
    )


def test_an_invalid_proposal_is_returned_with_its_issues(
    client: TestClient, relay: FakeRelay, version_id: str
) -> None:
    source = node("src", "source", dataset_version_id=version_id)
    current = chain(source, node("out", "output", dataset_name="결과"))
    proposed = chain(
        source, node("f", "filter", column="없는열", operator="eq", value=1), node("out", "output")
    )
    propose(relay, proposed)

    proposal = ask_pipeline(client, current).json()["proposal"]

    assert proposal["validation"]["valid"] is False
    assert ("f", "column") in [
        (issue["node_id"], issue["field"]) for issue in proposal["validation"]["issues"]
    ]
    assert proposal["changes"]["added"] == [{"id": "f", "type": "filter"}]


# --- pure helpers -----------------------------------------------------------------


def parse(graph: dict[str, Any]) -> PipelineGraph:
    return PipelineGraph.model_validate(graph)


def test_graph_changes_compares_params_exactly_and_ignores_positions() -> None:
    before = chain(
        node("src", "source"),
        node("f", "filter", column="a", operator="eq", value=1),
        node("out", "output"),
    )
    before["nodes"][1]["position"] = {"x": 1, "y": 2}
    same = chain(
        node("src", "source", dataset_version_id=None),
        node("f", "filter", column="a", operator="eq", value=1),
        node("out", "output", dataset_name=""),
    )
    # True is not 1, and 1.0 is not 1, for a filter value.
    as_bool = chain(
        node("src", "source"),
        node("f", "filter", column="a", operator="eq", value=True),
        node("out", "output"),
    )
    as_float = chain(
        node("src", "source"),
        node("f", "filter", column="a", operator="eq", value=1.0),
        node("out", "output"),
    )

    unchanged = graph_changes(parse(before), parse(same))
    assert unchanged.model_dump() == {
        "added": [],
        "removed": [],
        "changed": [],
        "edges_added": 0,
        "edges_removed": 0,
        "settings_changed": [],
    }
    for after in (as_bool, as_float):
        assert [c.id for c in graph_changes(parse(before), parse(after)).changed] == ["f"]


def test_graph_changes_names_changed_graph_settings() -> None:
    nodes = (node("src", "source"), node("out", "output"))
    exclude = parse(chain(*nodes))
    include = parse(chain(*nodes, on_null_comparison="include"))

    assert graph_changes(exclude, include).settings_changed == ["on_null_comparison"]
    assert graph_changes(include, include).settings_changed == []


def test_graph_changes_counts_rewired_edges() -> None:
    before = parse(chain(node("a", "source"), node("b", "sort"), node("out", "output")))
    after = parse(chain(node("a", "source"), node("out", "output")))
    after.edges.append(after.edges[0].model_copy(update={"target_handle": "left"}))

    changes = graph_changes(before, after)

    assert (changes.edges_added, changes.edges_removed) == (2, 2)
    assert [(c.id, c.type) for c in changes.removed] == [("b", "sort")]


def test_settle_ids_keeps_ids_of_the_same_type_and_avoids_every_taken_id() -> None:
    before = parse(chain(node("a", "source"), node("b", "filter"), node("out", "output")))
    after = parse(chain(node("a", "source"), node("b", "sort"), node("out", "output")))

    settled = settle_ids(before, after)

    ids = [item.id for item in settled.nodes]
    assert ids[0] == "a"
    assert ids[2] == "out"
    assert NEW_ID.fullmatch(ids[1])
    assert ids[1] not in {"a", "b", "out"}
    assert [(e.source, e.target) for e in settled.edges] == [("a", ids[1]), (ids[1], "out")]
    # Nothing to settle: the same graph comes back.
    assert settle_ids(before, before) == before


def test_settle_ids_leaves_a_duplicated_id_to_validation() -> None:
    before = parse(chain(node("a", "source"), node("b", "filter"), node("out", "output")))
    after = parse(
        chain(node("a", "source"), node("b", "sort"), node("b", "filter"), node("out", "output"))
    )

    assert settle_ids(before, after) == after


# --- errors -----------------------------------------------------------------------


@pytest.mark.parametrize(
    "answer",
    [
        "그냥 글입니다",
        "",
        "[]",
        '"reply"',
        json.dumps({"reply": "설명"}),
        json.dumps({"reply": 3, "sql": None}),
        json.dumps({"reply": "설명", "sql": 7}),
        json.dumps({"reply": "설명", "sql": None, "extra": RAW}),
        "[" * 100_000,
    ],
)
def test_non_json_answer_is_bad_response(client: TestClient, relay: FakeRelay, answer: str) -> None:
    relay.answer(answer)

    response = ask_sql(client)

    assert response.status_code == 502
    error = error_of(response)
    assert (error["code"], error["message"]) == ("AI_BAD_RESPONSE", MESSAGES["AI_BAD_RESPONSE"])
    assert RAW not in response.text
    assert "그냥 글" not in response.text


def test_a_pipeline_answer_must_have_its_own_shape(
    client: TestClient, relay: FakeRelay, version_id: str
) -> None:
    current = chain(node("src", "source", dataset_version_id=version_id), node("out", "output"))
    relay.answer({"reply": "설명", "sql": "SELECT 1"})

    response = ask_pipeline(client, current)

    assert response.status_code == 502
    assert error_of(response)["code"] == "AI_BAD_RESPONSE"


@pytest.mark.parametrize(
    ("relay_status", "relay_code", "status", "code"),
    [
        (503, "NOT_CONFIGURED", 503, "AI_NOT_CONFIGURED"),
        (502, "AUTH_FAILED", 502, "AI_AUTH_FAILED"),
        (429, "RATE_LIMITED", 429, "AI_RATE_LIMITED"),
        (504, "TIMEOUT", 504, "AI_TIMEOUT"),
        (502, "BAD_RESPONSE", 502, "AI_BAD_RESPONSE"),
        (502, "UPSTREAM_ERROR", 502, "AI_BAD_RESPONSE"),
        (422, "INVALID_REQUEST", 502, "AI_BAD_RESPONSE"),
        (403, "FORBIDDEN_HOST", 502, "AI_BAD_RESPONSE"),
        (500, "SOMETHING_NEW", 502, "AI_BAD_RESPONSE"),
    ],
)
def test_relay_errors_map_to_api_errors(
    client: TestClient,
    relay: FakeRelay,
    relay_status: int,
    relay_code: str,
    status: int,
    code: str,
) -> None:
    relay.generate = (relay_status, {"code": relay_code, "detail": RAW})

    for response in (ask_sql(client), ask_pipeline(client, chain(node("out", "output")))):
        assert response.status_code == status
        error = error_of(response)
        assert (error["code"], error["message"]) == (code, MESSAGES[code])
        assert error["details"] == []
        assert RAW not in response.text


@pytest.mark.parametrize(
    "body",
    [
        (500, b"<html>Internal Server Error " + RAW.encode() + b"</html>"),
        (502, {"message": RAW}),
        (200, {"text": RAW}),
        (200, {"output_text": None, "input_tokens": 1, "output_tokens": 1}),
        (200, b"not json " + RAW.encode()),
        (200, b"[" * 100_000),
        (502, b"[" * 100_000),
    ],
)
def test_a_relay_body_that_is_not_its_contract_is_bad_response(
    client: TestClient, relay: FakeRelay, body: tuple[int, Any]
) -> None:
    relay.generate = body

    response = ask_sql(client)

    assert response.status_code == 502
    assert error_of(response)["code"] == "AI_BAD_RESPONSE"
    assert RAW not in response.text


@pytest.mark.parametrize(
    ("failure", "status", "code"),
    [
        (httpx2.ConnectError("name does not resolve"), 503, "AI_UNAVAILABLE"),
        (httpx2.RemoteProtocolError("connection closed"), 503, "AI_UNAVAILABLE"),
        (httpx2.ReadTimeout("no answer in time"), 504, "AI_TIMEOUT"),
        (httpx2.ConnectTimeout("no answer in time"), 504, "AI_TIMEOUT"),
    ],
)
def test_relay_unreachable_is_unavailable(
    client: TestClient, relay: FakeRelay, failure: Exception, status: int, code: str
) -> None:
    relay.generate = failure

    response = ask_sql(client)

    assert response.status_code == status
    error = error_of(response)
    assert (error["code"], error["message"]) == (code, MESSAGES[code])
    assert str(failure) not in response.text


def test_context_too_large_is_refused_before_anything_is_sent(
    settings: Settings, client: TestClient, relay: FakeRelay
) -> None:
    settings.ai_max_context_chars = 50
    body = {"question": "q", "current_sql": "SELECT 1 AS " + "x" * 100}

    for url in (ASK_SQL, PREVIEW_SQL):
        response = client.post(url, json=body)
        assert response.status_code == 413, url
        assert error_of(response)["code"] == "AI_CONTEXT_TOO_LARGE"
    assert relay.sent == []


def test_concurrency_limit(app: FastAPI, client: TestClient, relay: FakeRelay) -> None:
    gate: AssistantGate = app.state.assistant_gate
    current = chain(node("out", "output"))

    with gate.slot(), gate.slot():
        refused = [ask_sql(client), ask_pipeline(client, current)]
        # Nothing leaves while the gate is full; a preview sends nothing anyway.
        assert client.post(PREVIEW_SQL, json={"question": "q"}).status_code == 200
        assert client.get(STATUS).status_code == 200

    for response in refused:
        assert response.status_code == 429
        error = error_of(response)
        assert error["code"] == "RESOURCE_LIMIT"
        assert error["message"] == (
            "AI 도우미가 다른 질문에 답하는 중입니다(동시에 최대 2개). "
            "답을 받은 뒤 다시 시도해 주세요."
        )
    assert relay.sent == []
    # The slots were given back.
    assert ask_sql(client).status_code == 200


def test_a_failed_question_gives_its_slot_back(
    app: FastAPI, client: TestClient, relay: FakeRelay
) -> None:
    relay.generate = httpx2.ConnectError("down")
    for _ in range(3):
        assert ask_sql(client).status_code == 503
    relay.answer({"reply": "설명", "sql": None})
    assert ask_sql(client).status_code == 200


def test_assistant_gate_refuses_beyond_its_limit() -> None:
    gate = AssistantGate(1)
    with gate.slot(), pytest.raises(AppError) as refused, gate.slot():
        pass
    assert (refused.value.code, refused.value.status_code) == ("RESOURCE_LIMIT", 429)
    assert refused.value.message == (
        "AI 도우미가 다른 질문에 답하는 중입니다. 답을 받은 뒤 다시 시도해 주세요."
    )
    with gate.slot():
        pass


# --- what is sent -----------------------------------------------------------------


def test_preview_matches_what_is_sent(shop: TestClient, relay: FakeRelay, version_id: str) -> None:
    sql_body = {
        "question": "제품별 수량 합계",
        "current_sql": "SELECT * FROM orders",
        "last_error": "UNKNOWN_TABLE: 없는 데이터셋",
        "history": [
            {"role": "user", "text": "주문 수는?"},
            {"role": "assistant", "text": "세어 봅니다.", "sql": "SELECT count(*) FROM orders"},
        ],
    }
    graph = chain(
        node("src", "source", dataset_version_id=version_id),
        node("f", "filter", column="region", operator="eq", value="서울"),
        node("out", "output", dataset_name="서울 매출"),
    )
    pipeline_body = {"question": "부산도 넣어줘", "graph": graph, "selected_node_id": "f"}
    relay.answer({"reply": "설명", "sql": None})

    for preview_url, ask_url, body, schema_name, schema in (
        (PREVIEW_SQL, ASK_SQL, sql_body, "sql_answer", SQL_ANSWER_SCHEMA),
        (PREVIEW_PIPELINE, ASK_PIPELINE, pipeline_body, "pipeline_answer", PIPELINE_ANSWER_SCHEMA),
    ):
        relay.sent.clear()
        if ask_url == ASK_PIPELINE:
            propose(relay, None)
        preview = shop.post(preview_url, json=body)
        assert preview.status_code == 200, preview.text
        assert relay.sent == []  # a preview sends nothing

        assert shop.post(ask_url, json=body).status_code == 200
        (sent,) = relay.sent
        # The relay's own request contract accepts it.
        GenerateRequest.model_validate(sent)
        assert set(sent) == {"instructions", "messages", "schema_name", "json_schema"}
        assert {key: sent[key] for key in ("instructions", "messages", "schema_name")} == (
            preview.json()
        )
        assert sent["schema_name"] == schema_name
        assert sent["json_schema"] == schema
        assert len(sent["messages"]) == (3 if ask_url == ASK_SQL else 1)


def test_logs_hold_no_question_context_or_answer(
    client: TestClient, relay: FakeRelay, version_id: str, caplog: pytest.LogCaptureFixture
) -> None:
    secrets = {
        "question": "질문-비밀-3f9c",
        "reply": "답-비밀-7a21",
        "sql": "sql-비밀-55d1",
        "filter": "필터-비밀-88e0",
        "history": "이전-비밀-41b7",
    }
    graph = chain(
        node("src", "source", dataset_version_id=version_id),
        node("f", "filter", column="region", operator="eq", value=secrets["filter"]),
        node("out", "output"),
    )
    history = [{"role": "user", "text": secrets["history"]}]

    with caplog.at_level(logging.DEBUG, logger="datacraft"):
        relay.answer({"reply": secrets["reply"], "sql": f"SELECT '{secrets['sql']}' AS x"})
        assert ask_sql(client, secrets["question"], history=history).status_code == 200
        propose(relay, graph, reply=secrets["reply"])
        assert ask_pipeline(client, graph, secrets["question"]).status_code == 200
        propose(relay, "{" + secrets["filter"], reply=secrets["reply"])
        assert ask_pipeline(client, graph, secrets["question"]).status_code == 200
        relay.answer(secrets["reply"])
        assert ask_sql(client, secrets["question"]).status_code == 502
        relay.generate = (502, {"code": "AUTH_FAILED", "detail": secrets["reply"]})
        assert ask_sql(client, secrets["question"]).status_code == 502
        relay.generate = httpx2.ConnectError(secrets["reply"])
        assert ask_sql(client, secrets["question"]).status_code == 503
        assert client.post(PREVIEW_SQL, json={"question": secrets["question"]}).status_code == 200

    records = [r for r in caplog.records if r.name.startswith("datacraft")]
    assert any(r.__dict__.get("path") == ASK_SQL for r in records)
    for label, secret in secrets.items():
        assert secret not in caplog.text, label
        for record in records:
            assert secret not in json.dumps(record.__dict__, default=str, ensure_ascii=False), label


def test_mutations_need_origin_and_csrf(bare_client: TestClient, relay: FakeRelay) -> None:
    for url in POSTS:
        for headers in ({}, {"Origin": BROWSER_HEADERS["Origin"]}, {"X-Requested-With": "x"}):
            response = bare_client.post(url, headers=headers, json={"question": "q"})
            assert response.status_code == 403, (url, headers)
            assert error_of(response)["code"] == "FORBIDDEN_ORIGIN"
    assert relay.sent == []
    # The same request from the app's own pages reaches the route.
    response = bare_client.post(PREVIEW_SQL, headers=BROWSER_HEADERS, json={"question": "q"})
    assert response.status_code == 200


def test_status_refuses_a_foreign_host(bare_client: TestClient, relay: FakeRelay) -> None:
    assert bare_client.get(STATUS, headers={"Host": "evil.example"}).status_code == 403
    assert relay.requests == []


def test_requests_are_bounded(client: TestClient, relay: FakeRelay) -> None:
    too_long = ask_sql(client, "가" * 2001)
    extra = client.post(ASK_SQL, json={"question": "q", "model": "gpt-4o"})
    history = ask_sql(client, history=[{"role": "user", "text": "t"}] * 11)
    system = ask_sql(client, history=[{"role": "system", "text": "t"}])

    for response in (too_long, extra, history, system):
        assert response.status_code == 422
        assert error_of(response)["code"] == "VALIDATION_ERROR"
    assert relay.sent == []
