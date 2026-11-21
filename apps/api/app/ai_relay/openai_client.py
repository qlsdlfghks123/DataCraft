"""Minimal OpenAI Responses API client. The key is only used to build the auth header."""

from __future__ import annotations

from typing import Any

import httpx2

from app.ai_relay.config import RelaySettings
from app.ai_relay.schemas import GenerateRequest, GenerateResult, RelayErrorCode


class UpstreamError(Exception):
    """A classified failure. Carries no upstream body, so nothing secret can leak."""

    def __init__(self, code: RelayErrorCode, status_code: int) -> None:
        super().__init__(code)
        self.code: RelayErrorCode = code
        self.status_code = status_code


def build_payload(settings: RelaySettings, request: GenerateRequest) -> dict[str, Any]:
    return {
        "model": settings.model,
        "store": False,
        "instructions": request.instructions,
        "input": [{"role": m.role, "content": m.content} for m in request.messages],
        "max_output_tokens": settings.max_output_tokens,
        "text": {
            "format": {
                "type": "json_schema",
                "name": request.schema_name,
                "schema": request.json_schema,
                "strict": True,
            }
        },
    }


def _bad() -> UpstreamError:
    return UpstreamError("BAD_RESPONSE", 502)


def _token_count(usage: object, key: str) -> int:
    value = usage.get(key) if isinstance(usage, dict) else None
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def _parse(body: object) -> GenerateResult:
    if not isinstance(body, dict) or body.get("status") != "completed":
        raise _bad()
    output = body.get("output")
    if not isinstance(output, list):
        raise _bad()
    message = next((i for i in output if isinstance(i, dict) and i.get("type") == "message"), None)
    content = message.get("content") if message is not None else None
    first = content[0] if isinstance(content, list) and content else None
    if not isinstance(first, dict) or first.get("type") != "output_text":
        raise _bad()
    text = first.get("text")
    if not isinstance(text, str):
        raise _bad()
    usage = body.get("usage")
    return GenerateResult(
        output_text=text,
        input_tokens=_token_count(usage, "input_tokens"),
        output_tokens=_token_count(usage, "output_tokens"),
    )


def call_responses(
    client: httpx2.Client, settings: RelaySettings, request: GenerateRequest
) -> GenerateResult:
    if settings.openai_api_key is None:
        raise UpstreamError("NOT_CONFIGURED", 503)
    headers = {"Authorization": f"Bearer {settings.openai_api_key.get_secret_value()}"}
    url = f"{settings.base_url.rstrip('/')}/responses"
    try:
        response = client.post(
            url,
            json=build_payload(settings, request),
            headers=headers,
            timeout=settings.upstream_timeout_seconds,
        )
    except httpx2.TimeoutException:
        raise UpstreamError("TIMEOUT", 504) from None
    except httpx2.HTTPError:
        raise UpstreamError("UPSTREAM_ERROR", 502) from None
    if response.status_code == 401:
        raise UpstreamError("AUTH_FAILED", 502)
    if response.status_code == 429:
        raise UpstreamError("RATE_LIMITED", 429)
    if not 200 <= response.status_code < 300:
        raise UpstreamError("UPSTREAM_ERROR", 502)
    try:
        body = response.json()
    except ValueError:
        raise _bad() from None
    return _parse(body)
