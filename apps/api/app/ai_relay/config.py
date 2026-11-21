"""Relay settings. Deliberately independent of ``app.core.config`` (no storage settings)."""

from __future__ import annotations

from typing import Any

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_BASE_URL = "https://api.openai.com/v1"


class RelaySettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="DATACRAFT_AI_", extra="ignore")

    model: str = "gpt-5.4-mini"
    base_url: str = DEFAULT_BASE_URL
    max_output_tokens: int = 4000
    upstream_timeout_seconds: float = 80.0
    allowed_hosts: str = "ai-relay:8100"
    # Read from the plain OPENAI_API_KEY variable (not DATACRAFT_AI_*). Never logged or returned.
    openai_api_key: SecretStr | None = Field(default=None, validation_alias="OPENAI_API_KEY")

    @field_validator("openai_api_key", mode="before")
    @classmethod
    def _blank_key_is_unset(cls, value: Any) -> Any:
        # Compose passes OPENAI_API_KEY="" when no key is set;
        # A CRLF .env leaves a trailing carriage return; strip it too.
        if isinstance(value, SecretStr):
            value = value.get_secret_value()
        if isinstance(value, str):
            value = value.strip()
            return value or None
        return value

    @property
    def allowed_host_set(self) -> frozenset[str]:
        return frozenset(h.strip().lower() for h in self.allowed_hosts.split(",") if h.strip())
