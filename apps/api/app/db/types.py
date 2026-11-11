"""Column types and ID helpers shared by the catalog models."""

from __future__ import annotations

import json
import re
import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import String, Text
from sqlalchemy.engine import Dialect
from sqlalchemy.types import TypeDecorator

PHYSICAL_TABLE_PATTERN = re.compile(r"^ds_[0-9a-f]{32}$")
# SQLite GLOB equivalent of PHYSICAL_TABLE_PATTERN, used in a CHECK constraint.
PHYSICAL_TABLE_GLOB = "ds_" + "[0-9a-f]" * 32


def new_id() -> str:
    """Server-generated UUID string used for every primary key."""
    return str(uuid.uuid4())


def new_physical_table_name() -> str:
    """Server-generated DuckDB table name. Never derived from user input."""
    return f"ds_{uuid.uuid4().hex}"


def is_physical_table_name(value: str) -> bool:
    return PHYSICAL_TABLE_PATTERN.fullmatch(value) is not None


def utcnow() -> datetime:
    return datetime.now(UTC)


class UTCDateTime(TypeDecorator[datetime]):
    """Timezone-aware UTC timestamp stored as sortable ISO 8601 text."""

    impl = String(32)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> str | None:
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime is not allowed; use an aware UTC datetime")
        return value.astimezone(UTC).isoformat(timespec="microseconds")

    def process_result_value(self, value: str | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        return datetime.fromisoformat(value).astimezone(UTC)


class JSONText(TypeDecorator[Any]):
    """JSON document stored as compact UTF-8 text with stable key order."""

    impl = Text
    cache_ok = True

    def process_bind_param(self, value: Any, dialect: Dialect) -> str | None:
        if value is None:
            return None
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))

    def process_result_value(self, value: str | None, dialect: Dialect) -> Any:
        if value is None:
            return None
        return json.loads(value)
