"""Application settings, loaded from ``DATACRAFT_*`` environment variables."""

from __future__ import annotations

from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, Request
from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.core.storage import StorageLayout

MIB = 1024 * 1024


class Settings(BaseSettings):
    """Runtime configuration. Defaults follow PRD.md section 5."""

    model_config = SettingsConfigDict(env_prefix="DATACRAFT_", extra="ignore")

    storage_dir: Path = Path("storage")
    # Comma-separated ``host[:port]`` values accepted in Host / Origin headers.
    allowed_hosts: str = "localhost:3000,127.0.0.1:3000"
    # Addresses used for direct service-to-service calls (web proxy, health checks).
    # They are accepted as ``Host`` only and never as a browser ``Origin``.
    internal_hosts: str = "api:8000,127.0.0.1:8000,localhost:8000"
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"
    # Optional AI assistant (ADR-020): the only address the API may call out to.
    ai_relay_url: str = "http://ai-relay:8100"
    # Set by the desktop app when the relay runs without Docker (ADR-036): sent
    # with every relay call. Never logged or returned.
    ai_relay_token: SecretStr | None = None

    max_upload_bytes: int = Field(default=50 * MIB, gt=0)
    max_parquet_upload_bytes: int = Field(default=100 * MIB, gt=0)
    # XLSX files are ZIP containers; these bound what a small upload may expand to.
    max_xlsx_uncompressed_bytes: int = Field(default=400 * MIB, gt=0)
    max_xlsx_entries: int = Field(default=2000, gt=0)
    # Shape limits for one imported table.
    max_import_rows: int = Field(default=5_000_000, gt=0)
    max_import_columns: int = Field(default=1000, gt=0)
    # Uploads are refused when free disk space would drop below this reserve.
    min_free_disk_bytes: int = Field(default=256 * MIB, ge=0)
    # Reading, checking and storing one uploaded file is stopped after this
    # long and nothing is kept. Below the web proxy's 300 s (next.config.ts),
    # so the browser receives this message rather than a gateway error.
    import_timeout_seconds: float = Field(default=240.0, gt=0)
    # Imports processed at the same time; another one is refused (each import
    # holds its whole table in memory).
    import_max_concurrent: int = Field(default=1, gt=0)

    preview_max_rows: int = Field(default=100, gt=0)
    default_page_size: int = Field(default=50, gt=0)
    api_max_rows: int = Field(default=1000, gt=0)

    # A pipeline run that takes longer is stopped and recorded as failed.
    pipeline_timeout_seconds: float = Field(default=600.0, gt=0)
    # A join whose result would have more rows is refused before it is built.
    pipeline_max_join_rows: int = Field(default=10_000_000, gt=0)

    sql_default_rows: int = Field(default=200, gt=0)
    sql_max_rows: int = Field(default=1000, gt=0)
    sql_timeout_seconds: float = Field(default=15.0, gt=0)
    sql_memory_limit_mb: int = Field(default=512, gt=0)
    # SQL Studio queries allowed to run at the same time; more are refused.
    sql_max_concurrent: int = Field(default=2, gt=0)
    # Disk space the analytics engine may use for data that does not fit in memory.
    analytics_max_temp_mb: int = Field(default=2048, gt=0)

    # A data quality report that takes longer is stopped and nothing is stored.
    quality_timeout_seconds: float = Field(default=60.0, gt=0)

    # Writing an export file that takes longer is stopped and the file removed.
    export_timeout_seconds: float = Field(default=120.0, gt=0)
    # Largest export file; a larger one is stopped and removed.
    max_export_bytes: int = Field(default=2048 * MIB, gt=0)
    # Most rows a SQL Studio result file may hold; a larger result is not written.
    sql_export_max_rows: int = Field(default=1_000_000, gt=0)

    # Optional AI assistant (ADR-020). How long the API waits for the relay's
    # answer; below the web proxy's 300 s so the browser gets this message.
    ai_timeout_seconds: float = Field(default=90.0, gt=0)
    # Characters of conversation and context sent with one question.
    ai_max_context_chars: int = Field(default=60_000, gt=0)
    # Assistant questions handled at the same time; more are refused.
    ai_max_concurrent: int = Field(default=2, gt=0)

    @field_validator("ai_relay_token", mode="before")
    @classmethod
    def _blank_token_is_unset(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip() or None
        return value

    @property
    def allowed_host_list(self) -> list[str]:
        return _split_hosts(self.allowed_hosts)

    @property
    def internal_host_list(self) -> list[str]:
        return _split_hosts(self.internal_hosts)

    @property
    def storage(self) -> StorageLayout:
        return StorageLayout(self.storage_dir)

    def upload_limit_bytes(self, file_format: str) -> int:
        """Maximum accepted size for one uploaded file of the given format."""
        if file_format == "parquet":
            return self.max_parquet_upload_bytes
        return self.max_upload_bytes


def _split_hosts(value: str) -> list[str]:
    return [h.strip().lower() for h in value.split(",") if h.strip()]


def get_settings(request: Request) -> Settings:
    """FastAPI dependency returning the settings bound to the running app."""
    settings: Settings = request.app.state.settings
    return settings


SettingsDep = Annotated[Settings, Depends(get_settings)]
