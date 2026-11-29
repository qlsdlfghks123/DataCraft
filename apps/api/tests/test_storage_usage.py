"""Storage usage and the last backup record (T33, ADR-024)."""

from __future__ import annotations

import json
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.storage import LAST_BACKUP_FILENAME
from app.services.storage_usage import classify, read_last_backup
from tests.test_exports import import_jsonl

URL = "/api/v1/settings/storage"


def usage(client: TestClient) -> dict[str, Any]:
    response = client.get(URL)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def by_key(body: dict[str, Any]) -> dict[str, tuple[int, int]]:
    return {item["key"]: (item["bytes"], item["files"]) for item in body["items"]}


@pytest.mark.parametrize(
    ("parts", "key"),
    [
        (("metadata.sqlite",), "catalog"),
        (("metadata.sqlite-wal",), "catalog"),
        (("analytics.duckdb",), "analytics"),
        (("analytics.duckdb.wal",), "analytics"),
        (("uploads", "4b7c", "original.csv"), "uploads"),
        (("uploads", ".staging", "a.part"), "temporary"),
        (("exports", "e1.csv"), "exports"),
        (("exports", ".staging", "a.part"), "temporary"),
        (("exports", ".sql-results", "r.csv"), "temporary"),
        (("duckdb-tmp", "spill.tmp"), "temporary"),
        (("backups", "metadata-pre-0007.sqlite"), "catalog_backups"),
        (("backups", "before-reset", "datacraft-before-reset-1.tar.gz"), "reset_backups"),
        (("backups", "before-reset"), "catalog_backups"),
        (("last-backup.json",), "other"),
        (("notes", "x.txt"), "other"),
    ],
)
def test_each_file_belongs_to_one_item(parts: tuple[str, ...], key: str) -> None:
    assert classify(parts) == key


def test_the_items_add_up_to_what_is_stored(client: TestClient, settings: Settings) -> None:
    import_jsonl(client)
    root = settings.storage.root
    (root / "exports" / ".sql-results" / "r.csv").write_bytes(b"x" * 10)
    (root / "backups").mkdir(exist_ok=True)
    (root / "backups" / "metadata-pre-0001.sqlite").write_bytes(b"y" * 7)

    body = usage(client)
    items = by_key(body)

    assert [item["key"] for item in body["items"]] == [
        "catalog",
        "analytics",
        "uploads",
        "exports",
        "catalog_backups",
        "reset_backups",
        "temporary",
        "other",
    ]
    original = next((root / "uploads").rglob("original.jsonl"))
    assert items["uploads"] == (original.stat().st_size, 1)
    assert items["catalog"][0] >= (root / "metadata.sqlite").stat().st_size > 0
    assert items["analytics"][0] >= (root / "analytics.duckdb").stat().st_size > 0
    assert items["catalog_backups"] == (7, 1)
    assert items["temporary"][0] >= 10
    assert body["total_bytes"] == sum(size for size, _ in items.values())
    assert body["free_bytes"] > 0
    assert body["last_backup"] is None
    # No path leaves the server.
    assert str(root) not in json.dumps(body)
    assert "original.jsonl" not in json.dumps(body)


def test_links_are_not_followed(client: TestClient, settings: Settings, tmp_path: Path) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "big.bin").write_bytes(b"z" * 5000)
    try:
        os.symlink(outside, settings.storage.root / "linked", target_is_directory=True)
    except OSError:
        pytest.skip("creating links needs extra rights on this system")

    assert by_key(usage(client))["other"] == (0, 0)


def write_record(settings: Settings, content: str | bytes) -> None:
    path = settings.storage.root / LAST_BACKUP_FILENAME
    path.write_bytes(content.encode() if isinstance(content, str) else content)


RECORD = {
    "finished_at": "2026-11-25T12:05:00Z",
    "file_name": "datacraft-datacraft-studio-20261125-210500.tar.gz",
    "size_bytes": 123456,
}


def test_the_last_backup_is_shown(client: TestClient, settings: Settings) -> None:
    write_record(settings, json.dumps(RECORD))

    last = usage(client)["last_backup"]

    assert last == {
        "finished_at": "2026-11-25T12:05:00Z",
        "file_name": "datacraft-datacraft-studio-20261125-210500.tar.gz",
        "size_bytes": 123456,
    }


def test_a_record_written_by_windows_powershell_is_read(tmp_path: Path) -> None:
    # Set-Content -Encoding utf8 in Windows PowerShell 5.1 writes a byte order mark.
    path = tmp_path / LAST_BACKUP_FILENAME
    path.write_bytes(b"\xef\xbb\xbf" + json.dumps(RECORD).encode() + b"\r\n")

    record = read_last_backup(path)

    assert record is not None
    assert record.finished_at == datetime(2026, 11, 25, 12, 5, tzinfo=UTC)


@pytest.mark.parametrize(
    "content",
    [
        "",
        "not json",
        "[1, 2]",
        json.dumps({**RECORD, "finished_at": "2026-11-25T12:05:00"}),
        json.dumps({**RECORD, "finished_at": "어제"}),
        json.dumps({**RECORD, "file_name": "../../etc/passwd"}),
        json.dumps({**RECORD, "file_name": "C:\\Users\\me\\backups\\a.tar.gz"}),
        json.dumps({**RECORD, "size_bytes": -1}),
        json.dumps({**RECORD, "size_bytes": True}),
        json.dumps({**RECORD, "size_bytes": "12"}),
        json.dumps({"finished_at": "2026-11-25T12:05:00Z"}),
        json.dumps({**RECORD, "padding": "x" * 5000}),
    ],
)
def test_an_unreadable_record_counts_as_no_backup(
    client: TestClient, settings: Settings, content: str
) -> None:
    write_record(settings, content)

    assert usage(client)["last_backup"] is None
