"""Tests for the data-free ``ai-relay`` service (fake transports only, never the real OpenAI)."""

from __future__ import annotations

import io
import json
import logging
import subprocess
import sys
from collections.abc import Callable
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

from app.ai_relay.config import RelaySettings
from app.ai_relay.main import create_relay_app
from app.ai_relay.openai_client import build_payload
from app.ai_relay.schemas import GenerateRequest

FAKE_KEY = "sk-test-not-real"
QUESTION = "secret-question-about-salaries"
ANSWER = '{"reply":"ok"}'
SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"reply": {"type": "string"}},
    "required": ["reply"],
    "additionalProperties": False,
}
UPSTREAM_ERROR_TEXT = "Incorrect API key provided: sk-test-not-real"


def _settings(key: str | None = FAKE_KEY, **overrides: Any) -> RelaySettings:
    return RelaySettings(_env_file=None, OPENAI_API_KEY=key, **overrides)


def _request_body(question: str = "q") -> dict[str, Any]:
    return {
        "instructions": "be brief",
        "messages": [{"role": "user", "content": question}],
        "schema_name": "sql_answer",
        "json_schema": SCHEMA,
    }


def _completed(text: str = ANSWER) -> dict[str, Any]:
    return {
        "status": "completed",
        "output": [
            {"type": "reasoning", "summary": []},
            {"type": "message", "content": [{"type": "output_text", "text": text}]},
        ],
        "usage": {"input_tokens": 32, "output_tokens": 18},
    }


