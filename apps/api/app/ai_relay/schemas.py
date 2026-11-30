"""Pydantic contracts of the relay HTTP surface."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

#: Carries the per-run token when the relay runs without Docker (ADR-036).
RELAY_TOKEN_HEADER = "x-datacraft-relay-token"  # noqa: S105 - a header name

RelayErrorCode = Literal[
    "NOT_CONFIGURED",
    "AUTH_FAILED",
    "RATE_LIMITED",
    "TIMEOUT",
    "BAD_RESPONSE",
    "UPSTREAM_ERROR",
    "INVALID_REQUEST",
    "FORBIDDEN_HOST",
]


class RelayMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(max_length=100_000)


class GenerateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    instructions: str = Field(max_length=40_000)
    messages: list[RelayMessage] = Field(min_length=1, max_length=21)
    schema_name: str = Field(pattern=r"^[a-z_]{1,64}$")
    json_schema: dict[str, Any]


class GenerateResult(BaseModel):
    output_text: str
    input_tokens: int
    output_tokens: int


class RelayStatus(BaseModel):
    configured: bool
    model: str


class RelayErrorOut(BaseModel):
    code: RelayErrorCode