class Recorder:
    def __init__(self, respond: Callable[[httpx2.Request], httpx2.Response]) -> None:
        self.respond = respond
        self.requests: list[httpx2.Request] = []

    def __call__(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        return self.respond(request)


def _make(
    respond: Callable[[httpx2.Request], httpx2.Response] | None = None,
    settings: RelaySettings | None = None,
    base_url: str = "http://ai-relay:8100",
) -> tuple[TestClient, Recorder]:
    recorder = Recorder(respond or (lambda _r: httpx2.Response(200, json=_completed())))
    app = create_relay_app(settings or _settings(), transport=httpx2.MockTransport(recorder))
    return TestClient(app, base_url=base_url), recorder


def test_payload_sends_model_schema_and_store_false() -> None:
    request = GenerateRequest.model_validate(_request_body("q"))
    payload = build_payload(_settings(), request)
    assert payload["model"] == "gpt-5.4-mini"
    assert payload["store"] is False
    assert payload["text"]["format"] == {
        "type": "json_schema",
        "name": "sql_answer",
        "schema": SCHEMA,
        "strict": True,
    }
    assert payload["instructions"] == request.instructions
    assert payload["max_output_tokens"] == 4000
    assert payload["input"] == [{"role": "user", "content": "q"}]


def test_generate_returns_output_text_and_usage() -> None:
    client, recorder = _make()
    response = client.post("/v1/generate", json=_request_body())
    assert response.status_code == 200
    assert response.json() == {"output_text": ANSWER, "input_tokens": 32, "output_tokens": 18}
    (sent,) = recorder.requests
    assert str(sent.url) == "https://api.openai.com/v1/responses"
    assert sent.headers["authorization"] == f"Bearer {FAKE_KEY}"
    assert json.loads(sent.content)["store"] is False


@pytest.mark.parametrize("blank", [None, "", "  ", " \r"])
def test_status_reports_configuration_without_the_key(blank: str | None) -> None:
    client, _ = _make(settings=_settings(key=blank))
    assert client.get("/v1/status").json() == {"configured": False, "model": "gpt-5.4-mini"}
    client, _ = _make()
    response = client.get("/v1/status")
    assert response.json() == {"configured": True, "model": "gpt-5.4-mini"}
    assert FAKE_KEY not in response.text


def test_settings_repr_hides_the_key() -> None:
    settings = _settings()
    assert FAKE_KEY not in repr(settings)
    assert FAKE_KEY not in str(settings)


@pytest.mark.parametrize("blank", [None, "", "  ", " \r"])
def test_generate_without_key_is_not_configured(blank: str | None) -> None:
    client, recorder = _make(settings=_settings(key=blank))
    response = client.post("/v1/generate", json=_request_body())
    assert response.status_code == 503
    assert response.json() == {"code": "NOT_CONFIGURED"}
    assert recorder.requests == []


@pytest.mark.parametrize(
    ("upstream", "status", "code"),
    [(401, 502, "AUTH_FAILED"), (429, 429, "RATE_LIMITED"), (500, 502, "UPSTREAM_ERROR")],
)
def test_upstream_errors_map_to_codes(upstream: int, status: int, code: str) -> None:
    client, _ = _make(
        lambda _r: httpx2.Response(upstream, json={"error": {"message": UPSTREAM_ERROR_TEXT}})
    )
    response = client.post("/v1/generate", json=_request_body())
    assert response.status_code == status
    assert response.json() == {"code": code}
    assert "Incorrect API key" not in response.text
    assert FAKE_KEY not in response.text


def test_upstream_timeout_is_timeout() -> None:
    def respond(_r: httpx2.Request) -> httpx2.Response:
        raise httpx2.TimeoutException("slow " + FAKE_KEY)

    client, _ = _make(respond)
    response = client.post("/v1/generate", json=_request_body())
    assert response.status_code == 504
    assert response.json() == {"code": "TIMEOUT"}


def test_connection_failure_is_upstream_error() -> None:
    def respond(_r: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("no route " + FAKE_KEY)

    client, _ = _make(respond)
    response = client.post("/v1/generate", json=_request_body())
    assert response.status_code == 502
    assert response.json() == {"code": "UPSTREAM_ERROR"}


@pytest.mark.parametrize(
    "body",
    [
        {"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}},
        {"status": "incomplete", "incomplete_details": {"reason": "content_filter"}},
        {
            "status": "completed",
            "output": [{"type": "message", "content": [{"type": "refusal", "refusal": "no"}]}],
        },
        {"status": "completed", "output": [{"type": "reasoning", "summary": []}]},
        {"status": "completed", "output": [{"type": "message", "content": []}]},
    ],
    ids=["max_tokens", "content_filter", "refusal", "no_message_item", "empty_content"],
)
def test_unusable_answers_are_bad_response(body: dict[str, Any]) -> None:
    client, _ = _make(lambda _r: httpx2.Response(200, json=body))
    response = client.post("/v1/generate", json=_request_body())
    assert response.status_code == 502
    assert response.json() == {"code": "BAD_RESPONSE"}


def test_non_json_success_body_is_bad_response() -> None:
    client, _ = _make(lambda _r: httpx2.Response(200, content=b"<html>"))
    response = client.post("/v1/generate", json=_request_body())
    assert response.status_code == 502
    assert response.json() == {"code": "BAD_RESPONSE"}


def test_wrong_host_is_refused() -> None:
    client, recorder = _make(base_url="http://evil:8100")
    assert client.post("/v1/generate", json=_request_body()).status_code == 403
    assert client.get("/v1/status").status_code == 403
    assert recorder.requests == []


def test_invalid_request_is_rejected_before_upstream() -> None:
    client, recorder = _make()
    bad = {**_request_body(), "schema_name": "Not Valid!"}
    assert client.post("/v1/generate", json=bad).status_code == 422
    assert recorder.requests == []


def test_422_body_is_only_the_code_and_echoes_nothing() -> None:
    client, recorder = _make()
    oversized = _request_body("oversized-secret-" + "x" * 100_001)
    missing = {k: v for k, v in _request_body(QUESTION).items() if k != "schema_name"}
    for body in (oversized, missing):
        response = client.post("/v1/generate", json=body)
        assert response.status_code == 422
        assert response.json() == {"code": "INVALID_REQUEST"}
        assert "oversized-secret" not in response.text
        assert QUESTION not in response.text
    assert recorder.requests == []


def test_deployed_log_line_is_json_with_metadata_only(
    capsys: pytest.CaptureFixture[str],
) -> None:
    from app.core.logging import JsonFormatter

    client, _ = _make(lambda _r: httpx2.Response(200, json=_completed("the-secret-answer")))
    handlers = [
        h for h in logging.getLogger("datacraft").handlers if getattr(h, "_datacraft", False)
    ]
    assert handlers, "create_relay_app must configure logging"
    assert isinstance(handlers[0].formatter, JsonFormatter)
    assert logging.getLogger("datacraft.ai_relay").getEffectiveLevel() <= logging.INFO
    stream = io.StringIO()
    probe = logging.StreamHandler(stream)
    probe.setFormatter(JsonFormatter())
    log = logging.getLogger("datacraft.ai_relay")
    log.addHandler(probe)
    try:
        client.post("/v1/generate", json=_request_body(QUESTION))
    finally:
        log.removeHandler(probe)
    line = json.loads(stream.getvalue().strip().splitlines()[-1])
    assert line["code"] == "OK"
    assert line["input_tokens"] == 32
    assert line["output_tokens"] == 18
    assert isinstance(line["duration_ms"], int)
    assert len(line["request_id"]) == 32
    for secret in (QUESTION, "the-secret-answer", FAKE_KEY):
        assert secret not in stream.getvalue()


def test_logs_hold_no_prompt_answer_or_key(caplog: pytest.LogCaptureFixture) -> None:
    client, _ = _make(lambda _r: httpx2.Response(200, json=_completed("the-secret-answer")))
    with caplog.at_level(logging.DEBUG, logger="datacraft.ai_relay"):
        assert client.post("/v1/generate", json=_request_body(QUESTION)).status_code == 200
    records = [r for r in caplog.records if r.name == "datacraft.ai_relay"]
    assert len(records) == 1
    record = records[0]
    assert record.__dict__["code"] == "OK"
    assert record.__dict__["input_tokens"] == 32
    assert record.__dict__["output_tokens"] == 18
    assert "request_id" in record.__dict__
    assert "duration_ms" in record.__dict__
    for secret in (QUESTION, "the-secret-answer", FAKE_KEY, "be brief"):
        assert secret not in caplog.text
        assert secret not in json.dumps(record.__dict__, default=str)


def test_error_logs_hold_only_the_code(caplog: pytest.LogCaptureFixture) -> None:
    client, _ = _make(lambda _r: httpx2.Response(401, json={"error": UPSTREAM_ERROR_TEXT}))
    with caplog.at_level(logging.DEBUG, logger="datacraft.ai_relay"):
        client.post("/v1/generate", json=_request_body(QUESTION))
    assert "AUTH_FAILED" in json.dumps(caplog.records[-1].__dict__, default=str)
    assert FAKE_KEY not in caplog.text
    assert QUESTION not in caplog.text


def _crash(_request: httpx2.Request) -> httpx2.Response:
    raise RuntimeError("a bug, not an HTTP error: " + QUESTION)


@pytest.mark.parametrize(
    ("key", "respond"),
    [
        # A typographic apostrophe pasted with the key: a header cannot carry it.
        (FAKE_KEY + "’", None),
        (FAKE_KEY, _crash),
    ],
    ids=["non_ascii_key", "unexpected_error"],
)
def test_an_unexpected_failure_is_logged_as_internal_error(
    caplog: pytest.LogCaptureFixture,
    key: str,
    respond: Callable[[httpx2.Request], httpx2.Response] | None,
) -> None:
    recorder = Recorder(respond or (lambda _r: httpx2.Response(200, json=_completed())))
    app = create_relay_app(_settings(key=key), transport=httpx2.MockTransport(recorder))
    client = TestClient(app, base_url="http://ai-relay:8100", raise_server_exceptions=False)
    with caplog.at_level(logging.DEBUG, logger="datacraft.ai_relay"):
        response = client.post("/v1/generate", json=_request_body(QUESTION))
    assert response.status_code == 500
    for secret in (FAKE_KEY, QUESTION):
        assert secret not in response.text
    records = [r for r in caplog.records if r.name == "datacraft.ai_relay"]
    assert [r.__dict__["code"] for r in records] == ["INTERNAL_ERROR"]
    for secret in (FAKE_KEY, QUESTION, "be brief"):
        assert secret not in caplog.text
        assert secret not in json.dumps(records[0].__dict__, default=str)


def test_custom_base_url_warns_without_the_key(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger="datacraft.ai_relay"):
        create_relay_app(_settings(base_url="http://fake-openai:9999/v1"))
    assert "http://fake-openai:9999/v1" in caplog.text
    assert FAKE_KEY not in caplog.text


def test_default_base_url_does_not_warn(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger="datacraft.ai_relay"):
        create_relay_app(_settings())
    assert caplog.records == []


def test_relay_imports_no_storage_modules() -> None:
    code = (
        "import sys, app.ai_relay.main; "
        "print(sorted(m for m in sys.modules if m.startswith("
        "('app.db','app.services','app.core.storage','app.core.config'))))"
    )
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code], capture_output=True, text=True, check=True, timeout=60
    )
    assert result.stdout.strip() == "[]"
